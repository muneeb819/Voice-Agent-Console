import { getBotSleep, setBotSleep } from './bot-sleep';
import { applyCampaignDialing, getCampaignDialing, setCampaignDialingFlag } from './campaign-dialing';
import { acknowledgeAlerts, listAlerts } from './alerts';
import { buildUsageReport, readLedger, reconcileOpenConnections } from './usage-ledger';
import { installProcessGuards } from './process-guards';
import {
  CloneError,
  MAX_SAMPLE_BYTES,
  elevenCreateClone,
  elevenDelete,
  elevenLabsLiveProvider,
  elevenListClones,
  elevenListLibrary,
  elevenSetExpressiveness,
  EXPRESSIVE_PRESETS,
  ELEVEN_LIVE_MODELS,
  elevenPreview,
  sampleSha256,
  selfHostedCreateClone,
  selfHostedDelete,
  selfHostedListClones,
  validateCloneRequest,
} from './voice-clone';
import { smokeTestAgent, smokeTestCampaign } from './smoke-test';
import dns from 'dns';
import fs from 'fs';
import http from 'http';
import net from 'net';
import path from 'path';
import compression from 'compression';
import express, { Request, Response } from 'express';

dns.setDefaultResultOrder('ipv4first');
if (typeof net.setDefaultAutoSelectFamily === 'function') {
  net.setDefaultAutoSelectFamily(false);
}

import { AsteriskAmiClient } from './ami-client';
import {
  apiAuthMiddleware,
  clearAuthCookie,
  constantTimePasswordMatch,
  createSessionToken,
  getAuthenticatedUser,
  getRequestSessionToken,
  hasActiveAuthSession,
  hasRegisteredUsers,
  invalidateAdminSession,
  invalidateUserCountCache,
  isAuthEnabled,
  isLoopbackIp,
  isRequestAuthorized,
  setAuthCookie,
} from './auth-guard';
import { resolveRecordingPath } from './call-recorder';
import { createReleaseBundle } from './release-bundle';
import { isSameOriginRequest } from './request-origin';
import {
  attachSimulatorRecording,
  clearBridgeCallLogs,
  clearSimulatorCallLogs,
  deleteSimulatorRecording,
  exportBridgeLogsCsv,
  getBridgeAnalyticsSummary,
  getBridgeLogRetention,
  MIN_BRIDGE_LOG_RETENTION,
  MAX_BRIDGE_LOG_RETENTION,
  getConsoleState,
  closeDb,
  getSimulatorCallLog,
  listBridgeCallLogs,
  listGreetingLibrary,
  listRevisions,
  listSimulatorCallLogs,
  saveConsoleState,
  recentRevisionSnapshots,
  recordVoiceCloneConsent,
  listVoiceCloneConsents,
} from './db';
import {
  backfillToRds,
  getRdsStatus,
  queryRdsCalls,
  resetRdsPool,
  testRdsConnection,
} from './rds-mssql';
import { listScreeningResultsForBackfill } from './screening/store';
import { createDefaultState, normalizeState } from './defaults';
import { credentialRoutingChanges, enforceLockedProfiles } from './state-guard';
import { DATA_DIR } from './data-paths';
import { pickDistinctFemaleVoice } from './voice-pick';
import { probeDeepgramKey, runDiagnostics } from './diagnostics';
import { buildCarrierSheet, compareCarrierWithDialer, scanDialerSettings } from './carrier-sync';
import { buildDialerConfig } from './dialer-config';
import { runPathProbes } from './transfer-probes';
import { askAssistant, cleanTurns, synthesizeSpeech, synthesizeViaSpeechService, transcribeAudio, transcribeViaSpeechService } from './cto-assistant';
import {
  buildBotReport,
  buildCampaignReport,
  buildListReport,
  buildProblems,
  buildRealtime,
  buildSources,
  buildUserActivityStats,
} from './dialer-reports';
import {
  fetchAllowedSampleAudio,
  fetchDeepgramCreditBalance,
  fetchDeepgramLlmModels,
  fetchDeepgramVoiceCatalog,
  synthesizeTtsPreview,
} from './deepgram-catalog';
import {
  getSecret,
  getSecretsStatus,
  loadEnv,
  MANAGED_SECRET_KEYS,
  SecretKeyName,
  updateSecrets,
  verifyDeepgramConnection,
} from './env-store';
import { attachLiveSimulator } from './live-simulator';
import {
  isSupportedRecording,
  MAX_SIMULATOR_RECORDING_BYTES,
  removeSimulatorRecording,
  resolveSimulatorRecording,
  writeSimulatorRecording,
} from './simulator-recordings';
import {
  buildDeepgramSettings,
  generateViciConfig,
  getDeploymentReadinessBlockers,
  validateState,
} from './settings-builder';
import { campaignAgentIds, campaignHasAgent, primaryCampaignAgent } from './campaign-assignment';
import { VicidialBridgeService, ViciBridgeOptions } from './vici-bridge';
import { parseVicidialCallerCode, VicidialApiClient } from './vici-client';
import { runSimulatedViciBridgeCall } from './vici-loopback-tester';
import { executeCustomFunctionWebhook } from './webhook-executor';
import { createOwnAgentServer } from './own-agent';
import { isScreeningEnabled, lastTestRun, loadScreeningConfig, recentScreeningResults, runScreeningVerification, screeningCounts, screeningSettingsRow, setScreeningEnabled } from './screening';
import {
  authenticateUser,
  changeUserPassword,
  countUserSessions,
  countUsers,
  createUser,
  createUserSession,
  destroyUserSession,
  destroyUserSessions,
  listUsers,
  purgeExpiredSessions,
  revokeAllUserSessions,
  setUserActive,
  setUserRole,
} from './user-store';
import {
  discoverActiveTunnelUrl,
  getCachedTunnelUrlSync,
  getPreferredLanIpv4,
  isTunnelProxyReady,
  startPublicDemoTunnel,
  stopPublicDemoTunnel,
} from './demo-tunnel';
import {
  getSpeechServiceBaseUrl,
  getSpeechServiceHeaders,
  normalizeSpeechServiceUrl,
  setSpeechSelfHostsProvider,
  runSpeechServiceRoundTripSmoke,
  verifySpeechServiceConnection,
  synthesizeWithSpeechService,
} from './speech-service-client';

loadEnv();

export type AsyncRoute = (req: express.Request, res: express.Response, next: express.NextFunction) => Promise<unknown>;
export function asyncRoute(handler: AsyncRoute): express.RequestHandler {
  return (req, res, next) => { void Promise.resolve(handler(req, res, next)).catch(next); };
}

