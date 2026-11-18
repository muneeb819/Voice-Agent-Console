import net from 'net';
import { getSecret } from './env-store';
import { ViciConfig } from './types';

export interface AmiActionResult {
  ok: boolean;
  response: string;
  message: string;
  raw: string;
}

export interface AmiEventCollection {
  ok: boolean;
  response: string;
  message: string;
  events: Array<Record<string, string>>;
  raw: string;
}

/**
 * Lightweight Asterisk Manager Interface (AMI) TCP client (:5038)
 * Used for connectivity diagnostics, non-Remote-Agent channel Redirect transfers,
 * and channel Hangup fallback on co-located ViciBox deployments.
 */
export class AsteriskAmiClient {
  private readonly host: string;
  private readonly port: number;
  private readonly username: string;
  private readonly secretOverride?: string;

  constructor(cfg: ViciConfig, secretOverride?: string) {
    this.host = cfg.amiHost || '127.0.0.1';
    this.port = Number(cfg.amiPort || 5038);
    this.username = cfg.amiUser || 'cron';
    this.secretOverride = secretOverride;
  }

  private get secret(): string {
    return this.secretOverride !== undefined ? this.secretOverride : getSecret('AMI_SECRET');
  }

  async executeAction(
    actionName: string,
    fields: Record<string, string | number> = {},
    timeoutMs = 3500
  ): Promise<AmiActionResult> {
    const validToken = (value: unknown) => /^[^\r\n\x00]+$/.test(String(value));
    if (!validToken(actionName) || !validToken(this.username) || /[\r\n\x00]/.test(this.secret) ||
        Object.entries(fields).some(([k, v]) => !validToken(k) || /[\r\n\x00]/.test(String(v)))) {
      return { ok: false, response: 'InvalidInput', message: 'AMI action fields must not contain CR, LF, or NUL.', raw: '' };
    }
    if (!Number.isInteger(this.port) || this.port < 1 || this.port > 65535) {
      return { ok: false, response: 'InvalidPort', message: 'AMI port must be between 1 and 65535.', raw: '' };
    }
    if (!this.secret) {
      return {
        ok: false,
        response: 'MissingSecret',
        message: 'AMI_SECRET is not configured in server .env',
        raw: '',
      };
    }

    return new Promise((resolve) => {
      let settled = false;
      let buffer = '';
      let loggedIn = false;
      let bannerSeen = false;

      const finish = (res: AmiActionResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          socket.end('Action: Logoff\r\n\r\n');
          socket.destroy();
        } catch {}
        resolve(res);
      };

      const socket = net.createConnection({ host: this.host, port: this.port });

      const timer = setTimeout(() => {
        finish({
          ok: false,
          response: 'Timeout',
          message: `Timed out connecting/authenticating to Asterisk AMI at ${this.host}:${this.port}`,
          raw: buffer.slice(0, 300),
        });
      }, timeoutMs);

      const sendFrame = (lines: string[]) => {
        socket.write(lines.join('\r\n') + '\r\n\r\n');
      };

      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        if (buffer.length > 65536) { finish({ ok: false, response: 'ProtocolError', message: 'AMI response exceeded 64 KiB.', raw: '' }); return; }

        if (!bannerSeen && buffer.includes('\r\n')) {
          bannerSeen = true;
          // Strip initial "Asterisk Call Manager/x.y.z\r\n" greeting line
          const nlIdx = buffer.indexOf('\r\n');
          buffer = buffer.slice(nlIdx + 2);
          sendFrame([
            'Action: Login',
            `Username: ${this.username}`,
            `Secret: ${this.secret}`,
            'Events: off',
          ]);
        }

        let sepIdx: number;
        while ((sepIdx = buffer.indexOf('\r\n\r\n')) !== -1) {
          const block = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 4);

          const map: Record<string, string> = {};
          for (const line of block.split('\r\n')) {
            const cIdx = line.indexOf(':');
            if (cIdx > 0) {
              const k = line.slice(0, cIdx).trim().toLowerCase();
              const v = line.slice(cIdx + 1).trim();
              map[k] = v;
            }
          }

          if (!loggedIn && map.response) {
            if (map.response.toLowerCase() === 'success') {
              loggedIn = true;
              if (actionName.toLowerCase() === 'login') {
                finish({
                  ok: true,
                  response: map.response,
                  message: map.message || 'Authentication accepted',
                  raw: block,
                });
                return;
              }
              const actionLines = [`Action: ${actionName}`];
              for (const [k, v] of Object.entries(fields)) {
                actionLines.push(`${k}: ${v}`);
              }
              sendFrame(actionLines);
            } else {
              finish({
                ok: false,
                response: map.response,
                message: map.message || 'AMI Login failed',
                raw: block,
              });
              return;
            }
          } else if (loggedIn && map.response) {
            finish({
              ok: map.response.toLowerCase() === 'success',
              response: map.response,
              message: map.message || '',
              raw: block,
            });
            return;
          }
        }
      });

      socket.on('error', (err) => {
        finish({
          ok: false,
          response: 'SocketError',
          message: `AMI TCP error (${this.host}:${this.port}): ${err.message}`,
          raw: '',
        });
      });

      socket.on('close', () => {
        if (!settled) {
          finish({
            ok: false,
            response: 'Closed',
            message: 'AMI socket closed unexpectedly',
            raw: buffer.slice(0, 300),
          });
        }
      });
    });
  }

  /**
   * Runs an action whose reply is a stream of events — for example
   * CoreShowChannels emits `Event: CoreShowChannel` per channel and finishes
   * with `Event: CoreShowChannelsComplete`. The single-response
   * {@link executeAction} returns on the first block and would truncate those
   * lists, so this collects until the completion event or the timeout.
   *
   * Note: AMI gates *actions* on the user's `write` permissions and gates
   * *events* on `read`, so a read-only status account needs
   * `write = reporting` and no `read` classes.
   */
  async collectEvents(
    actionName: string,
    fields: Record<string, string | number> = {},
    opts: { completionEvent?: string; timeoutMs?: number; maxEvents?: number } = {}
  ): Promise<AmiEventCollection> {
    const completionEvent = opts.completionEvent || `${actionName}Complete`;
    const timeoutMs = opts.timeoutMs ?? 5000;
    const maxEvents = opts.maxEvents ?? 500;
    const empty = (response: string, message: string, raw = ''): AmiEventCollection => ({
      ok: false,
      response,
      message,
      events: [],
      raw,
    });

    const validToken = (value: unknown) => /^[^\r\n\x00]+$/.test(String(value));
    if (!validToken(actionName) || !validToken(this.username) || /[\r\n\x00]/.test(this.secret) ||
        Object.entries(fields).some(([k, v]) => !validToken(k) || /[\r\n\x00]/.test(String(v)))) {
      return empty('InvalidInput', 'AMI action fields must not contain CR, LF, or NUL.');
    }
    if (!Number.isInteger(this.port) || this.port < 1 || this.port > 65535) {
      return empty('InvalidPort', 'AMI port must be between 1 and 65535.');
    }
    if (!this.secret) {
      return empty('MissingSecret', 'AMI_SECRET is not configured in server .env');
    }

    return new Promise((resolve) => {
      let settled = false;
      let buffer = '';
      let bannerSeen = false;
      let loggedIn = false;
      let actionSent = false;
      const events: Array<Record<string, string>> = [];

      const socket = net.createConnection({ host: this.host, port: this.port });

      const finish = (res: AmiEventCollection) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          socket.end('Action: Logoff\r\n\r\n');
          socket.destroy();
        } catch {}
        resolve(res);
      };

      const timer = setTimeout(() => {
        // A timeout after the action was sent still yields whatever arrived.
        if (actionSent) {
          finish({
            ok: true,
            response: 'Timeout',
            message: `Timed out after ${timeoutMs}ms; returning ${events.length} partial event(s).`,
            events,
            raw: buffer.slice(0, 300),
          });
          return;
        }
        finish(empty('Timeout', `Timed out connecting/authenticating to Asterisk AMI at ${this.host}:${this.port}`, buffer.slice(0, 300)));
      }, timeoutMs);

      const sendFrame = (lines: string[]) => {
        socket.write(lines.join('\r\n') + '\r\n\r\n');
      };

      const dispatch = () => {
        if (actionSent) return;
        actionSent = true;
        const actionLines = [`Action: ${actionName}`];
        for (const [k, v] of Object.entries(fields)) actionLines.push(`${k}: ${v}`);
        sendFrame(actionLines);
      };

      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        if (buffer.length > 512 * 1024) {
          finish(empty('ProtocolError', 'AMI response exceeded 512 KiB.'));
          return;
        }

        if (!bannerSeen && buffer.includes('\r\n')) {
          bannerSeen = true;
          const nlIdx = buffer.indexOf('\r\n');
          buffer = buffer.slice(nlIdx + 2);
          sendFrame([
            'Action: Login',
            `Username: ${this.username}`,
            `Secret: ${this.secret}`,
            'Events: off',
          ]);
        }

        let sepIdx: number;
        while ((sepIdx = buffer.indexOf('\r\n\r\n')) !== -1) {
          const block = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 4);

          const map: Record<string, string> = {};
          for (const line of block.split('\r\n')) {
            const cIdx = line.indexOf(':');
            if (cIdx > 0) map[line.slice(0, cIdx).trim().toLowerCase()] = line.slice(cIdx + 1).trim();
          }
          if (!map.response && !map.event) continue;

          if (map.response) {
            const response = map.response;
            if (!loggedIn) {
              if (response.toLowerCase() !== 'success') {
                finish(empty(response, map.message || 'AMI Login failed', block));
                return;
              }
              loggedIn = true;
              if (actionName.toLowerCase() === 'login') {
                finish({ ok: true, response, message: map.message || 'Authentication accepted', events: [], raw: block });
                return;
              }
              dispatch();
              continue;
            }
            // Per-action errors arrive as a Response block followed by events.
            if (response.toLowerCase() !== 'success') {
              finish({ ok: false, response, message: map.message || '', events, raw: block });
              return;
            }
            continue;
          }

          const event = (map.event || '').trim();
          if (event.toLowerCase() === completionEvent.toLowerCase()) {
            finish({ ok: true, response: 'Success', message: `${events.length} event(s)`, events, raw: '' });
            return;
          }
          if (events.length < maxEvents) events.push(map);
        }
      });

      socket.on('error', (err) => {
        finish(empty('SocketError', `AMI TCP error (${this.host}:${this.port}): ${err.message}`));
      });

      socket.on('close', () => {
        if (!settled) finish(empty('Closed', 'AMI socket closed unexpectedly', buffer.slice(0, 300)));
      });
    });
  }

  async ping(): Promise<AmiActionResult> {
    return this.executeAction('Ping');
  }

  async redirectChannel(opts: {
    channel: string;
    exten: string;
    context?: string;
    priority?: number;
  }): Promise<AmiActionResult> {
    return this.executeAction('Redirect', {
      Channel: opts.channel,
      Exten: opts.exten,
      Context: opts.context || 'default',
      Priority: opts.priority || 1,
    });
  }

  async hangupChannel(channel: string): Promise<AmiActionResult> {
    return this.executeAction('Hangup', { Channel: channel });
  }
}
