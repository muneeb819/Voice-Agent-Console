/**
 * Optional SQL Server persistence for the console state.
 *
 * The console keeps SQLite as its primary store (it must keep working when the
 * database is unreachable). When SQLSERVER_ENABLED=1, every saved state is
 * also written to a SQL Server table so an external system of record stays in
 * step, and /api/health reports the link status.
 *
 * Configuration comes from the environment (.env on the instance):
 *   SQLSERVER_ENABLED=1
 *   SQLSERVER_HOST=...
 *   SQLSERVER_PORT=1433
 *   SQLSERVER_DATABASE=VAC_Console
 *   SQLSERVER_USER=...
 *   SQLSERVER_PASSWORD=...
 *   SQLSERVER_ENCRYPT=true
 *   SQLSERVER_TRUST_CERT=true
 */

import mssql from 'mssql';

export interface SqlServerStatus {
  enabled: boolean;
  connected: boolean;
  host: string | null;
  database: string | null;
  serverVersion: string | null;
  lastError: string | null;
  lastMirrorAt: string | null;
}

let pool: mssql.ConnectionPool | null = null;
let connecting: Promise<mssql.ConnectionPool> | null = null;
let lastError: string | null = null;
let serverVersion: string | null = null;
let lastMirrorAt: string | null = null;

function flag(name: string, fallback: boolean): boolean {
  const raw = (process.env[name] || '').trim().toLowerCase();
  if (!raw) return fallback;
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
}

export function sqlServerEnabled(): boolean {
  return flag('SQLSERVER_ENABLED', false) && Boolean((process.env.SQLSERVER_HOST || '').trim());
}

function buildConfig(): mssql.config | null {
  if (!sqlServerEnabled()) return null;
  const port = Number.parseInt(process.env.SQLSERVER_PORT || '1433', 10);
  return {
    server: (process.env.SQLSERVER_HOST || '').trim(),
    port: Number.isFinite(port) ? port : 1433,
    database: (process.env.SQLSERVER_DATABASE || '').trim() || undefined,
    user: (process.env.SQLSERVER_USER || '').trim() || undefined,
    password: process.env.SQLSERVER_PASSWORD || undefined,
    options: {
      encrypt: flag('SQLSERVER_ENCRYPT', true),
      trustServerCertificate: flag('SQLSERVER_TRUST_CERT', true),
      enableArithAbort: true,
      // The oldest supported local server is SQL Server 2014; pin the floor so
      // Node never negotiates TLS 1.0/1.1.
      cryptoCredentialsDetails: { minVersion: 'TLSv1.2' },
    },
    pool: { max: 4, min: 0, idleTimeoutMillis: 30000 },
    connectionTimeout: 15000,
    requestTimeout: 15000,
  } as mssql.config;
}

async function connect(): Promise<mssql.ConnectionPool> {
  if (pool && pool.connected) return pool;
  const config = buildConfig();
  if (!config) throw new Error('SQL Server is not configured');
  const created = new mssql.ConnectionPool(config);
  created.on('error', (err: Error) => {
    lastError = err.message;
  });
  await created.connect();
  pool = created;
  lastError = null;
  try {
    const result = await created.request().query<{ v: string }>('SELECT @@VERSION AS v');
    serverVersion = result.recordset[0]?.v?.split('\n')[0]?.trim() || null;
  } catch {
    serverVersion = null;
  }
  return created;
}

/** Lazily connect, reusing one pool. Concurrent callers share one attempt. */
export async function getSqlPool(): Promise<mssql.ConnectionPool> {
  if (pool && pool.connected) return pool;
  if (!connecting) {
    connecting = connect().finally(() => {
      connecting = null;
    });
  }
  return connecting;
}

/**
 * Verify the link without throwing. Used at startup and by /api/health.
 */
export async function probeSqlServer(): Promise<SqlServerStatus> {
  if (!sqlServerEnabled()) return status(false);
  try {
    await getSqlPool();
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
  }
  return status(Boolean(pool && pool.connected));
}

function status(connected: boolean): SqlServerStatus {
  return {
    enabled: sqlServerEnabled(),
    connected,
    host: (process.env.SQLSERVER_HOST || '').trim() || null,
    database: (process.env.SQLSERVER_DATABASE || '').trim() || null,
    serverVersion,
    lastError,
    lastMirrorAt,
  };
}

export function sqlServerStatus(): SqlServerStatus {
  return status(Boolean(pool && pool.connected));
}

/**
 * Write the console state to vac.ConsoleStore. Never throws: a database outage
 * must not fail a save that already committed to SQLite.
 */
export async function mirrorConsoleState(value: string, updatedAt: string): Promise<void> {
  if (!sqlServerEnabled()) return;
  try {
    const conn = await getSqlPool();
    const request = conn.request();
    request.input('key', mssql.NVarChar(200), 'active_state');
    request.input('value', mssql.NVarChar(mssql.MAX), value);
    request.input('updatedAt', mssql.DateTimeOffset, new Date(updatedAt));
    await request.query(`
      MERGE [vac].[ConsoleStore] WITH (HOLDLOCK) AS target
      USING (SELECT @key AS [Key]) AS source
        ON target.[Key] = source.[Key]
      WHEN MATCHED THEN
        UPDATE SET [Value] = @value, UpdatedAt = @updatedAt
      WHEN NOT MATCHED THEN
        INSERT ([Key], [Value], UpdatedAt) VALUES (@key, @value, @updatedAt);
    `);
    lastMirrorAt = new Date().toISOString();
    lastError = null;
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    console.error('[sqlserver] state mirror failed:', lastError);
  }
}

export async function closeSqlServer(): Promise<void> {
  const current = pool;
  pool = null;
  if (current) {
    try {
      await current.close();
    } catch {
      // Ignore shutdown races.
    }
  }
}