export function createApp(viciBridge?: VicidialBridgeService) {
  const app = express();
  app.disable('x-powered-by');
  // Proxy headers are untrusted by default. Configure only known proxy IPs or
  // CIDRs (for example TRUST_PROXY=loopback) when running behind a proxy.
  const trustedProxies = String(process.env.TRUST_PROXY || '').trim();
  if (trustedProxies) app.set('trust proxy', trustedProxies.split(',').map((x) => x.trim()).filter(Boolean));
  const loginAttempts = new Map<string, { count: number; resetAt: number }>();
  const loginIpAttempts = new Map<string, { count: number; resetAt: number }>();
  const signupAttempts = new Map<string, { count: number; resetAt: number }>();
  const loginWindowMs = 15 * 60 * 1000;
  const loginAttemptLimit = 5;
  const signupAttemptLimit = 10;

  // Baseline browser hardening for every response. The console UI uses a small
  // inline boot script and inline style attributes, so those must stay allowed;
  // external scripts, objects, framing and cross-origin API connections do not.
  const contentSecurityPolicy = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "connect-src 'self' https://api.deepgram.com wss://agent.deepgram.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  app.use((req, res, next) => {
    // Avoid leaking console URLs to external providers or sample hosts.
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
    res.setHeader('Content-Security-Policy', contentSecurityPolicy);
    // Only advertise HSTS when the request actually arrived over TLS (directly
    // or through a proxy that Express has been explicitly told to trust).
    if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    // Session cookies are first-party (SameSite=Lax).
    // Do not grant cross-origin API access, and reject browser requests with a
    // mismatched Origin even when they would not need a CORS preflight.
    const requestPath = new URL(req.originalUrl || req.url || '/', 'http://local.invalid').pathname.toLowerCase();
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (requestPath.startsWith('/api/') && (site === 'cross-site' || (site === 'same-site' && !['GET','HEAD','OPTIONS'].includes(req.method)))) {
      res.status(403).json({ ok: false, code: 'CROSS_SITE_REQUEST_BLOCKED', error: 'Cross-site API requests are not allowed.' });
      return;
    }
    if (requestPath.startsWith('/api/') && !isSameOriginRequest(req, app.get('trust proxy fn'))) {
      if (process.env.VAC_DEBUG === '1') {
        console.log('[VAC:DEBUG] origin rejected', JSON.stringify({
          origin: req.headers.origin || null,
          host: req.headers.host || null,
          forwardedHost: req.headers['x-forwarded-host'] || null,
          forwardedProto: req.headers['x-forwarded-proto'] || null,
          fetchSite: req.headers['sec-fetch-site'] || null,
          peer: req.socket?.remoteAddress || null,
          url: req.originalUrl,
        }));
      }
      res.status(403).json({ ok: false, error: 'Cross-origin API requests are not allowed.' });
      return;
    }
    // Pre-call GET hooks intentionally support Asterisk CURL without auth.
    // An image/navigation request may have no Origin, so also reject browser
    // fetches to these endpoints from another site or origin.
    const fetchSite = req.get('sec-fetch-site');
    if ((requestPath === '/api/vici/register-call' || requestPath === '/api/vici/precall') &&
        fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      res.status(403).json({ ok: false, error: 'Cross-origin pre-call requests are not allowed.' });
      return;
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Gzip text responses (app.js, styles, /api/state). The console is often used
  // far from the server, and these are large: about 1.2 MB shrinks to about 250 KB.
  // Live streams are left alone so events and audio are never held back.
  app.use(compression({
    threshold: 1024,
    filter: (req, res) => {
      const type = String(res.getHeader('Content-Type') || '');
      if (type.includes('text/event-stream') || req.headers['x-no-compression']) return false;
      return compression.filter(req, res);
    },
  }));

  // API answers hold account, key-status and bot data: never let a browser or proxy cache them.
  app.use('/api', (_req: Request, res: Response, next: express.NextFunction) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    next();
  });

  // Authenticate and authorize /api/* requests BEFORE parsing JSON/raw bodies,
  // so unauthenticated or under-privileged callers receive 401/403 instead of
  // 400/413 parser responses and cannot consume body-parsing resources.
  app.use('/api', apiAuthMiddleware);

  app.use(express.json({ limit: '4mb' }));
  app.use(express.urlencoded({ extended: false }));

  if (process.env.VAC_DEBUG === '1') {
    app.use((req, res, next) => {
      const started = Date.now();
      res.on('finish', () => {
        console.log(`[VAC:DEBUG] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${Date.now() - started}ms)`);
      });
      next();
    });
  }

  // ==================== STEP 4: AUTHENTICATION ROUTES & GUARD ====================

  const rateKey = (req: Request, subKey = ''): string => {
    // Express resolves req.ip using only explicitly trusted proxies. Never
    // accept client-supplied X-Forwarded-For / CF-Connecting-IP directly.
    const baseIp = String(req.ip || req.socket?.remoteAddress || 'unknown');
    return subKey ? `${baseIp}:${subKey}` : baseIp;
  };

  /** Allows direct bootstrap or an active session with an owner, admin, or no resolved account. */
  const canCreateAccount = (req: Request): boolean => {
    if (!isAuthEnabled() && isRequestAuthorized(req)) return true;
    if (!hasActiveAuthSession(req)) return false;
    const account = getAuthenticatedUser(req);
    // Legacy ADMIN_PASSWORD sessions remain owner-equivalent for recovery.
    return !account || account.role === 'owner' || account.role === 'admin';
  };

  const rateLimited = (
    key: string,
    bucket: Map<string, { count: number; resetAt: number }> = loginAttempts,
    limit = loginAttemptLimit
  ): { limited: boolean; retryAfter: number } => {
    const now = Date.now();
    const attempts = bucket.get(key);
    if (attempts && attempts.resetAt <= now) {
      bucket.delete(key);
      return { limited: false, retryAfter: 0 };
    }
    if (attempts && attempts.count >= limit) {
      return { limited: true, retryAfter: Math.max(1, Math.ceil((attempts.resetAt - now) / 1000)) };
    }
    return { limited: false, retryAfter: 0 };
  };

  const noteFailure = (
    key: string,
    bucket: Map<string, { count: number; resetAt: number }> = loginAttempts
  ): void => {
    const now = Date.now();
    let attempts = bucket.get(key);
    if (!attempts || attempts.resetAt <= now) {
      if (bucket.size >= 1000) {
        const oldestIp = bucket.keys().next().value;
        if (oldestIp) bucket.delete(oldestIp);
      }
      attempts = { count: 0, resetAt: now + loginWindowMs };
      bucket.set(key, attempts);
    }
    attempts.count += 1;
  };

  // Authentication state must never be cached: a cached anonymous status is
  // what makes a just-signed-in browser bounce back to the login shell.
  app.use('/api/auth', (_req: Request, res: Response, next: express.NextFunction) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Vary', 'Cookie');
    next();
  });

  app.get('/api/auth/status', (req: Request, res: Response) => {
    const user = getAuthenticatedUser(req);
    const sessionAuth = hasActiveAuthSession(req);
    const hasUsers = hasRegisteredUsers();
    res.json({
      ok: true,
      authEnabled: true,
      apiAuthEnforced: isAuthEnabled(),
      hasUsers,
      adminPasswordConfigured: getSecret('ADMIN_PASSWORD').length > 0,
      authenticated: sessionAuth,
      user,
      signupOpen: canCreateAccount(req),
    });
  });

  app.get('/api/auth/me', (req: Request, res: Response) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ ok: false, code: 'AUTH_REQUIRED', error: 'Not signed in.' });
      return;
    }
    res.json({ ok: true, user });
  });

  // Create a new account (email + full name + password) and sign in immediately.
  app.post('/api/auth/signup', asyncRoute(async (req: Request, res: Response) => {
    if (!canCreateAccount(req)) {
      res.status(403).json({
        ok: false,
        code: 'SIGNUP_CLOSED',
        error: 'Account creation requires an existing signed-in operator. Contact your administrator.',
      });
      return;
    }
    const key = rateKey(req);
    const gate = rateLimited(key, signupAttempts, signupAttemptLimit);
    if (gate.limited) {
      res.setHeader('Retry-After', String(gate.retryAfter));
      res.status(429).json({ ok: false, code: 'SIGNUP_RATE_LIMITED', error: 'Too many attempts. Try again later.' });
      return;
    }

    const result = await createUser(req.body || {});
    if (!result.ok || !result.user) {
      noteFailure(key, signupAttempts);
      res.status(400).json({
        ok: false,
        code: 'SIGNUP_INVALID',
        field: result.field || null,
        error: result.error || 'Unable to create account.',
      });
      return;
    }

    loginAttempts.delete(key);
    signupAttempts.delete(key);
    invalidateUserCountCache();
    purgeExpiredSessions();

    // Preserve an existing administrator's session when provisioning an account.
    // Only the first loopback bootstrap account needs an automatically issued session.
    if (!hasActiveAuthSession(req)) {
      const token = createUserSession(result.user.id);
      setAuthCookie(res, token, req);
    }
    res.status(201).json({
      ok: true,
      authEnabled: true,
      authenticated: true,
      user: result.user,
    });
  }));

  app.post('/api/auth/login', asyncRoute(async (req: Request, res: Response) => {
    // Use Express's resolved client IP so a trusted reverse proxy does not make
    // every operator share one coarse sign-in bucket.
    const ip = String(req.ip || req.socket?.remoteAddress || 'unknown');
    const ipNow = Date.now();
    let ipBucket = loginIpAttempts.get(ip);
    if (!ipBucket || ipBucket.resetAt <= ipNow) {
      if (loginIpAttempts.size >= 1000 && !loginIpAttempts.has(ip)) loginIpAttempts.delete(loginIpAttempts.keys().next().value as string);
      ipBucket = { count: 0, resetAt: ipNow + 60_000 };
      loginIpAttempts.set(ip, ipBucket);
    }
    if (++ipBucket.count > 30) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((ipBucket.resetAt - ipNow) / 1000))));
      res.status(429).json({ ok: false, code: 'RATE_LIMITED', error: 'Too many sign-in attempts. Please wait a minute.' });
      return;
    }
    const email = String(req.body?.email ?? '').trim();
    const candidate = String(req.body?.password ?? '');
    const key = rateKey(req, email ? email.toLowerCase() : 'admin');
    const gate = rateLimited(key);
    if (gate.limited) {
      res.setHeader('Retry-After', String(gate.retryAfter));
      res.status(429).json({ ok: false, code: 'LOGIN_RATE_LIMITED', error: 'Too many failed sign-in attempts. Try again later.' });
      return;
    }

    // --- Email/password account sign-in ---
    if (email) {
      const user = await authenticateUser(email, candidate);
      if (!user) {
        noteFailure(key);
        res.status(401).json({ ok: false, code: 'INVALID_CREDENTIALS', error: 'Invalid email or password.' });
        return;
      }
      loginAttempts.delete(key);
      const token = createUserSession(user.id);
      setAuthCookie(res, token, req);
      res.json({ ok: true, authEnabled: true, authenticated: true, user });
      return;
    }

    // --- Legacy admin password sign-in ---
    if (!getSecret('ADMIN_PASSWORD')) {
      res.status(400).json({
        ok: false,
        code: 'ADMIN_PASSWORD_NOT_CONFIGURED',
        error: 'ADMIN_PASSWORD is not configured in server .env. Sign in with your email account or create an account.',
      });
      return;
    }
    if (!constantTimePasswordMatch(candidate)) {
      noteFailure(key);
      res.status(401).json({ ok: false, code: 'INVALID_PASSWORD', error: 'Invalid admin password' });
      return;
    }
    loginAttempts.delete(key);
    const token = createSessionToken();
    setAuthCookie(res, token, req);
    res.json({ ok: true, authEnabled: true, authenticated: true });
  }));

  app.post('/api/auth/logout-all', (req: Request, res: Response) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ ok: false, code: 'AUTH_REQUIRED', error: 'A signed-in user account is required.' });
      return;
    }
    const revoked = revokeAllUserSessions(user.id);
    clearAuthCookie(res, req);
    res.json({ ok: true, authenticated: false, revokedSessions: revoked });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    const token = getRequestSessionToken(req);
    invalidateAdminSession(token);
    destroyUserSession(token);
    clearAuthCookie(res, req);
    res.json({ ok: true, authEnabled: true, authenticated: false });
  });

  // ---------------- account security: password change and session revocation
  // apiAuthMiddleware is mounted before express.json() above. /api/auth/* is intentionally reachable
  // before authentication, so each handler below re-resolves the account from
  // the session itself; no client supplied identifier can act on another
  // account. /api/users/* additionally passes the middleware adminOnly check.

  app.post('/api/auth/change-password', asyncRoute(async (req: Request, res: Response) => {
    const account = getAuthenticatedUser(req);
    if (!account) {
      res.status(403).json({
        ok: false,
        code: 'ACCOUNT_REQUIRED',
        error: 'Sign in with an email account to change a password. The server ADMIN_PASSWORD is changed in .env.',
      });
      return;
    }
    const ip = req.socket?.remoteAddress || 'unknown';
    const key = `${ip}:password-change:${account.id}`;
    const gate = rateLimited(key, loginAttempts);
    if (gate.limited) {
      res.setHeader('Retry-After', String(gate.retryAfter));
      res.status(429).json({ ok: false, code: 'RATE_LIMITED', error: 'Too many attempts. Try again later.' });
      return;
    }
    const result = await changeUserPassword(
      account.id,
      String(req.body?.currentPassword ?? ''),
      String(req.body?.newPassword ?? ''),
      getRequestSessionToken(req)
    );
    if (!result.ok) {
      if (result.field === 'currentPassword') noteFailure(key, loginAttempts);
      res.status(result.field ? 400 : 409).json({
        ok: false,
        code: 'PASSWORD_CHANGE_FAILED',
        field: result.field || null,
        error: result.error || 'Unable to change the password.',
      });
      return;
    }
    loginAttempts.delete(key);
    res.json({
      ok: true,
      user: result.user,
      revokedSessions: result.revokedSessions ?? 0,
      message: 'Password updated. Other devices were signed out.',
    });
  }));

  app.post('/api/auth/revoke-sessions', (req: Request, res: Response) => {
    const account = getAuthenticatedUser(req);
    if (!account) {
      res.status(403).json({ ok: false, code: 'ACCOUNT_REQUIRED', error: 'Sign in with an email account first.' });
      return;
    }
    const keepCurrent = req.body?.keepCurrent !== false;
    const revoked = destroyUserSessions(account.id, keepCurrent ? getRequestSessionToken(req) : null);
    if (!keepCurrent) clearAuthCookie(res, req);
    res.json({ ok: true, revokedSessions: revoked, authenticated: keepCurrent });
  });

  app.get('/api/auth/sessions', (req: Request, res: Response) => {
    const account = getAuthenticatedUser(req);
    if (!account) {
      res.status(403).json({ ok: false, code: 'ACCOUNT_REQUIRED', error: 'Sign in with an email account first.' });
      return;
    }
    res.json({ ok: true, activeSessions: countUserSessions(account.id) });
  });

  // ---------------- owner/admin account administration
  const requireAccountAdmin = (req: Request, res: Response): boolean => {
    const account = getAuthenticatedUser(req);
    // A legacy ADMIN_PASSWORD session has no account row and stays owner-equivalent.
    if (account && account.role !== 'owner' && account.role !== 'admin') {
      res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'Administrator permission required.' });
      return false;
    }
    return true;
  };

  /**
   * Owner accounts are managed only by another owner (or the legacy
   * ADMIN_PASSWORD recovery session). Without this, an admin could disable the
   * owner or grant itself ownership and escape the intended privilege boundary.
   */
  const mayManageTarget = (req: Request, res: Response, targetRole: string, grantingOwner = false): boolean => {
    const actor = getAuthenticatedUser(req);
    if (!actor) return true; // legacy ADMIN_PASSWORD session is owner-equivalent
    if (actor.role === 'owner') return true;
    if (targetRole === 'owner' || grantingOwner) {
      res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'Only an owner can manage owner accounts or grant ownership.' });
      return false;
    }
    return true;
  };

  app.get('/api/users', (req: Request, res: Response) => {
    if (!requireAccountAdmin(req, res)) return;
    res.json({
      ok: true,
      users: listUsers().map((user) => ({ ...user, activeSessions: countUserSessions(user.id) })),
    });
  });

  app.post('/api/users/:id/status', (req: Request, res: Response) => {
    if (!requireAccountAdmin(req, res)) return;
    const active = req.body?.active;
    if (typeof active !== 'boolean') {
      res.status(400).json({ ok: false, code: 'INVALID_BODY', error: 'active must be a boolean.' });
      return;
    }
    const target = listUsers().find((user) => user.id === String(req.params.id));
    if (target && !mayManageTarget(req, res, target.role)) return;
    const result = setUserActive(String(req.params.id), active);
    if (!result.ok) {
      res.status(result.field ? 409 : 404).json({ ok: false, code: 'ACCOUNT_UPDATE_FAILED', error: result.error });
      return;
    }
    invalidateUserCountCache();
    res.json({ ok: true, user: result.user, revokedSessions: result.revokedSessions ?? 0 });
  });

  app.post('/api/users/:id/role', (req: Request, res: Response) => {
    if (!requireAccountAdmin(req, res)) return;
    const role = String(req.body?.role ?? '');
    const target = listUsers().find((user) => user.id === String(req.params.id));
    if (target && !mayManageTarget(req, res, target.role, role === 'owner')) return;
    const result = setUserRole(String(req.params.id), role as any);
    if (!result.ok) {
      res.status(result.field === 'role' && result.error === 'Unknown role.' ? 400 : result.field ? 409 : 404)
        .json({ ok: false, code: 'ACCOUNT_UPDATE_FAILED', error: result.error });
      return;
    }
    res.json({ ok: true, user: result.user, revokedSessions: result.revokedSessions ?? 0 });
  });

  app.post('/api/users/:id/revoke-sessions', (req: Request, res: Response) => {
    if (!requireAccountAdmin(req, res)) return;
    const target = listUsers().find((user) => user.id === String(req.params.id));
    if (target && !mayManageTarget(req, res, target.role)) return;
    const revoked = destroyUserSessions(String(req.params.id));
    res.json({ ok: true, revokedSessions: revoked });
  });


  const buildTelemetryOverview = (
    state = getConsoleState(),
    validations = validateState(state),
    publicDemoUrl: string | null = getCachedTunnelUrlSync()
  ) => {
    const okChecks = validations.filter((v) => v.level === 'ok').length;
    const wnChecks = validations.filter((v) => v.level === 'wn').length;
    const erChecks = validations.filter((v) => v.level === 'er').length;
    const totalChecks = Math.max(1, validations.length);

    const bridgeStatus = viciBridge ? viciBridge.getStatus() : null;
    const bridgeAnalytics = getBridgeAnalyticsSummary();
    const simLogs = listSimulatorCallLogs(undefined, 100);
    // Older sandbox/local-speech logs contained synthetic latency; never mix them
    // into the measured Deepgram/bridge figures. Keep the logs themselves intact.
    const simTtfbValues = simLogs
      .filter((s) => s.upstreamMode === 'deepgram')
      .map((s) => s.avgTtfbMs)
      .filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0);
    // Average the retained per-session means, rather than assigning equal
    // weight to channels with different numbers of sessions.
    const bridgeTtfbValues = listBridgeCallLogs(getBridgeLogRetention())
      .map((call) => call.avgTtfbMs)
      .filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0);
    const retainedTtfbValues = [...bridgeTtfbValues, ...simTtfbValues];
    const combinedTtfb = retainedTtfbValues.length
      ? Math.round(retainedTtfbValues.reduce((a, b) => a + b, 0) / retainedTtfbValues.length)
      : null;

    const secrets = getSecretsStatus();
    const configuredKeysCount = Object.values(secrets).filter((s) => s.configured).length;
    const dgConfigured = Boolean(secrets.DEEPGRAM_API_KEY?.configured);

    let recordingsFilesCount = 0;
    let recordingsTotalBytes = 0;
    try {
      const recDir = path.join(DATA_DIR, 'recordings');
      if (fs.existsSync(recDir)) {
        for (const fn of fs.readdirSync(recDir)) {
          if (fn.endsWith('.wav')) {
            recordingsFilesCount += 1;
            recordingsTotalBytes += fs.statSync(path.join(recDir, fn)).size;
          }
        }
      }
    } catch {}

    const allQaTests = Object.values(state.tests || {}).flat();
    const qaPassed = allQaTests.filter((t) => t.r === 'ok').length;
    const qaFailed = allQaTests.filter((t) => t.r === 'f').length;
    const qaPending = allQaTests.filter((t) => t.r === 'p').length;

    const revs = listRevisions(50);
    let registeredUsers = 0;
    try {
      registeredUsers = countUsers();
    } catch {}

    // These are configuration heuristics, not a security audit or certification.
    const preflightScore = Math.max(0, Math.min(100, Math.round(((okChecks - erChecks * 8 - wnChecks * 2) / totalChecks) * 100)));
    const hasPipelineModels = Boolean(
      state.services?.stt?.model && state.services?.llm?.model && state.services?.tts?.model
    );
    const activeSttProv = state.providers.find((p) => p.kind === 'stt' && p.id === state.services?.stt?.providerId);
    const activeTtsProv = state.providers.find((p) => p.kind === 'tts' && p.id === state.services?.tts?.providerId);
    const localSpeechActive = activeSttProv?.type === 'speech_service' && activeTtsProv?.type === 'speech_service';
    const pipelineScore = hasPipelineModels ? (dgConfigured || localSpeechActive ? 100 : 92) : 55;
    const bridgeScore = bridgeStatus?.audioSocketListening && bridgeStatus?.sipRtpListening ? 100 : 0;
    const authEnforced = isAuthEnabled();
    const allowedIps = getSecret('BRIDGE_ALLOWED_IPS').trim();
    const restrictedPeers = !allowedIps || !allowedIps.split(',').some((rule) => /^(?:\*|\d+\.\d+\.\d+\.\d+\/0)$/.test(rule.trim()));
    const securityScore = (authEnforced ? 50 : 0) + (restrictedPeers ? 50 : 0);
    const storageScore = revs.length > 0 ? 100 : 90;
    const disclosureCount = state.campaigns.filter((c) => String(c.disclosure || '').trim().length >= 10).length;
    const disclosuresReady = disclosureCount === state.campaigns.length;
    const complianceScore = disclosuresReady && erChecks === 0 ? 100 : 78;

    const overallQualityScore = Math.round(
      preflightScore * 0.34 +
        pipelineScore * 0.20 +
        bridgeScore * 0.14 +
        securityScore * 0.12 +
        storageScore * 0.10 +
        complianceScore * 0.10
    );

    const qualityGrade =
      overallQualityScore >= 97 && erChecks === 0
        ? 'S+'
        : overallQualityScore >= 92 && erChecks === 0
          ? 'A+'
          : overallQualityScore >= 85
            ? 'A'
            : overallQualityScore >= 75
              ? 'B'
              : 'C';

    const mem = process.memoryUsage();

    return {
      generatedAt: new Date().toISOString(),
      quality: {
        score: overallQualityScore,
        grade: qualityGrade,
        certified: false,
        assessment: 'Configuration estimate only; not a security audit or certification.',
        checks: { passed: okChecks, warnings: wnChecks, errors: erChecks, total: validations.length },
        pillars: [
          { id: 'preflight', label: 'Pre-Flight Schema Audit', score: preflightScore, detail: `${okChecks}/${validations.length} checks` },
          {
            id: 'pipeline',
            label: 'Neural Speech Pipeline',
            score: pipelineScore,
            detail: localSpeechActive
              ? 'Local speech providers selected (health not assessed)'
              : dgConfigured
                ? 'API key configured (health not assessed)'
                : 'Model selection only',
          },
          { id: 'bridge', label: 'VICIdial Dual Bridge', score: bridgeScore, detail: bridgeStatus?.audioSocketListening ? `TCP :${bridgeStatus.audioSocketPort} · UDP :${bridgeStatus.sipPort}` : 'Standby' },
          { id: 'security', label: 'Auth & Peer Configuration', score: securityScore, detail: `${authEnforced ? 'Auth enforced' : 'Local bootstrap only'} · ${restrictedPeers ? 'Peer allowlist configured/default' : 'Peer allowlist open'}; not a security assessment` },
          { id: 'storage', label: 'SQLite WAL + JSON Mirror', score: storageScore, detail: `${revs.length} revisions` },
          { id: 'compliance', label: 'Disclosure Configuration', score: complianceScore, detail: `${disclosureCount}/${state.campaigns.length} disclosures configured; not a compliance review` },
        ],
      },
      inventory: {
        agentsTotal: state.agents.length,
        agentsBargeInInstant: state.agents.filter((a) => a.behavior?.bargeIn === 'instant').length,
        agentsExpressive: state.agents.filter((a) => a.behavior?.vocalGestures).length,
        campaignsTotal: state.campaigns.length,
        totalMaxCallsCapacity: state.campaigns.reduce((s, c) => s + (c.maxCallsEnabled === false ? 0 : Number(c.maxCalls || 0)), 0),
        functionsTotal: state.functions.length,
        providersTotal: state.providers.length,
        qaTotal: allQaTests.length,
        qaPassed,
        qaPending,
        qaFailed,
        registeredUsers,
        authEnforced,
        revisionsCount: revs.length,
        configuredSecretsCount: configuredKeysCount,
        deepgramConfigured: dgConfigured,
      },
      traffic: {
        activeCalls: bridgeStatus?.activeCallsCount || 0,
        totalBridgeCalls: bridgeAnalytics.totalBridgeCalls,
        totalSimulatorCalls: bridgeAnalytics.totalSimulatorCalls,
        totalCallsAllChannels: bridgeAnalytics.totalBridgeCalls + bridgeAnalytics.totalSimulatorCalls,
        retentionLimits: bridgeAnalytics.retentionLimits,
        closerTransfers: bridgeAnalytics.transfersCount,
        transferRatePct: bridgeAnalytics.transferRatePct,
        dncBlocked: bridgeAnalytics.dncCount,
        avgTtfbMs: combinedTtfb,
        p95TtfbMs: bridgeAnalytics.p95TtfbMs,
        avgDurationSec: bridgeAnalytics.avgDurationSec,
        recordingsCount: recordingsFilesCount,
        recordingsBytes: recordingsTotalBytes,
        rejectedUntrustedIp: bridgeStatus?.rejectedUntrustedIpCount || 0,
        rejectedOverCapacity: bridgeStatus?.rejectedOverCapacityCount || 0,
        byTransport: bridgeAnalytics.byTransport,
        dispositions: bridgeAnalytics.dispositions,
      },
      runtime: {
        uptimeSec: Math.round(process.uptime()),
        nodeVersion: process.version,
        rssMb: Math.round(mem.rss / 1048576),
        heapMb: Math.round(mem.heapUsed / 1048576),
        httpPort: Number(process.env.PORT || 533),
        httpHost: process.env.HOST || '127.0.0.1',
        lanIp: getPreferredLanIpv4(),
        allowedPeerIp: allowedIps || 'loopback only',
        audioSocketPort: bridgeStatus?.audioSocketPort || state.vici.bridgePort,
        sipPort: bridgeStatus?.sipPort || state.vici.sipPort,
        audioSocketListening: bridgeStatus?.audioSocketListening ?? false,
        sipRtpListening: bridgeStatus?.sipRtpListening ?? false,
        bridgeStatusAvailable: Boolean(bridgeStatus),
        publicDemoUrl,
      },
      agentMatrix: state.agents.map((a) => ({
        id: a.id,
        name: a.name,
        mode: a.mode,
        bargeIn: a.behavior?.bargeIn || 'instant',
      })),
    };
  };

  const buildPayload = (state = getConsoleState(), publicDemoUrlOverride?: string | null) => {
    const validations = validateState(state);
    const counts = {
      ok: validations.filter((v) => v.level === 'ok').length,
      wn: validations.filter((v) => v.level === 'wn').length,
      er: validations.filter((v) => v.level === 'er').length,
    };
    const settingsByCampaignId = Object.fromEntries(
      state.campaigns.map((campaign) => {
        const agent = primaryCampaignAgent(state, campaign);
        const agents = campaignAgentIds(campaign).map((id) => state.agents.find((entry) => entry.id === id)).filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
        return [campaign.id, {
          campaignId: campaign.id,
          campaignName: campaign.name,
          agentId: agent?.id || null,
          agentIds: agents.map((entry) => entry.id),
          settings: agent ? buildDeepgramSettings(state, agent, campaign) : null,
          settingsByAgentId: Object.fromEntries(agents.map((entry) => [entry.id, buildDeepgramSettings(state, entry, campaign)])),
        }];
      })
    );
    const settingsByAgentId = Object.fromEntries(
      state.agents.map((agent) => {
        const campaigns = state.campaigns.filter((campaign) => campaignHasAgent(campaign, agent.id));
        const selectedCampaign = campaigns.length === 1 ? campaigns[0] : undefined;
        return [agent.id, {
          agentId: agent.id,
          agentName: agent.name,
          campaignIds: campaigns.map((campaign) => campaign.id),
          settings: selectedCampaign ? buildDeepgramSettings(state, agent, selectedCampaign) : null,
        }];
      })
    );
    const pubUrl = publicDemoUrlOverride !== undefined ? publicDemoUrlOverride : getCachedTunnelUrlSync();
    return {
      state,
      validations,
      counts,
      readiness: { ready: getDeploymentReadinessBlockers(state).length === 0, blockers: getDeploymentReadinessBlockers(state) },
      settingsByAgentId,
      settingsByCampaignId,
      viciConfig: generateViciConfig(state),
      revisions: listRevisions(12),
      secrets: getSecretsStatus(),
      viciBridge: viciBridge ? viciBridge.getStatus() : null,
      publicDemoUrl: pubUrl,
      telemetry: buildTelemetryOverview(state, validations, pubUrl),
    };
  };

  // Container/orchestrator probes. Liveness must not depend on external providers.
  app.get('/health/live', (_req: Request, res: Response) => {
    res.status(200).json({ ok: true, status: 'live', service: 'voice-agent-console' });
  });

  // Readiness verifies local persisted state only; upstream outages must not cause restart loops.
  app.get('/health/ready', (_req: Request, res: Response) => {
    try {
      const state = getConsoleState();
      const stateUsable = Boolean(
        state && Array.isArray(state.agents) && Array.isArray(state.campaigns) &&
        Array.isArray(state.providers) && state.services && typeof state.services === 'object'
      );
      if (!stateUsable) {
        res.status(503).json({ ok: false, status: 'not_ready', service: 'voice-agent-console', reason: 'application_state_unavailable' });
        return;
      }
      res.status(200).json({ ok: true, status: 'ready', service: 'voice-agent-console', checks: { applicationState: 'ok' } });
    } catch {
      // Never expose filesystem paths, database errors, secrets, or configuration in probes.
      res.status(503).json({ ok: false, status: 'not_ready', service: 'voice-agent-console', reason: 'application_state_unavailable' });
    }
  });

  app.get('/api/health', (req: Request, res: Response) => {
    const authed = isRequestAuthorized(req);
    res.json({
      ok: true,
      step: 4,
      service: 'voice-agent-console',
      storage: 'sqlite+json',
      authEnabled: isAuthEnabled(),
      authenticated: authed,
      websocket: '/ws/simulator',
      viciMonitorWs: '/ws/vici-monitor',
      ...(authed ? { viciBridge: viciBridge ? viciBridge.getStatus() : null } : {}),
      ...(authed ? { secrets: getSecretsStatus() } : {}),
    });
  });

  app.get('/api/state', asyncRoute(async (_req: Request, res: Response) => {
    const liveTunnel = await discoverActiveTunnelUrl();
    res.json({ ok: true, ...buildPayload(getConsoleState(), liveTunnel) });
  }));

  app.get('/api/telemetry/overview', asyncRoute(async (_req: Request, res: Response) => {
    const state = getConsoleState();
    const liveTunnel = await discoverActiveTunnelUrl();
    res.json({
      ok: true,
      telemetry: buildTelemetryOverview(state, validateState(state), liveTunnel),
      publicDemoUrl: liveTunnel,
    });
  }));

  app.get('/api/demo-tunnel/status', asyncRoute(async (_req: Request, res: Response) => {
    const url = await discoverActiveTunnelUrl();
    res.json({
      ok: true,
      active: Boolean(url),
      publicUrl: url,
      loginUrl: url ? `${url}/login` : null,
      signupUrl: url ? `${url}/signup` : null,
      lanIp: getPreferredLanIpv4(),
    });
  }));

  app.post('/api/demo-tunnel/start', asyncRoute(async (req: Request, res: Response) => {
    if (!isAuthEnabled() || !hasActiveAuthSession(req)) {
      res.status(403).json({ ok: false, error: 'Sign in before opening a public tunnel.' });
      return;
    }
    const port = Number(process.env.PORT || 533);
    if (!(await isTunnelProxyReady(port))) {
      res.status(409).json({ ok: false, error: 'The local tunnel proxy is not trusted. Configure TRUST_PROXY for the cloudflared connection and restart the console before starting a tunnel.' });
      return;
    }
    const out = await startPublicDemoTunnel(port);
    if (!out.ok || !out.publicUrl) {
      res.status(500).json({ ok: false, error: out.error || 'Could not start public tunnel.' });
      return;
    }
    res.json({
      ok: true,
      active: true,
      publicUrl: out.publicUrl,
      loginUrl: `${out.publicUrl}/login`,
      signupUrl: `${out.publicUrl}/signup`,
    });
  }));

  app.post('/api/demo-tunnel/stop', (_req: Request, res: Response) => {
    stopPublicDemoTunnel();
    res.json({ ok: true, active: false, publicUrl: null });
  });

  // Smoke test: did my saved change reach the running server and the next call?
  // Read-only; any signed-in role may run it. `draft` is the on-screen copy, to flag unsaved edits.
  app.post('/api/smoke-test', (req: Request, res: Response) => {
    const kind = String(req.body?.kind || '');
    const id = String(req.body?.id || '').slice(0, 200);
    if ((kind !== 'agent' && kind !== 'campaign') || !id) {
      res.status(400).json({ ok: false, error: 'kind must be "agent" or "campaign", with an id.' });
      return;
    }
    try {
      const state = getConsoleState();
      const draft = req.body?.draft && typeof req.body.draft === 'object' ? req.body.draft : undefined;
      const revisions = recentRevisionSnapshots(50);
      res.json({ ok: true, result: kind === 'agent' ? smokeTestAgent(state, id, draft, revisions) : smokeTestCampaign(state, id, draft, revisions) });
    } catch (error) {
      res.status(500).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.put('/api/state', (req: Request, res: Response) => {
    try {
      const bodyState = req.body?.state ?? req.body;
      // Only owners/admins may change where stored credentials are sent
      // (VICIdial/AMI/SIP hosts, provider endpoints, webhook URLs). A legacy
      // ADMIN_PASSWORD session has no account and is owner-equivalent.
      const account = getAuthenticatedUser(req);
      if (account && account.role !== 'owner' && account.role !== 'admin') {
        const blocked = credentialRoutingChanges(getConsoleState(), normalizeState(bodyState));
        if (blocked.length) {
          res.status(403).json({
            ok: false,
            code: 'FORBIDDEN',
            error: `Administrator permission required to change ${blocked.join(', ')}.`,
            blocked,
          });
          return;
        }
      }
      const guarded = enforceLockedProfiles(getConsoleState(), normalizeState(bodyState));
      const { state, changes, revisionId } = saveConsoleState(guarded);
      res.json({
        ok: true,
        changes,
        revisionId,
        ...buildPayload(state),
      });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'Failed to save console state' });
    }
  });

  app.post('/api/state/reset', (_req: Request, res: Response) => {
    const fresh = createDefaultState();
    const { state, changes, revisionId } = saveConsoleState(fresh, 'Reset console to factory defaults');
    res.json({
      ok: true,
      changes,
      revisionId,
      ...buildPayload(state),
    });
  });

  // Shared greeting catalog. The server database is authoritative for calls;
  // the static site uses its own bundled copy and browser-local rotation.
  app.get('/api/greetings', (_req: Request, res: Response) => {
    const greetings = listGreetingLibrary();
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ ok: true, count: greetings.length, greetings });
  });

  // Step 2: Simulator call log history endpoints
  app.get('/api/simulator/logs', (req: Request, res: Response) => {
    const agentId = typeof req.query.agentId === 'string' ? req.query.agentId : undefined;
    const campaignId = typeof req.query.campaignId === 'string' ? req.query.campaignId : undefined;
    const requested = typeof req.query.limit === 'string' ? Number(req.query.limit) : 20;
    const limit = Number.isFinite(requested) && requested > 0 ? Math.max(1, Math.min(100, Math.floor(requested))) : 20;
    const logs = listSimulatorCallLogs(agentId, limit).filter((row) => !campaignId || row.campaignId === campaignId);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ ok: true, count: logs.length, logs });
  });

  app.delete('/api/simulator/logs', (req: Request, res: Response) => {
    const agentId = typeof req.query.agentId === 'string' ? req.query.agentId : undefined;
    try {
      clearSimulatorCallLogs(agentId);
      res.json({ ok: true });
    } catch {
      res.status(500).json({ ok: false, error: 'Could not delete all test recordings; some audio may already have been removed, but history was not cleared. Check server storage permissions and retry.' });
    }
  });

  // Upload is allowed only for a completed test that explicitly opted in. The
  // normal API auth/Origin guard applies to upload, playback and deletion.
  const simulatorAudioBody = express.raw({ type: 'application/octet-stream', limit: MAX_SIMULATOR_RECORDING_BYTES });
  app.put('/api/simulator/recordings/:id', (req, res, next) => {
    simulatorAudioBody(req, res, (err: any) => {
      if (!err) { next(); return; }
      const tooLarge = err.type === 'entity.too.large';
      res.status(tooLarge ? 413 : 400).json({ ok: false, error: tooLarge
        ? 'The browser recording exceeds the 20 MB limit.' : 'Could not read the browser recording upload.' });
    });
  }, (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const log = getSimulatorCallLog(id);
    if (!log) { res.status(404).json({ ok: false, error: 'Browser test not found.' }); return; }
    if (!log.recordingRequested || log.recordingStatus !== 'pending') {
      res.status(409).json({ ok: false, error: 'This test did not opt in to a new recording, or it was already saved or deleted.' });
      return;
    }
    const mime = String(req.get('X-Recording-Type') || '').split(';')[0].trim().toLowerCase();
    const data = req.body;
    if (!Buffer.isBuffer(data) || !isSupportedRecording(data, mime)) {
      res.status(400).json({ ok: false, error: 'Invalid or unsupported audio recording.' });
      return;
    }
    let fileName: string | null = null;
    try {
      fileName = writeSimulatorRecording(id, data, mime);
      const attached = attachSimulatorRecording(id, fileName, mime, data.length, req.get('X-Recording-Truncated') === '1');
      if (!attached) {
        removeSimulatorRecording(fileName);
        res.status(409).json({ ok: false, error: 'Test history changed before audio could be saved.' });
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json({ ok: true, bytes: data.length, mime });
    } catch {
      if (fileName) { try { removeSimulatorRecording(fileName); } catch {} }
      res.status(500).json({ ok: false, error: 'Could not save the browser test recording.' });
    }
  });

  app.get('/api/simulator/recordings/:id', (req: Request, res: Response) => {
    const log = getSimulatorCallLog(String(req.params.id || ''));
    try {
      const fullPath = log?.recordingStatus === 'available' && log.recordingFile
        ? resolveSimulatorRecording(log.recordingFile) : null;
      if (!fullPath || !log?.recordingMime) { res.status(404).json({ ok: false, error: 'Browser test recording not found.' }); return; }
      res.setHeader('Content-Type', log.recordingMime);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.sendFile(fullPath);
    } catch {
      res.status(500).json({ ok: false, error: 'Could not read the browser test recording.' });
    }
  });

  app.delete('/api/simulator/recordings/:id', (req: Request, res: Response) => {
    try {
      if (!deleteSimulatorRecording(String(req.params.id || ''))) {
        res.status(404).json({ ok: false, error: 'Browser test not found.' });
        return;
      }
      res.json({ ok: true });
    } catch {
      res.status(500).json({ ok: false, error: 'Could not delete the recording. Check server storage permissions and retry.' });
    }
  });

  // ==================== STEP 3: VICIDIAL BRIDGE ENDPOINTS ====================

  const handleRegisterCall = (req: Request, res: Response) => {
    if (!viciBridge) {
      res.status(503).send('ERROR: VICIdial Bridge not initialized');
      return;
    }
    // Only plain string fields are accepted from the dialer; anything else is ignored.
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const merged: Record<string, string> = {};
    for (const [k, v] of Object.entries({ ...(req.query as Record<string, unknown>), ...body })) {
      if (typeof v === 'string' || typeof v === 'number') merged[k] = String(v);
    }
    let reg: ReturnType<NonNullable<typeof viciBridge>['registerPreCall']>;
    try {
      reg = viciBridge.registerPreCall({
        uniqueid: merged.uniqueid,
        vici_cid: merged.vici_cid || merged.caller_code,
        phone: merged.phone,
        exten: merged.exten,
        channel: merged.channel,
        agent_user: merged.agent_user,
        amd: merged.amd,
        amd_sig: merged.amd_sig,
      });
    } catch (err) {
      // A wrong or unassigned extension is the dialer's mistake, not a server failure.
      res.status(400).type('text/plain').send(`ERROR: ${err instanceof Error ? err.message : 'Call registration failed.'}`);
      return;
    }

    const wantsJson =
      merged.format === 'json' ||
      String(req.headers.accept || '').includes('application/json');
    if (wantsJson) {
      res.json({ ok: true, ...reg });
    } else {
      // Plain 36-char RFC4122 UUID for Asterisk Set(_BRIDGE_UUID=${CURL(...)})
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.send(reg.uuid);
    }
  };

  app.get('/api/vici/register-call', handleRegisterCall);
  app.post('/api/vici/register-call', handleRegisterCall);
  app.get('/api/vici/precall', handleRegisterCall);
  app.post('/api/vici/precall', handleRegisterCall);

  reconcileOpenConnections();

  app.get('/api/usage/report', asyncRoute(async (req: Request, res: Response) => {
    const requested = typeof req.query.days === 'string' ? Number(req.query.days) : 7;
    const days = Number.isFinite(requested) ? Math.max(1, Math.min(60, Math.floor(requested))) : 7;
    const forceCredit = req.query.refresh === '1' || req.query.refresh === 'true';
    const credit = await fetchDeepgramCreditBalance(forceCredit);
    res.json({ ok: true, ...buildUsageReport(readLedger(), undefined, days), credit });
  }));

  app.get('/api/deepgram/balance', asyncRoute(async (req: Request, res: Response) => {
    const force = req.query.refresh === '1' || req.query.refresh === 'true';
    const credit = await fetchDeepgramCreditBalance(force);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ ok: credit.ok, credit });
  }));

  app.get('/api/alerts', (_req: Request, res: Response) => {
    res.json({ ok: true, ...listAlerts() });
  });

  app.post('/api/alerts/ack', (req: Request, res: Response) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const id = typeof body.id === 'string' && body.id ? body.id.slice(0, 40) : undefined;
    res.json({ ok: true, changed: acknowledgeAlerts(id), ...listAlerts() });
  });

  app.get('/api/bot-sleep', (_req: Request, res: Response) => {
    res.json({ ok: true, ...getBotSleep() });
  });

  app.post('/api/bot-sleep', (req: Request, res: Response) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    if (typeof body.sleeping !== 'boolean') {
      res.status(400).json({ ok: false, error: 'Send {"sleeping": true} or {"sleeping": false}.' });
      return;
    }
    setBotSleep(body.sleeping, 'console');
    // Optionally cut calls already in progress; by default they finish normally.
    const ended = body.sleeping && body.endActiveCalls === true && viciBridge ? viciBridge.hangupAllCalls() : 0;
    res.json({ ok: true, ...getBotSleep(), endedActiveCalls: ended });
  });

  // Campaign dialing: a separate switch from bot sleep. Off turns the console's campaigns off in
  // VICIdial so it stops dialing; on turns back exactly the ones this switch turned off.
  // Calls already in progress are never touched.
  app.get('/api/campaign-dialing', (_req: Request, res: Response) => {
    res.json({ ok: true, ...getCampaignDialing() });
  });

  app.post('/api/campaign-dialing', async (req: Request, res: Response) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    if (typeof body.off !== 'boolean') {
      res.status(400).json({ ok: false, error: 'Send {"off": true} or {"off": false}.' });
      return;
    }
    setCampaignDialingFlag(body.off, 'console');
    let dialer: Awaited<ReturnType<typeof applyCampaignDialing>>;
    try {
      const st = getConsoleState();
      dialer = await applyCampaignDialing(body.off, st.campaigns, new VicidialApiClient(st.vici));
    } catch (err: any) {
      dialer = { changed: [], failed: [{ campaign: '', error: String(err?.message || err).slice(0, 200) }], skipped: '' };
    }
    res.json({ ok: true, ...getCampaignDialing(), dialer });
  });

  app.get('/api/vici/status', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      bridge: viciBridge ? viciBridge.getStatus() : null,
      campaignDialing: getCampaignDialing(),
      logs: listBridgeCallLogs(20),
    });
  });

  // Carrier & dialplan: what to paste into VICIdial, and whether the dialer's live carrier agrees with this console.
  app.get('/api/vici/carrier', (_req: Request, res: Response) => {
    res.json({ ok: true, sheet: buildCarrierSheet(getConsoleState()) });
  });
  app.post('/api/vici/carrier/compare', asyncRoute(async (_req: Request, res: Response) => {
    res.json({ ok: true, comparison: await compareCarrierWithDialer(getConsoleState()) });
  }));
  app.post('/api/vici/carrier/check', asyncRoute(async (_req: Request, res: Response) => {
    // Read-only hop checks. The optional test dial (which can ring a closer) is only available from the command line.
    res.json({ ok: true, rows: await runPathProbes(getConsoleState().vici) });
  }));

  // Copy the dialer's carrier settings into this console (scan first; apply only when asked).
  app.post('/api/vici/dialer-import', asyncRoute(async (req: Request, res: Response) => {
    const scan = await scanDialerSettings(getConsoleState());
    let applied: string[] = [];
    if (req.body?.apply === true && scan.readOk) {
      const st = getConsoleState();
      const next = JSON.parse(JSON.stringify(st));
      for (const c of scan.changes) {
        if (!c.differs) continue;
        if (c.key === 'bridgeHost') next.vici.bridgeHost = c.dialer;
        if (c.key === 'sipPort') next.vici.sipPort = Number(c.dialer);
        applied.push(c.label);
      }
      if (applied.length) saveConsoleState(next, `Imported from dialer: ${applied.join(', ')}`);
    }
    res.json({ ok: true, scan, applied, state: applied.length ? buildPayload(getConsoleState()) : undefined });
  }));

  // Read-only report of everything the console and the dialer say about statuses, in-groups, campaigns, carrier and call routing.
  // Admin-only (auth-guard). ?live=0 skips every call to the dialer. Secrets are never included.
  app.get('/api/vici/dialer-config', asyncRoute(async (req: Request, res: Response) => {
    const st = getConsoleState();
    const report = await buildDialerConfig(st, {
      query: (fn, params) => new VicidialApiClient(st.vici).report(fn, params),
      ami: new AsteriskAmiClient(st.vici),
      logs: listBridgeCallLogs(getBridgeLogRetention()),
      live: String(req.query.live ?? '1') !== '0',
    });
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(report);
  }));

  // One-button check before deploying: simulated qualified call through the real bridge (mock dialer), then the live route hops.
  app.post('/api/vici/predeploy-test', asyncRoute(async (_req: Request, res: Response) => {
    const rows: Array<{ id: string; hop: string; ok: boolean | null; detail: string }> = [];
    const st = getConsoleState();
    const campaign = st.campaigns[0];
    if (!viciBridge || !campaign) {
      rows.push({ id: 'sim', hop: 'Simulated call and transfer', ok: false, detail: !campaign ? 'No campaign exists to test with.' : 'The bridge service is not running.' });
    } else {
      try {
        // Pick a scenario that actually qualifies for the campaign being tested.
        // Medicare campaigns require Part A+B + age 65-85 before transfer is allowed,
        // so the generic "qualified_xfer" caller (age 64, no Medicare) can never pass
        // the backend qualification guard and the simulated transfer never schedules.
        const simScenario = /medicare/i.test(`${campaign.viciCampaign || ''} ${campaign.name || ''}`)
          ? 'medicare_qualified_xfer'
          : 'qualified_xfer';
        const sim: any = await runSimulatedViciBridgeCall(viciBridge, { transport: 'sip_rtp', scenario: simScenario, upstream: 'mock_ai', campaignId: campaign.id });
        const reqs: any[] = (sim.viciRequestsReceived || sim.viciRequests || []).map((r: any) => r.query || r);
        const xfer = reqs.find((r) => r.function === 'ra_call_control' && /TRANSFER/.test(String(r.stage || '')));
        const hung = reqs.some((r) => r.function === 'ra_call_control' && r.stage === 'HANGUP');
        rows.push({
          id: 'sim',
          hop: 'Simulated call: bot qualifies the caller and asks the dialer to transfer',
          ok: !!xfer && !hung,
          detail: xfer ? `the bridge sent ${xfer.stage} to ${xfer.ingroup_choices || xfer.phone_number || 'the target'}${hung ? ', but then hung the caller up' : ' and kept the caller connected'} (practice dialer: proves the console's logic, not your real dialer)` : 'the bot never asked the dialer to transfer the call',
        });
      } catch (e: any) {
        rows.push({ id: 'sim', hop: 'Simulated call and transfer', ok: false, detail: `${String(e?.message || e)}${/Timed out/i.test(String(e?.message || e)) ? ' (the practice call did not finish: check that the first campaign has a bot assigned and its compliance rules filled in)' : ''}` });
      }
    }
    const live = await runPathProbes(st.vici);
    res.json({ ok: true, rows: [...rows, ...live.filter((r) => r.id !== 'dial')] });
  }));

  // CTO Assistant (read-only advisor, text + voice). Admin-only; capped so a stuck client cannot run up LLM/voice costs.
  let assistantWindowStart = Date.now();
  let assistantCount = 0;
  const assistantAllowed = (res: Response): boolean => {
    if (Date.now() - assistantWindowStart > 60_000) { assistantWindowStart = Date.now(); assistantCount = 0; }
    if (++assistantCount > 30) {
      res.status(429).json({ ok: false, error: 'The assistant is rate limited (30 requests a minute). Wait a moment.' });
      return false;
    }
    return true;
  };
  app.post('/api/assistant/chat', asyncRoute(async (req: Request, res: Response) => {
    if (!assistantAllowed(res)) return;
    try {
      const reply = await askAssistant({
        state: getConsoleState(),
        bridgeStatus: viciBridge ? viciBridge.getStatus() : null,
        turns: cleanTurns(req.body?.messages),
        voice: req.body?.voice === true,
      });
      res.json({ ok: true, reply });
    } catch (err: any) {
      res.status(502).json({ ok: false, error: String(err?.message || err).slice(0, 300) });
    }
  }));
  app.post('/api/assistant/stt', express.raw({ type: () => true, limit: 10 * 1024 * 1024 }), asyncRoute(async (req: Request, res: Response) => {
    if (!assistantAllowed(res)) return;
    try {
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const type = String(req.headers['content-type'] || 'audio/webm');
      const text = String(process.env.VOICE_ENGINE || '').toLowerCase() === 'own'
        ? await transcribeViaSpeechService(body, type, getSpeechServiceBaseUrl(), getSpeechServiceHeaders())
        : await transcribeAudio(body, type, getSecret('DEEPGRAM_API_KEY'));
      res.json({ ok: true, text });
    } catch (err: any) {
      res.status(502).json({ ok: false, error: String(err?.message || err).slice(0, 300) });
    }
  }));
  app.post('/api/assistant/tts', asyncRoute(async (req: Request, res: Response) => {
    if (!assistantAllowed(res)) return;
    try {
      const say = String(req.body?.text || '');
      const audio = String(process.env.VOICE_ENGINE || '').toLowerCase() === 'own'
        ? await synthesizeViaSpeechService(say, getSpeechServiceBaseUrl(), getSpeechServiceHeaders())
        : await synthesizeSpeech(say, getSecret('DEEPGRAM_API_KEY'));
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'no-store');
      res.send(audio);
    } catch (err: any) {
      res.status(502).json({ ok: false, error: String(err?.message || err).slice(0, 300) });
    }
  }));

  // Dialer reports: read-only. Dialer numbers come from the dialer; bot numbers from this console's own call records.
  const reportSources = () => buildSources(getConsoleState(), (st) => (fn, params) => new VicidialApiClient(st.vici).report(fn, params));
  const pickSource = (req: Request, res: Response) => {
    const id = String(req.query.dialer || 'default');
    const src = reportSources().find((s) => s.id === id);
    if (!src) res.status(404).json({ ok: false, error: `No dialer called "${id.slice(0, 40)}".` });
    return src;
  };
  const reportDate = (raw: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(raw || '')) ? String(raw) : new Date().toISOString().slice(0, 10));

  app.get('/api/reports/dialers', (_req: Request, res: Response) => {
    res.json({ ok: true, dialers: reportSources().map(({ id, label, type }) => ({ id, label, type })) });
  });

  app.get('/api/reports/realtime', asyncRoute(async (req: Request, res: Response) => {
    const src = pickSource(req, res);
    if (!src) return;
    const st = viciBridge ? viciBridge.getStatus() : null;
    res.json({ ok: true, report: await buildRealtime(src, getConsoleState(), { activeCalls: st?.activeCalls?.length || 0, capacity: null }) });
  }));

  app.get('/api/reports/campaigns', asyncRoute(async (req: Request, res: Response) => {
    const src = pickSource(req, res);
    if (!src) return;
    res.json({ ok: true, report: await buildCampaignReport(src, getConsoleState(), listBridgeCallLogs(getBridgeLogRetention()), reportDate(req.query.date)) });
  }));

  app.get('/api/reports/lists', asyncRoute(async (req: Request, res: Response) => {
    const src = pickSource(req, res);
    if (!src) return;
    res.json({ ok: true, report: await buildListReport(src, getConsoleState()) });
  }));

  app.get('/api/reports/bots', (req: Request, res: Response) => {
    const hours = Math.min(24 * 30, Math.max(1, Number(req.query.hours) || 24));
    res.json({ ok: true, report: buildBotReport(listBridgeCallLogs(getBridgeLogRetention()), hours) });
  });

  app.get('/api/reports/problems', (_req: Request, res: Response) => {
    res.json({ ok: true, problems: buildProblems(listBridgeCallLogs(getBridgeLogRetention()), listAlerts().alerts) });
  });

  // VICIdial User Activities & Stats API (read-only via non_agent_api.php using saved VICI API user & .env VICI_API_PASS).
  const handleViciUserActivity = asyncRoute(async (req: Request, res: Response) => {
    const src = pickSource(req, res);
    if (!src) return;
    const rawUser = String(req.query.user || req.query.users || req.query.agent_user || '').trim();
    const users = rawUser
      ? rawUser.split(/[\s,]+/).map((u) => u.trim()).filter(Boolean)
      : [];
    const date = reportDate(req.query.date);
    const dtRe = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/;
    const rawStart = String(req.query.start || req.query.datetime_start || '').trim();
    const rawEnd = String(req.query.end || req.query.datetime_end || '').trim();
    const datetimeStart = dtRe.test(rawStart) ? rawStart.replace('T', ' ') : `${date} 00:00:00`;
    const datetimeEnd = dtRe.test(rawEnd) ? rawEnd.replace('T', ' ') : `${date} 23:59:59`;
    const campaign = String(req.query.campaign || req.query.campaign_id || '').trim();
    const userGroup = String(req.query.userGroup || req.query.user_group || '').trim();

    const report = await buildUserActivityStats(src, {
      users,
      datetimeStart,
      datetimeEnd,
      campaign: campaign || undefined,
      userGroup: userGroup || undefined,
    });
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ ok: true, apiUser: getConsoleState().vici.apiUser, report });
  });
  app.get('/api/vici/users/activity', handleViciUserActivity);
  app.get('/api/reports/users', handleViciUserActivity);

  // Configure & optionally verify the VICIdial API User credentials (password stored strictly in server .env, never returned).
  app.post('/api/vici/api-user', asyncRoute(async (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const apiUser = String(body.apiUser || body.username || body.user || '').trim();
    const apiPass = typeof body.apiPass === 'string'
      ? body.apiPass
      : typeof body.password === 'string'
        ? body.password
        : '';
    const source = String(body.source || apiUser || '').trim();
    const rawBaseUrl = typeof body.viciBaseUrl === 'string' ? body.viciBaseUrl.trim() : '';
    const verify = body.verify === true;

    if (!apiUser || !/^[A-Za-z0-9_.@-]{1,20}$/.test(apiUser)) {
      res.status(400).json({ ok: false, error: 'Valid VICIdial API username is required (1–20 alphanumeric/._@- characters).' });
      return;
    }
    if (rawBaseUrl) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawBaseUrl);
      } catch {
        res.status(400).json({ ok: false, error: 'viciBaseUrl must be a valid http(s) URL.' });
        return;
      }
      if (!/^https?:$/i.test(parsedUrl.protocol)) {
        res.status(400).json({ ok: false, error: 'viciBaseUrl must use http:// or https://.' });
        return;
      }
    }

    const cur = getConsoleState();
    const nextVici = {
      ...cur.vici,
      apiUser,
      source: source || apiUser,
      ...(rawBaseUrl ? { viciBaseUrl: rawBaseUrl.replace(/\/+$/, '') } : {}),
    };

    let verification: { ok: boolean; versionText?: string; error?: string } | null = null;
    if (verify) {
      const probe = await new VicidialApiClient(nextVici, apiPass || undefined).checkVersion();
      verification = probe.ok
        ? { ok: true, versionText: probe.versionText.split('\n')[0].slice(0, 140) }
        : { ok: false, error: probe.versionText.slice(0, 200) || 'VICIdial did not respond to version check.' };
      if (!probe.ok) {
        res.status(502).json({ ok: false, error: verification.error, verification });
        return;
      }
    }

    if (apiPass) {
      updateSecrets({ VICI_API_PASS: apiPass });
    }
    const saved = saveConsoleState({ ...cur, vici: nextVici }, `Configured VICIdial API user "${apiUser}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      ok: true,
      vici: {
        viciBaseUrl: saved.state.vici.viciBaseUrl,
        nonAgentApiPath: saved.state.vici.nonAgentApiPath,
        agentApiPath: saved.state.vici.agentApiPath,
        apiUser: saved.state.vici.apiUser,
        source: saved.state.vici.source,
        hasViciApiPass: Boolean(getSecret('VICI_API_PASS')),
      },
      verification,
      endpoints: {
        userActivityStats: '/api/vici/users/activity',
        usersReport: '/api/reports/users',
      },
    });
  }));

  // ==================== AWS RDS SQL SERVER ARCHIVE & RETENTION API ====================

  app.get('/api/rds/status', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      ok: true,
      bridgeLogRetention: getBridgeLogRetention(),
      rds: getRdsStatus(),
    });
  });

  app.post('/api/rds/config', asyncRoute(async (req: Request, res: Response) => {
    const body = req.body || {};
    const envUpdates: Partial<Record<SecretKeyName, string>> = {};

    if (body.bridgeLogRetention !== undefined) {
      const n = Number(body.bridgeLogRetention);
      if (!Number.isInteger(n) || n < MIN_BRIDGE_LOG_RETENTION || n > MAX_BRIDGE_LOG_RETENTION) {
        res.status(400).json({
          ok: false,
          error: `bridgeLogRetention must be an integer between ${MIN_BRIDGE_LOG_RETENTION} and ${MAX_BRIDGE_LOG_RETENTION}.`,
        });
        return;
      }
      envUpdates.BRIDGE_LOG_RETENTION = String(n);
    }

    if (body.host !== undefined) {
      const host = String(body.host || '').trim();
      if (host && !/^[A-Za-z0-9._:-]{1,253}$/.test(host)) {
        res.status(400).json({ ok: false, error: 'Invalid RDS SQL Server hostname or IP.' });
        return;
      }
      envUpdates.RDS_MSSQL_HOST = host;
    }
    if (body.port !== undefined) {
      const port = Number(body.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        res.status(400).json({ ok: false, error: 'port must be an integer between 1 and 65535.' });
        return;
      }
      envUpdates.RDS_MSSQL_PORT = String(port);
    }
    if (body.database !== undefined) {
      const dbName = String(body.database || '').trim();
      if (dbName && !/^[A-Za-z0-9_.-]{1,128}$/.test(dbName)) {
        res.status(400).json({ ok: false, error: 'Invalid SQL Server database name.' });
        return;
      }
      envUpdates.RDS_MSSQL_DATABASE = dbName;
    }
    if (body.user !== undefined) {
      const user = String(body.user || '').trim();
      if (user && !/^[A-Za-z0-9_.@\\-]{1,128}$/.test(user)) {
        res.status(400).json({ ok: false, error: 'Invalid SQL Server username.' });
        return;
      }
      envUpdates.RDS_MSSQL_USER = user;
    }
    if (body.password !== undefined) {
      const pwd = String(body.password || '');
      if (/[\r\n\0]/.test(pwd)) {
        res.status(400).json({ ok: false, error: 'Password contains invalid control characters.' });
        return;
      }
      envUpdates.RDS_MSSQL_PASSWORD = pwd;
    }
    if (body.enabled !== undefined) {
      envUpdates.RDS_MSSQL_ENABLED = body.enabled ? '1' : '0';
    }
    if (body.encrypt !== undefined) {
      envUpdates.RDS_MSSQL_ENCRYPT = body.encrypt ? 'true' : 'false';
    }
    if (body.trustServerCertificate !== undefined) {
      envUpdates.RDS_MSSQL_TRUST_SERVER_CERT = body.trustServerCertificate ? 'true' : 'false';
    }
    if (body.tablePrefix !== undefined) {
      const pref = String(body.tablePrefix || '').trim();
      if (pref && !/^[A-Za-z_][A-Za-z0-9_]{0,20}$/.test(pref)) {
        res.status(400).json({ ok: false, error: 'tablePrefix must start with a letter or underscore and be <= 21 alphanumeric/underscore chars.' });
        return;
      }
      envUpdates.RDS_MSSQL_TABLE_PREFIX = pref || 'vac_';
    }

    if (Object.keys(envUpdates).length > 0) {
      try {
        updateSecrets(envUpdates);
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'Failed to update .env settings.' });
        return;
      }
      await resetRdsPool();
    }

    let verification: Awaited<ReturnType<typeof testRdsConnection>> | null = null;
    if (body.verify === true) {
      verification = await testRdsConnection();
      if (!verification.ok) {
        res.status(502).json({
          ok: false,
          error: verification.error || 'AWS RDS SQL Server connection verification failed.',
          bridgeLogRetention: getBridgeLogRetention(),
          rds: getRdsStatus(),
          verification,
        });
        return;
      }
    }

    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      ok: true,
      bridgeLogRetention: getBridgeLogRetention(),
      rds: getRdsStatus(),
      verification,
    });
  }));

  app.post('/api/rds/test', asyncRoute(async (_req: Request, res: Response) => {
    const result = await testRdsConnection();
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(result.ok ? 200 : 502).json({
      ok: result.ok,
      result,
      rds: getRdsStatus(),
    });
  }));

  app.post('/api/rds/backfill', asyncRoute(async (req: Request, res: Response) => {
    const retention = getBridgeLogRetention();
    const limit = Math.max(1, Math.min(retention, Number(req.body?.limit) || retention));
    const calls = listBridgeCallLogs(limit);
    const screening = listScreeningResultsForBackfill(limit);
    const result = await backfillToRds(calls, screening);
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(result.ok ? 200 : 502).json({
      ...result,
      rds: getRdsStatus(),
    });
  }));

  app.get('/api/rds/calls', asyncRoute(async (req: Request, res: Response) => {
    try {
      const data = await queryRdsCalls({
        limit: typeof req.query.limit === 'string' ? Number(req.query.limit) : 50,
        campaign: typeof req.query.campaign === 'string' ? req.query.campaign : undefined,
        disposition: typeof req.query.disposition === 'string' ? req.query.disposition : undefined,
        start: typeof req.query.start === 'string' ? req.query.start : undefined,
        end: typeof req.query.end === 'string' ? req.query.end : undefined,
      });
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({ ok: true, ...data });
    } catch (err: any) {
      res.status(502).json({ ok: false, error: err?.message || 'Failed to query AWS RDS SQL Server.' });
    }
  }));

  // One-button health scan: every check says what it found and what to do about it.
  app.get('/api/diagnostics', asyncRoute(async (_req: Request, res: Response) => {
    const st = getConsoleState();
    const report = await runDiagnostics({
      state: st,
      secrets: getSecretsStatus(),
      bridge: viciBridge ? viciBridge.getStatus() : null,
      botSleep: getBotSleep(),
      alerts: listAlerts().alerts,
      ownEngine: String(process.env.VOICE_ENGINE || '').toLowerCase() === 'own',
      ownLlmUrl: Boolean(String(process.env.OWN_LLM_BASE_URL || '').trim()),
      probes: {
        deepgram: () => probeDeepgramKey(getSecret('DEEPGRAM_API_KEY')),
        viciApi: async () => {
          const r = await new VicidialApiClient(st.vici).checkVersion();
          return { ok: r.ok, detail: r.ok ? String(r.versionText || 'The dialer answered.').split('\n')[0].slice(0, 120) : 'The dialer web server answered, but not with its version.' };
        },
        ami: async () => {
          const r = await new AsteriskAmiClient(st.vici).ping();
          return { ok: r.ok, detail: r.ok ? 'AMI answered the ping.' : String(r.message || 'AMI refused the login or the connection.').slice(0, 160) };
        },
        disk: async () => {
          const probeFile = path.join(DATA_DIR, `.diag-${process.pid}`);
          let writable = false;
          try {
            fs.writeFileSync(probeFile, 'x');
            fs.unlinkSync(probeFile);
            writable = true;
          } catch {}
          let freeBytes: number | null = null;
          try {
            const sf = fs.statfsSync(DATA_DIR);
            freeBytes = Number(sf.bavail) * Number(sf.bsize);
          } catch {}
          return { writable, freeBytes };
        },
      },
    });
    res.json({ ok: true, report });
  }));

  app.get('/api/vici/logs', (req: Request, res: Response) => {
    const retention = getBridgeLogRetention();
    const requested = typeof req.query.limit === 'string' ? Number(req.query.limit) : 25;
    const limit = Number.isFinite(requested) && requested > 0 ? Math.max(1, Math.min(retention, Math.floor(requested))) : 25;
    const campaignId = typeof req.query.campaignId === 'string' ? req.query.campaignId : undefined;
    const logs = listBridgeCallLogs(limit).filter((row) => !campaignId || row.campaignId === campaignId);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ ok: true, count: logs.length, retentionLimit: retention, logs });
  });

  app.delete('/api/vici/logs', (_req: Request, res: Response) => {
    clearBridgeCallLogs();
    res.json({ ok: true });
  });

  app.post('/api/vici/parse-cid', (req: Request, res: Response) => {
    const parsed = parseVicidialCallerCode(req.body?.callerIdName, req.body?.callerIdNum);
    res.json({ ok: true, parsed });
  });

  app.post('/api/vici/verify', asyncRoute(async (req: Request, res: Response) => {
    try {
      const st = getConsoleState();
      const viciCfg = req.body?.vici ? { ...st.vici, ...req.body.vici } : st.vici;
      const viciClient = new VicidialApiClient(viciCfg);
      const amiClient = new AsteriskAmiClient(viciCfg);

      const [viciVersion, amiPing] = await Promise.all([
        viciClient.checkVersion(),
        amiClient.ping(),
      ]);

      res.json({
        ok: true,
        vicidialHttp: viciVersion,
        asteriskAmi: amiPing,
        bridgeListeners: viciBridge ? viciBridge.getStatus() : null,
      });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'VICIdial verification failed' });
    }
  }));

  app.post('/api/vici/simulate-call', asyncRoute(async (req: Request, res: Response) => {
    if (!viciBridge) {
      res.status(503).json({ ok: false, error: 'VICIdial Bridge service is not attached' });
      return;
    }
    try {
      const transport = req.body?.transport === 'audiosocket' ? 'audiosocket' : 'sip_rtp';
      const validScenarios = [
        'qualified_xfer',
        'dnc_request',
        'not_interested',
        'medicare_qualified_xfer',
        'medicare_qualified_no_age_xfer',
        'medicare_fabricated_age_xfer',
        'medicare_underage_dq',
        'medicare_spanish_lang',
      ];
      const scenario = validScenarios.includes(req.body?.scenario)
        ? req.body.scenario
        : 'qualified_xfer';
      const upstream = req.body?.upstream === 'mock_ai' ? 'mock_ai' : 'deepgram';

      const result = await runSimulatedViciBridgeCall(viciBridge, {
        transport,
        scenario,
        upstream,
        callerCode: req.body?.callerCode,
        phone: req.body?.phone,
        campaignId: String(req.body?.campaignId || ''),
        exten: req.body?.exten,
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({
        ok: false,
        error: err?.message || 'Simulated VICIdial bridge call failed',
      });
    }
  }));

  app.get('/api/vici/deploy-script', (_req: Request, res: Response) => {
    const blockers = getDeploymentReadinessBlockers(getConsoleState());
    if (blockers.length) {
      res.status(409).json({ ok: false, error: 'Deployment is blocked until all agents and campaigns are ready.', blockers });
      return;
    }
    const scriptPath = path.resolve(__dirname, '..', 'deploy', 'vicibox-install.sh');
    if (fs.existsSync(scriptPath)) {
      res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="vicibox-install.sh"');
      res.send(fs.readFileSync(scriptPath, 'utf8'));
    } else {
      res.status(404).send('# Deploy script not found');
    }
  });

  // ==================== STEP 4: RECORDINGS, ANALYTICS, CSV, WEBHOOKS & BUNDLE ====================

  app.get('/api/vici/recordings/:file', (req: Request, res: Response) => {
    const wavPath = resolveRecordingPath(String(req.params.file || ''));
    if (!wavPath) {
      res.status(404).json({ ok: false, error: 'Recording WAV file not found' });
      return;
    }
    res.setHeader('Content-Type', 'audio/wav');
    res.sendFile(wavPath);
  });

  app.get('/api/vici/analytics', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      analytics: getBridgeAnalyticsSummary(),
      bridge: viciBridge ? viciBridge.getStatus() : null,
    });
  });

  app.get('/api/vici/logs.csv', (_req: Request, res: Response) => {
    const csv = exportBridgeLogsCsv(getBridgeLogRetention());
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="vici-bridge-cdrs-${stamp}.csv"`);
    res.send(csv);
  });

  app.post('/api/vici/calls/:callId/hangup', (req: Request, res: Response) => {
    if (!viciBridge) {
      res.status(503).json({ ok: false, error: 'Bridge service not attached' });
      return;
    }
    const callId = String(req.params.callId || '');
    const ok = viciBridge.forceHangupCall(callId);
    if (!ok) {
      res.status(404).json({ ok: false, error: 'Active call not found or already ended' });
      return;
    }
    res.json({ ok: true, callId, action: 'force_hangup' });
  });

  app.post('/api/vici/calls/:callId/transfer', asyncRoute(async (req: Request, res: Response) => {
    if (!viciBridge) {
      res.status(503).json({ ok: false, error: 'Bridge service not attached' });
      return;
    }
    const callId = String(req.params.callId || '');
    const ok = await viciBridge.forceTransferCall(
      callId,
      req.body?.reason || 'Supervisor live transfer'
    );
    if (!ok) {
      res.status(404).json({ ok: false, error: 'Active call not found or already ended' });
      return;
    }
    res.json({ ok: true, callId, action: 'force_transfer' });
  }));

  app.post('/api/functions/test-webhook', asyncRoute(async (req: Request, res: Response) => {
    try {
      const state = getConsoleState();
      const fnDef =
        req.body?.fn ||
        state.functions.find((f) => f.id === req.body?.fnId || f.name === req.body?.name);
      if (!fnDef) {
        res.status(404).json({ ok: false, error: 'Function definition not found' });
        return;
      }
      const args = req.body?.args && typeof req.body.args === 'object' ? req.body.args : {};
      const out = await executeCustomFunctionWebhook(fnDef, args, {
        callId: 'webhook_test_ui',
        callerCode: 'V1027153012000104892',
        leadId: '104892',
        phone: '3055550192',
        viciCampaign: state.campaigns[0]?.viciCampaign || 'FETEST',
        lead: {
          lead_id: '104892',
          first_name: 'Robert',
          last_name: 'Carter',
          phone_number: '3055550192',
          state: 'FL',
          age: '64',
        },
      });
      res.json(out);
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'Webhook test failed' });
    }
  }));

  app.get('/api/vici/release-bundle', (_req: Request, res: Response) => {
    const blockers = getDeploymentReadinessBlockers(getConsoleState());
    if (blockers.length) {
      res.status(409).json({ ok: false, error: 'Release bundle is blocked until all agents and campaigns are ready.', blockers });
      return;
    }
    const bundlePath = path.join(DATA_DIR, 'voice-agent-vicibox-release.tar.gz');
    try {
      // Rebuild from a filtered allowlist; a cached archive could otherwise be
      // stale or contain private files from an earlier installation.
      createReleaseBundle(path.resolve(__dirname, '..'), bundlePath);
      res.setHeader('Content-Type', 'application/gzip');
      res.setHeader('Content-Disposition', 'attachment; filename="voice-agent-vicibox-release.tar.gz"');
      res.sendFile(bundlePath);
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed to package release bundle' });
    }
  });

  // ==================== SECRETS & DEEPGRAM ENDPOINTS ====================

  app.get('/api/secrets', (_req: Request, res: Response) => {
    res.json({ ok: true, secrets: getSecretsStatus() });
  });

  app.post('/api/secrets', asyncRoute(async (req: Request, res: Response) => {
    try {
      const incoming = req.body || {};
      const updates: Partial<Record<SecretKeyName, string>> = {};
      for (const key of MANAGED_SECRET_KEYS) {
        if (typeof incoming[key] === 'string') {
          updates[key] = incoming[key];
        }
      }

      let deepgramDiagnostic = null;
      const hasCustomMockUpstream = Boolean((process.env.DEEPGRAM_AGENT_URL || '').trim());
      if (updates.DEEPGRAM_API_KEY && updates.DEEPGRAM_API_KEY.trim() && !hasCustomMockUpstream) {
        deepgramDiagnostic = await verifyDeepgramConnection(updates.DEEPGRAM_API_KEY);
        if (!deepgramDiagnostic.restAuth.ok) {
          res.status(400).json({
            ok: false,
            error: `Deepgram API key rejected — ${deepgramDiagnostic.restAuth.error}`,
            deepgramDiagnostic,
            secrets: getSecretsStatus(),
          });
          return;
        }
      }

      updateSecrets(updates);
      if (updates.DEEPGRAM_API_KEY && updates.DEEPGRAM_API_KEY.trim() && !hasCustomMockUpstream) {
        await fetchDeepgramVoiceCatalog(true).catch(() => {});
      }

      res.json({
        ok: true,
        deepgramVerified: Boolean(deepgramDiagnostic?.ok),
        deepgramDiagnostic,
        secrets: getSecretsStatus(),
      });
    } catch (err: any) {
      res.status(400).json({
        ok: false,
        error: err?.message || 'Failed to update server .env secrets',
        secrets: getSecretsStatus(),
      });
    }
  }));

  app.post('/api/deepgram/verify', asyncRoute(async (req: Request, res: Response) => {
    try {
      const explicitKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : undefined;
      const diagnostic = await verifyDeepgramConnection(explicitKey);
      res.status(diagnostic.ok ? 200 : 400).json({
        ok: diagnostic.ok,
        diagnostic,
        secrets: getSecretsStatus(),
      });
    } catch (err: any) {
      res.status(400).json({
        ok: false,
        error: err?.message || 'Deepgram diagnostic check failed',
      });
    }
  }));

  // Suggests a female English voice that no other bot is using, for duplicated bots.
  app.get('/api/voices/suggest', asyncRoute(async (req: Request, res: Response) => {
    const taken = String(req.query.taken || '').split(',').map((v) => v.trim()).filter(Boolean);
    const catalog = await fetchDeepgramVoiceCatalog(false);
    const pick = pickDistinctFemaleVoice(catalog.voices, taken);
    if (!pick.voice) {
      res.status(404).json({ ok: false, error: 'No female English voice is available in the catalog' });
      return;
    }
    res.json({ ok: true, voice: pick.voice.id, displayName: pick.voice.displayName, reused: pick.reused });
  }));

  app.get('/api/deepgram/voices', asyncRoute(async (req: Request, res: Response) => {
    try {
      const force = req.query.refresh === '1' || req.query.refresh === 'true';
      const catalog = await fetchDeepgramVoiceCatalog(force);

      const q = String(req.query.q || '').trim().toLowerCase();
      const family = String(req.query.family || '').trim().toLowerCase();
      const lang = String(req.query.language || '').trim().toLowerCase();
      const accent = String(req.query.accent || '').trim().toLowerCase();
      const gender = String(req.query.gender || '').trim().toLowerCase();
      const useCase = String(req.query.useCase || '').trim().toLowerCase();

      const filtered = catalog.voices.filter((v) => {
        if (family && v.family !== family) return false;
        if (
          lang &&
          v.primaryLanguage !== lang &&
          !v.languages.some((l) => l.toLowerCase().startsWith(lang))
        ) {
          return false;
        }
        if (accent && v.accent.toLowerCase() !== accent) return false;
        if (gender && v.gender !== gender) return false;
        if (useCase && !v.useCases.some((u) => u.toLowerCase().includes(useCase))) return false;
        if (q) {
          const hay = `${v.id} ${v.displayName} ${v.accent} ${v.age} ${v.tags.join(' ')} ${v.useCases.join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      const accents = Array.from(new Set(catalog.voices.map((v) => v.accent))).sort();
      const languages = Array.from(new Set(catalog.voices.map((v) => v.primaryLanguage))).sort();
      const useCases = Array.from(new Set(catalog.voices.flatMap((v) => v.useCases))).sort();

      res.json({
        ok: true,
        source: catalog.source,
        authenticated: catalog.authenticated,
        totalCatalogCount: catalog.voices.length,
        count: filtered.length,
        facets: {
          families: ['flux-v2', 'aura-2', 'aura-1'],
          languages,
          accents,
          genders: ['feminine', 'masculine'],
          useCases,
        },
        sttModels: catalog.sttModels,
        voices: filtered,
      });
    } catch (err: any) {
      res.status(400).json({
        ok: false,
        error: err?.message || 'Failed to load Deepgram voice catalog',
      });
    }
  }));

  app.get('/api/deepgram/llm-models', asyncRoute(async (_req: Request, res: Response) => {
    const models = await fetchDeepgramLlmModels();
    res.json({ ok: true, count: models.length, models });
  }));

  app.get('/api/deepgram/sample', asyncRoute(async (req: Request, res: Response) => {
    try {
      const sampleUrl = String(req.query.url || '');
      const { buffer, contentType } = await fetchAllowedSampleAudio(sampleUrl);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(buffer);
    } catch (err: any) {
      res.status(err?.statusCode || 400).json({ ok: false, code: err?.code, error: err?.message || 'Unable to stream sample audio' });
    }
  }));

  // ==================== VOICE LAB: CONSENTED VOICE CLONING ====================
  // ElevenLabs (cloud; usable on live calls) and the self-hosted speech service
  // (Chatterbox on a GPU; Voice Lab previews). Creating, deleting and switching
  // the call voice are owner/admin actions; listing and previewing are not.
  const isOwnerOrAdmin = (req: Request): boolean => {
    if (!isAuthEnabled() && isRequestAuthorized(req)) return true;
    const account = getAuthenticatedUser(req);
    return !account || account.role === 'owner' || account.role === 'admin';
  };
  const cloneFail = (res: Response, err: any) => {
    const status = err instanceof CloneError ? err.statusCode : 500;
    res.status(status).json({ ok: false, code: err?.code || 'VOICE_CLONE_FAILED', error: err?.message || String(err) });
  };
  const sampleBody = express.raw({ type: () => true, limit: MAX_SAMPLE_BYTES });

  app.get('/api/voice-clone', asyncRoute(async (_req: Request, res: Response) => {
    const settle = async (fn: () => Promise<any>) => {
      try { return { ok: true, voices: await fn() }; } catch (err: any) { return { ok: false, code: err?.code || 'ERROR', error: err?.message || String(err) }; }
    };
    const [elevenlabs, elevenlabsLibrary, selfhosted] = await Promise.all([settle(() => elevenListClones()), settle(() => elevenListLibrary()), settle(() => selfHostedListClones())]);
    const state = getConsoleState();
    const tts = state.providers.find((p) => p.kind === 'tts' && p.id === state.services?.tts?.providerId);
    const liveVoiceId = tts?.type === 'eleven_labs' ? (String(tts.endpoint || '').match(/text-to-speech\/([A-Za-z0-9]+)\//)?.[1] || null) : null;
    const liveModel = liveVoiceId ? String(state.services?.tts?.model || ELEVEN_LIVE_MODELS[0]) : null;
    const presets = Object.entries(EXPRESSIVE_PRESETS).map(([id, p]) => ({ id, label: p.label }));
    res.json({ ok: true, elevenlabs, elevenlabsLibrary, selfhosted, liveVoiceId, liveModel, presets, consents: listVoiceCloneConsents(100) });
  }));

  app.post('/api/voice-clone', sampleBody, asyncRoute(async (req: Request, res: Response) => {
    if (!isOwnerOrAdmin(req)) { res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'Only an owner or admin can create cloned voices.' }); return; }
    try {
      const q = req.query as Record<string, string>;
      const provider = q.provider === 'selfhosted' ? 'selfhosted' : q.provider === 'elevenlabs' ? 'elevenlabs' : '';
      if (!provider) throw new CloneError('Choose ElevenLabs or Self-hosted.');
      const clone = validateCloneRequest({
        name: q.name, speakerName: q.speaker, consentStatement: q.statement, consentConfirmed: q.confirm === '1',
        description: q.description, removeBackgroundNoise: q.noise === '1', filename: q.filename,
        mimeType: String(req.headers['content-type'] || q.mime || ''), sample: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
      });
      const voice = provider === 'elevenlabs' ? await elevenCreateClone(clone) : await selfHostedCreateClone(clone);
      const account = getAuthenticatedUser(req);
      recordVoiceCloneConsent({
        provider, voice_id: voice.id, voice_name: clone.name, speaker_name: clone.speakerName, consent_statement: clone.consentStatement,
        recorded_by: account?.email || account?.fullName || 'admin', sample_sha256: sampleSha256(clone.sample), sample_bytes: clone.sample.length,
      });
      res.json({ ok: true, voice });
    } catch (err) { cloneFail(res, err); }
  }));

  app.post('/api/voice-clone/preview', asyncRoute(async (req: Request, res: Response) => {
    if (!isOwnerOrAdmin(req)) { res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'Only an owner or admin can preview cloned voices.' }); return; }
    try {
      const provider = String(req.body?.provider || '');
      const rawText = req.body?.text !== undefined ? String(req.body.text) : 'Hello! This is a preview of my cloned voice.';
      const text = rawText.trim().slice(0, 600);
      if (!text) throw new CloneError('Enter preview text to synthesize.');
      if (provider === 'elevenlabs') {
        const audio = await elevenPreview(String(req.body?.id || ''), text);
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Cache-Control', 'no-store');
        res.send(audio);
      } else if (provider === 'selfhosted') {
        const id = String(req.body?.id || '');
        if (!/^[0-9a-f]{32}$/.test(id)) throw new CloneError('Unknown self-hosted voice id.');
        const out = await synthesizeWithSpeechService({ text, voice: `clone:${id}`, format: 'mp3' });
        res.setHeader('Content-Type', out.contentType);
        res.setHeader('Cache-Control', 'no-store');
        res.send(out.buffer);
      } else throw new CloneError('Choose ElevenLabs or Self-hosted.');
    } catch (err) { cloneFail(res, err); }
  }));

  app.delete('/api/voice-clone/:provider/:id', asyncRoute(async (req: Request, res: Response) => {
    if (!isOwnerOrAdmin(req)) { res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'Only an owner or admin can delete cloned voices.' }); return; }
    try {
      const id = String(req.params.id || '');
      if (req.params.provider === 'elevenlabs') {
        // Never delete the voice live calls are using: calls would point at a voice that no longer exists.
        const st = getConsoleState();
        const tts = st.providers.find((p) => p.kind === 'tts' && p.id === st.services?.tts?.providerId);
        if (tts?.type === 'eleven_labs' && String(tts.endpoint || '').includes(`/text-to-speech/${id}/`)) {
          throw new CloneError('This voice is live on calls. Pick another call voice in Voice Lab first, then delete it.', 409, 'VOICE_IN_USE');
        }
        await elevenDelete(id);
      }
      else if (req.params.provider === 'selfhosted') await selfHostedDelete(id);
      else throw new CloneError('Unknown provider.');
      res.json({ ok: true });
    } catch (err) { cloneFail(res, err); }
  }));

  // Make an ElevenLabs cloned voice the voice of live calls (Deepgram speaks through ElevenLabs).
  app.post('/api/voice-clone/use', asyncRoute(async (req: Request, res: Response) => {
    if (!isOwnerOrAdmin(req)) { res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'Only an owner or admin can change the call voice.' }); return; }
    try {
      const id = String(req.body?.id || '');
      const name = String(req.body?.name || 'ElevenLabs voice').slice(0, 80);
      if (!/^[A-Za-z0-9]{8,64}$/.test(id)) throw new CloneError('Unknown ElevenLabs voice id.');
      const model = (ELEVEN_LIVE_MODELS as readonly string[]).includes(String(req.body?.model)) ? String(req.body.model) : ELEVEN_LIVE_MODELS[0];
      // Expressiveness is written onto the voice first, so the very next call already sounds right.
      const preset = req.body?.preset ? await elevenSetExpressiveness(id, String(req.body.preset)) : null;
      const state = getConsoleState();
      const provider = elevenLabsLiveProvider(id, name);
      const providers = state.providers.filter((p) => p.id !== provider.id);
      providers.push(provider as any);
      const next = { ...state, providers, services: { ...state.services, tts: { providerId: provider.id, model } } };
      const saved = saveConsoleState(next, `Live call voice set to ElevenLabs voice “${name}” (${model}${preset ? `, ${preset}` : ''})`);
      res.json({ ok: true, revisionId: saved.revisionId, provider: provider.id, model, preset });
    } catch (err) { cloneFail(res, err); }
  }));

  // Change how expressive an ElevenLabs voice sounds (applies to live calls and previews).
  app.post('/api/voice-clone/expressive', asyncRoute(async (req: Request, res: Response) => {
    if (!isOwnerOrAdmin(req)) { res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'Only an owner or admin can change the call voice.' }); return; }
    try {
      const preset = await elevenSetExpressiveness(String(req.body?.id || ''), String(req.body?.preset || ''));
      res.json({ ok: true, preset });
    } catch (err) { cloneFail(res, err); }
  }));

  app.post('/api/tts/preview', asyncRoute(async (req: Request, res: Response) => {
    try {
      const result = await synthesizeTtsPreview(req.body || {});
      res.setHeader('Content-Type', result.contentType);
      res.setHeader('X-TTS-Model', result.usedModel);
      res.setHeader('Cache-Control', 'no-store');
      res.send(result.buffer);
    } catch (err: any) {
      const status = typeof err?.statusCode === 'number' ? err.statusCode : 400;
      res.status(status).json({
        ok: false,
        code: err?.code || 'TTS_PREVIEW_FAILED',
        error: err?.message || 'Failed to synthesize TTS preview',
      });
    }
  }));

  // ==================== CALL SCREENING (ANSWERING MACHINE DETECTION) ====================
  // Two controls only: turn screening on/off, and run Testing & Verification.

  const screeningStatusPayload = () => {
    const cfg = loadScreeningConfig();
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const settings = screeningSettingsRow();
    const last = lastTestRun();
    return {
      ok: true,
      enabled: settings.enabled,
      updatedAt: settings.updatedAt,
      updatedBy: settings.updatedBy,
      last24h: screeningCounts(since),
      recent: recentScreeningResults(20),
      dispositions: cfg.dispositions,
      maxScreeningSec: cfg.thresholds.maxScreeningMs / 1000,
      lastTest: last ? { ranAt: last.ranAt, ranBy: last.ranBy, passed: last.passed, failed: last.failed, warnings: last.warnings, items: last.report?.items || [] } : null,
    };
  };

  app.get('/api/screening/status', asyncRoute(async (_req: Request, res: Response) => {
    res.json(screeningStatusPayload());
  }));

  app.post('/api/screening/toggle', asyncRoute(async (req: Request, res: Response) => {
    if (typeof req.body?.enabled !== 'boolean') {
      res.status(400).json({ ok: false, code: 'INVALID_BODY', error: 'Send {"enabled": true} or {"enabled": false}.' });
      return;
    }
    const who = getAuthenticatedUser(req)?.email || 'admin';
    setScreeningEnabled(req.body.enabled, who);
    res.json({ ...screeningStatusPayload(), enabled: isScreeningEnabled() });
  }));

  let screeningVerifyRunning = false;
  app.post('/api/screening/verify', asyncRoute(async (req: Request, res: Response) => {
    if (screeningVerifyRunning) {
      res.status(409).json({ ok: false, code: 'VERIFY_RUNNING', error: 'A verification run is already in progress.' });
      return;
    }
    screeningVerifyRunning = true;
    try {
      const who = getAuthenticatedUser(req)?.email || 'admin';
      const report = await runScreeningVerification({ live: req.body?.live !== false, by: who });
      res.json({ ok: report.failed === 0, ...report });
    } finally {
      screeningVerifyRunning = false;
    }
  }));

  // ==================== LOCAL SPEECH SERVICE (1-CLICK STT + TTS) ====================

  app.get('/api/speech-service/status', asyncRoute(async (req: Request, res: Response) => {
    try {
      const explicitUrl = typeof req.query.url === 'string' ? normalizeSpeechServiceUrl(req.query.url, speechSelfHosts(req)) || undefined : undefined;
      const diagnostic = await verifySpeechServiceConnection(explicitUrl);
      const state = getConsoleState();
      const activeStt = state.providers.find((p) => p.kind === 'stt' && p.id === state.services?.stt?.providerId);
      const activeTts = state.providers.find((p) => p.kind === 'tts' && p.id === state.services?.tts?.providerId);
      res.json({
        ok: diagnostic.ok,
        activeInConsole: activeStt?.type === 'speech_service' && activeTts?.type === 'speech_service',
        configuredUrl: getSpeechServiceBaseUrl(explicitUrl),
        diagnostic,
        secrets: getSecretsStatus(),
      });
    } catch (err: any) {
      res.status(400).json({
        ok: false,
        error: err?.message || 'Failed to query Speech Service status',
      });
    }
  }));

  app.post('/api/speech-service/test', asyncRoute(async (req: Request, res: Response) => {
    try {
      const result = await runSpeechServiceRoundTripSmoke({
        url: typeof req.body?.url === 'string' ? normalizeSpeechServiceUrl(req.body.url, speechSelfHosts(req)) || undefined : undefined,
        apiKey: typeof req.body?.apiKey === 'string' ? req.body.apiKey : undefined,
        voice: typeof req.body?.voice === 'string' ? req.body.voice : undefined,
        text: typeof req.body?.text === 'string' ? req.body.text : undefined,
      });
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err: any) {
      res.status(400).json({
        ok: false,
        error: err?.message || 'Speech Service round-trip test failed',
      });
    }
  }));

  /** This server's own public names: the address the browser used, the bridge host and deploy settings. */
  const speechSelfHosts = (req: Request) => [
    String(req.hostname || ''), getConsoleState().vici?.bridgeHost || '', process.env.PUBLIC_HOST || '', process.env.PUBLIC_IP || '',
  ];

  app.post('/api/speech-service/activate', asyncRoute(async (req: Request, res: Response) => {
    try {
      const secretUpdates: Partial<Record<SecretKeyName, string>> = {};
      let candidateUrl: string | undefined;
      let candidateKey: string | undefined;
      if (typeof req.body?.url === 'string' && req.body.url.trim()) {
        // Normalize the address the console can actually use (see normalizeSpeechServiceUrl).
        candidateUrl = normalizeSpeechServiceUrl(req.body.url, speechSelfHosts(req));
        secretUpdates.SPEECH_SERVICE_URL = candidateUrl;
      }
      if (typeof req.body?.apiKey === 'string') {
        candidateKey = req.body.apiKey;
        secretUpdates.SPEECH_SERVICE_API_KEY = candidateKey;
      }

      // Verify connectivity and authentication BEFORE persisting .env secrets so
      // a bad URL, unreachable host, or wrong API key never overwrites working config.
      const diagnostic = await verifySpeechServiceConnection(candidateUrl, candidateKey);
      if (!diagnostic.ok) {
        res.status(400).json({
          ok: false,
          error: diagnostic.error || `Speech Service not ready at ${diagnostic.baseUrl}`,
          diagnostic,
          secrets: getSecretsStatus(),
        });
        return;
      }

      if (Object.keys(secretUpdates).length > 0) {
        updateSecrets(secretUpdates);
      }

      const state = getConsoleState();
      const localStt = state.providers.find((p) => p.kind === 'stt' && p.type === 'speech_service');
      const localTts = state.providers.find((p) => p.kind === 'tts' && p.type === 'speech_service');
      if (!localStt || !localTts) {
        res.status(500).json({ ok: false, error: 'Local Speech Service plug-in entries missing from state' });
        return;
      }

      const cloneVoiceIds = diagnostic.clonedVoices.map((v) => `clone:${v.id}`);
      const mergedVoices = Array.from(new Set([...diagnostic.stockVoices, ...cloneVoiceIds]));
      if (mergedVoices.length > 0) {
        localTts.models = mergedVoices.join(',');
      }

      const chosenVoice =
        typeof req.body?.voice === 'string' && req.body.voice.trim() ? req.body.voice.trim() : 'af_heart';

      // Calls run on Deepgram's Voice Agent: it can speak through this server's
      // voice, but it only listens with Deepgram models and thinks with the
      // selected Deepgram-managed LLM. So activation switches the voice only;
      // listening stays on Deepgram (moved back there if it was set to local).
      state.services.tts = { providerId: localTts.id, model: chosenVoice };
      const currentStt = state.providers.find((p) => p.kind === 'stt' && p.id === state.services.stt?.providerId);
      if (!currentStt || currentStt.type !== 'deepgram') {
        const deepgramStt = state.providers.find((p) => p.kind === 'stt' && p.type === 'deepgram');
        if (deepgramStt) {
          const allowed = String(deepgramStt.models || '').split(',').map((m) => m.trim()).filter(Boolean);
          state.services.stt = { providerId: deepgramStt.id, model: allowed.includes('nova-3') ? 'nova-3' : allowed[0] || 'nova-3' };
        }
      }
      if (!state.services.llm?.providerId || !state.services.llm?.model) {
        const defaultLlm = state.providers.find((p) => p.kind === 'llm' && p.type === 'open_ai') || state.providers.find((p) => p.kind === 'llm');
        if (defaultLlm) {
          state.services.llm = { providerId: defaultLlm.id, model: 'gpt-4o-mini' };
        }
      }

      const saved = saveConsoleState(state, `Local voice activated (${chosenVoice}); listening and LLM stay on Deepgram`);
      res.json({
        ok: true,
        diagnostic,
        revisionId: saved.revisionId,
        changes: saved.changes,
        ...buildPayload(saved.state),
      });
    } catch (err: any) {
      res.status(400).json({
        ok: false,
        error: err?.message || 'Failed to activate Local Speech Service',
      });
    }
  }));

  const publicDir = path.resolve(__dirname, '..', 'public');

  // Dedicated authentication pages (same shell, tabbed Sign In / Create Account)
  const safeNextPath = (raw: unknown): string => {
    const value = typeof raw === 'string' ? raw : '';
    if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\') || /[\x00-\x1f\x7f]/.test(value)) return '/';
    try {
      const parsed = new URL(value, 'http://local.invalid');
      if (parsed.origin !== 'http://local.invalid') return '/';
      // Never bounce a signed-in account back to the authentication shells;
      // /login?next=/login would otherwise redirect forever.
      if (['/login', '/login.html', '/signup'].includes(parsed.pathname)) return '/';
      return `${parsed.pathname}${parsed.search}`;
    } catch { return '/'; }
  };

  const serveAuthShell = (req: Request, res: Response) => {
    // Never cache an auth-shell redirect or page; a stale copy would keep
    // signed-in operators on the login screen.
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    // A signed-in operator can explicitly open /signup to provision an account.
    if (hasActiveAuthSession(req) && req.path !== '/signup') {
      res.redirect(safeNextPath(req.query.next));
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(publicDir, 'login.html'));
  };

  app.get('/login', serveAuthShell);
  app.get('/login.html', serveAuthShell);
  app.get('/signup', serveAuthShell);

  // Gate the web console entry point so Sign Up / Sign In is always the very first page
  const serveConsoleEntry = (req: Request, res: Response) => {
    // A cached "not signed in" redirect is a login bounce; forbid caching.
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    if (!hasActiveAuthSession(req)) {
      const entryPath = isAuthEnabled() ? '/login' : '/signup';
      const qsIdx = req.originalUrl.indexOf('?');
      const nextSuffix =
        (req.path === '/' || req.path === '/index.html') && qsIdx === -1
          ? ''
          : `?next=${encodeURIComponent(req.originalUrl)}`;
      res.redirect(`${entryPath}${nextSuffix}`);
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(publicDir, 'index.html'));
  };

  app.get('/', serveConsoleEntry);
  app.get('/index.html', serveConsoleEntry);

  app.use(express.static(publicDir, { index: false }));

  // An unknown API address is an error, not the console page: answer JSON 404.
  app.all(/^\/api(?:\/|$)/, (_req: Request, res: Response) => {
    res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'No such API endpoint.' });
  });
  app.get('*', serveConsoleEntry);

  app.use((err: any, _req: Request, res: Response, next: express.NextFunction) => {
    if (res.headersSent) { next(err); return; }
    const explicit = Number(err?.statusCode || err?.status);
    const status = err?.type === 'entity.too.large' ? 413 : err?.type === 'entity.parse.failed' ? 400 : explicit >= 400 && explicit < 500 ? explicit : 500;
    if (status >= 500) console.error('[http] Unhandled request failure:', err instanceof Error ? err.name : 'Error');
    res.status(status).json({ ok: false, code: status === 413 ? 'BODY_TOO_LARGE' : status === 400 ? 'INVALID_BODY' : 'INTERNAL_ERROR', error: status === 413 ? 'Request body is too large.' : status === 400 ? 'Request body is invalid.' : 'The server could not complete this request.' });
  });

  return app;
}

export function createServerWithSimulator(bridgeOpts?: ViciBridgeOptions & { enableBridge?: boolean }) {
  const enableBridge = bridgeOpts?.enableBridge ?? false;
  const viciBridge = enableBridge ? new VicidialBridgeService(bridgeOpts) : undefined;
  const app = createApp(viciBridge);
  const server = http.createServer(app);
  server.requestTimeout = 60_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.maxRequestsPerSocket = 1000;

  const simWss = attachLiveSimulator(undefined, true);
  const monitorWss = viciBridge ? viciBridge.createMonitorWebSocketServer() : null;
  const listenWss = viciBridge ? viciBridge.createListenWebSocketServer() : null;

  // The own voice engine (VOICE_ENGINE=own): the bridge connects here instead of to Deepgram. It is not a
  // browser, so it is checked by a random per-process token on loopback instead of origin and sign-in.
  const ownAgent = String(process.env.VOICE_ENGINE || '').toLowerCase() === 'own' ? createOwnAgentServer() : null;
  if (ownAgent) (server as any).ownAgentUrl = ownAgent.url;
  server.on('close', () => ownAgent?.close());
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    try {
    if (ownAgent && ownAgent.handleUpgrade(req, socket, head)) return;
    if (!isSameOriginRequest(req, app.get('trust proxy fn'))) {
      socket.write('HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nContent-Length: 9\r\n\r\nForbidden');
      socket.destroy();
      return;
    }
    if (!isRequestAuthorized(req)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nContent-Type: text/plain\r\nContent-Length: 12\r\n\r\nUnauthorized');
      socket.destroy();
      return;
    }
    const pathname = (req.url || '').split('?')[0];
    if (pathname === '/ws/simulator') {
      simWss.handleUpgrade(req, socket, head, (ws) => {
        simWss.emit('connection', ws, req);
      });
    } else if (pathname === '/ws/vici-listen' && listenWss && viciBridge) {
      // Listen-only live audio: owners and admins (a legacy admin-password session has no account and counts as admin).
      const account = getAuthenticatedUser(req);
      if (account && account.role !== 'owner' && account.role !== 'admin') {
        socket.write('HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nContent-Length: 9\r\n\r\nForbidden');
        socket.destroy();
        return;
      }
      const callId = new URL(req.url || '/', 'http://local').searchParams.get('callId') || '';
      if (!/^vici_[a-z0-9]{4,16}_[0-9a-f-]{1,8}$/i.test(callId)) {
        socket.write('HTTP/1.1 400 Bad Request\r\nContent-Type: text/plain\r\nContent-Length: 11\r\n\r\nBad Request');
        socket.destroy();
        return;
      }
      listenWss.handleUpgrade(req, socket, head, (ws) => {
        const err = viciBridge.attachListener(callId, ws, account?.email || 'Administrator');
        if (err) {
          ws.send(JSON.stringify({ type: 'error', error: err }));
          ws.close(4004, 'not available');
        }
      });
    } else if (pathname === '/ws/vici-monitor' && monitorWss) {
      monitorWss.handleUpgrade(req, socket, head, (ws) => {
        monitorWss.emit('connection', ws, req);
      });
    } else {
      socket.destroy();
    }
    } catch {
      socket.destroy();
    }
  });

  return { app, server, viciBridge, liveSimulator: simWss };
}

if (require.main === module) {
  const requestedPort = Number(process.env.PORT ?? 533);
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    console.error(`[VoiceAgentConsole] Invalid PORT "${process.env.PORT}": expected an integer from 0 to 65535.`);
    process.exit(1);
  }
  const initialPort =
    process.env.E2B_SANDBOX === 'true' && requestedPort > 0 && requestedPort < 1024
      ? requestedPort + 5000
      : requestedPort;
  const host = process.env.HOST || '127.0.0.1';
  const debugMode = process.env.VAC_DEBUG === '1';
  if (!isLoopbackIp(host) && !isAuthEnabled()) {
    console.error('[VoiceAgentConsole] Refusing to bind to a non-loopback interface without an admin password or a registered user.');
    process.exit(1);
  }
  const { server, viciBridge, liveSimulator } = createServerWithSimulator({ enableBridge: true });

  (async () => {
    if (initialPort !== requestedPort) {
      console.warn(
        `[VoiceAgentConsole] Cloud preview proxy blocks privileged ports <1024 (port ${requestedPort}); mapping this preview listener to port ${initialPort}.`
      );
    }

    let bindHost = host;
    await new Promise<void>((resolveListen) => {
      const listenWithFallback = (candidatePort: number, retriesLeft: number) => {
        let onListening: () => void;
        const onError = (err: NodeJS.ErrnoException) => {
          server.removeListener('listening', onListening);
          if (err.code === 'EACCES' && candidatePort < 1024 && retriesLeft > 0) {
            const nextPort = candidatePort + 5000;
            console.warn(
              `[VoiceAgentConsole] Privileged port ${candidatePort} requires CAP_NET_BIND_SERVICE (EACCES) — switching automatically to port ${nextPort}...`
            );
            server.removeListener('error', onError);
            listenWithFallback(nextPort, retriesLeft - 1);
            return;
          }
          console.error('[VoiceAgentConsole] HTTP listen error:', err);
          process.exit(1);
        };
        onListening = () => {
          server.removeListener('error', onError);
          process.env.PORT = String(candidatePort);
          if ((server as any).ownAgentUrl) {
            process.env.DEEPGRAM_AGENT_URL = (server as any).ownAgentUrl(candidatePort);
            console.log('[VoiceAgentConsole] Own voice engine on: calls use your speech service and language model, not Deepgram.');
          }
          console.log(
            `[VoiceAgentConsole] Server listening on ${bindHost}:${candidatePort}${debugMode ? ' [DEBUG MODE]' : ''}`
          );
          if (debugMode) {
            const currentState = getConsoleState();
            const checks = validateState(currentState);
            const okCount = checks.filter((c) => c.level === 'ok').length;
            const wnCount = checks.filter((c) => c.level === 'wn').length;
            const erCount = checks.filter((c) => c.level === 'er').length;
            console.log(
              `[VAC:DEBUG] Active state loaded: ${currentState.agents.length} agents (${currentState.agents.map((a) => `"${a.name}"`).join(', ')}), ${currentState.campaigns.length} campaigns (${currentState.campaigns.map((c) => `"${c.name}"`).join(', ')}) | TTS=${currentState.services.tts.model || 'none'} | Pre-flight checks: ${okCount} passed, ${wnCount} warnings, ${erCount} errors`
            );
          }
          fetchDeepgramVoiceCatalog().catch(() => {});
          // A speech-service URL saved with this server's own public IP is used as loopback.
          setSpeechSelfHostsProvider(() => [getConsoleState().vici?.bridgeHost || '', process.env.PUBLIC_HOST || '', process.env.PUBLIC_IP || '']);
          resolveListen();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(candidatePort, bindHost);
      };

      // A privileged port on a non-root Linux process fails deterministically
      // with EACCES. Fall back once to an unprivileged port so `npm start` works
      // for local development; an actually occupied port (EADDRINUSE) still
      // fails fast instead of silently moving.
      //
      // In production (systemd/Docker set NODE_ENV=production) a reverse proxy
      // is pointed at the configured PORT, so silently moving would turn every
      // request into a 502. Fail loudly there instead.
      const allowFallback = process.env.NODE_ENV !== 'production' && process.env.VAC_NO_PORT_FALLBACK !== '1';
      if (!allowFallback && initialPort > 0 && initialPort < 1024) {
        server.once('error', (err: NodeJS.ErrnoException) => {
          if (err.code === 'EACCES') {
            console.error(`[VoiceAgentConsole] Cannot bind privileged port ${initialPort} (EACCES). Grant CAP_NET_BIND_SERVICE (AmbientCapabilities in the systemd unit) or set PORT>=1024 and point the reverse proxy at it.`);
          }
        });
      }
      listenWithFallback(initialPort, allowFallback && initialPort > 0 && initialPort < 1024 ? 1 : 0);
    });

    installProcessGuards();
    let shuttingDown = false;
    const shutdown = async (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`[VoiceAgentConsole] ${signal} received; shutting down.`);
      const force = setTimeout(() => process.exit(1), 10000);
      force.unref();
      stopPublicDemoTunnel();
      for (const client of liveSimulator.clients) client.terminate();
      await new Promise<void>((resolve) => liveSimulator.close(() => resolve()));
      if (viciBridge) await viciBridge.stop().catch(() => {});
      // Initiate the close first, then drop idle/keep-alive sockets so the
      // close callback cannot be held open until the force-exit timer fires.
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections?.();
      await closed;
      closeDb();
      clearTimeout(force);
      process.exit(0);
    };
    process.once('SIGTERM', () => void shutdown('SIGTERM'));
    process.once('SIGINT', () => void shutdown('SIGINT'));

    if (viciBridge) {
      try {
        await viciBridge.start();
        const st = viciBridge.getStatus();
        console.log(
          `[ViciBridge] AudioSocket TCP listening on ${st.bindHost}:${st.audioSocketPort} | SIP+RTP (PCMU) UDP listening on ${st.bindHost}:${st.sipPort}`
        );
      } catch (bridgeErr: any) {
        console.warn(
          `[ViciBridge] Telephony UDP/TCP listener skipped on cloud host (${bridgeErr?.message || bridgeErr}) — Web Console & Live WebSocket Simulator remain active.`
        );
      }
    }
  })().catch((err) => {
    console.error('[VoiceAgentConsole] Startup fatal error:', err);
    process.exit(1);
  });
}
