# Deep Audit & Deployment-Readiness Report — 2026-11-30

- **Project:** Voice Agent Console (`muneeb819/Voice-Agent-Console`)
- **Audit date:** 2026-11-30
- **Branch:** `arena/2259aba7-voice-agent-console` (base `a1b8d70` on `main`, PR #111)
- **Scope:** full project — Node/TypeScript console + VICIdial bridge, Python speech service, static sites (`public/`, `docs/`), Docker/Compose/Render/Vercel/GitHub Actions deployment configs, test infrastructure, git hygiene.
- **Method:** build gate, full automated suite, 10,100-check quality harness, dependency audit, secret/artifact scan, live production-mode reverse-engineering (adversarial HTTP/WebSocket probing), deployment-config static review.

## 1. Verdict

**RELEASE GATE: PASS.** The project is build-clean, test-clean, dependency-clean and behaves correctly under adversarial probing in production mode. One defect was found and fixed (§3.1). No Critical or High finding is open in code.

| Gate | Command | Result |
|---|---|---|
| Clean install | `npm ci` | exit 0 |
| Type check / build | `npm run build` | 0 errors (`strict` + `noUnusedLocals/Parameters`); rebuilt `dist/` byte-identical to the committed copy |
| Full Node suite | `npm test` | **exit 0**, all 57 suites (incl. bot-lines 17,499 checks / 5,832 combinations, dashboard-e2e 5,114 cases, screening 87 checks, live-listen 17 checks) |
| Quality harness | `npm run test:quality` | **10,100 / 10,100 passed** (unit 6,764 · api 2,757 · ui 18 · state fuzz 561) after fix §3.1 |
| Dependency audit | `npm audit` | **0 vulnerabilities** |
| Speech service | `pytest -q` (speech-service) | **32 / 32 passed** |
| Shell syntax | `bash -n` over all `deploy/*.sh`, `start.sh`, speech-service scripts | exit 0 |
| Python syntax | `py_compile` over `speech-service/`, `tools/`, `deploy/` Python | exit 0 |
| Static mirror | `npm run sync:static` | `public/` ↔ `docs/` in parity, no stale mirrored files |
| Git hygiene | `git ls-files` scan | 397 tracked files; no `.env`, keys, logs, recordings, archives or `node_modules` |

## 2. Reverse-engineering E2E (executed against a live production-mode server)

`NODE_ENV=production node dist/server.js` on `0.0.0.0:5641` with `ADMIN_PASSWORD` set; then black-box probing:

| Probe | Expected | Observed |
|---|---|---|
| Unauthenticated `/api/state` | 401 | **401** |
| Unauthenticated `/` | redirect to login | **302 → /login** |
| Wrong password | 401 | **401** |
| Correct password | 200 + session cookie | **200**, cookie works on `/api/state` |
| Logout | session revoked | **200**, subsequent `/api/state` → **401** |
| Brute force (35 rapid bad logins) | throttled | **401 ×5 then 429** with `Retry-After` (5 attempts / 15-min window per identity — by design) |
| Cross-origin `POST /api/state` (`Origin: https://evil.example.com`) | refused | **403** |
| WebSocket upgrade with foreign Origin | refused | **403** |
| `/../../../etc/passwd`, `%2e%2e` traversal, `/.env`, `/data/console-state.json`, `/package.json` | no file disclosure | all serve only the SPA `index.html` fallback (`text/html`) — no file bytes leak |
| Method fuzz (`DELETE /api/health`, `PUT /login`) | 404 | **404** |
| Security headers | present | CSP (`default-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Permissions-Policy`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer` |
| HSTS over plain HTTP | must be absent | **absent** (sent only when `req.secure` — correct behind TLS terminators) |
| Bridge listeners | loopback-only by default | AudioSocket TCP and SIP/RTP UDP bound to `127.0.0.1` |
| SIGTERM | graceful shutdown | clean shutdown logged |

Prior-audit controls were spot-verified in code and remain sound: HMAC session tokens with timing-safe comparison and revocation store; fail-closed auth when the account store is unavailable; provider-prompt placeholder interpolation restricted from `ADMIN_PASSWORD`/PBX secrets; webhook executor with connect-time DNS-rebinding guard + metadata-endpoint blocklist + 64 KiB body cap + no redirects; speech-service constant-time API-key comparison with per-key token buckets and WS handshake throttling; full `innerHTML` interpolation escaping in the browser app.

## 3. Findings

### 3.1 Fixed — `npm run test:quality` crashed out of the box

- **Severity:** Medium (release-gate tooling)
- **Symptom:** `TypeError: Cannot read properties of undefined (reading 'length')` at `tests/quality/unit.ts:253` when `ADMIN_PASSWORD` is not exported; the npm script never set it, so the documented 10,100-check gate could not run standalone.
- **Fix:** `tests/quality/run.ts` now defaults `ADMIN_PASSWORD` to a deterministic throwaway value (`Quality-Test-Only-Password-1`) when unset; the environment can still override it. Re-ran: **10,100/10,100 passed**.

### 3.2 Self-inflicted, re-verified — release-manifest guard correctly rejects Python bytecode

A syntax check executed during this audit (`py_compile`) left `deploy/__pycache__/*.pyc` in the working tree; the `security` suite's archive-integrity group correctly **failed** on it ("Release manifest omits … .pyc"). After removing the bytecode the suite passes standalone (**7/7 groups**). This is the release guard working as designed; `__pycache__/` is gitignored and was never committed. No code change required — noted so future audit runs compile Python with `PYTHONDONTWRITEBYTECODE=1` or clean up afterwards.

### 3.3 Open (carried from the 2026-11-19 audit, unchanged, decisions for the operator)

- **SEC-09:** CSRF protection relies on SameSite cookies + Origin checks; add a token only if non-browser clients must call state-changing routes cross-site.
- **SIP-07 / SIP-09:** authenticated SIP status exposes registrar host (no secrets); SIP configuration changes need a console restart (UI states this).
- **GIT-04:** the GitHub Pages job needs Pages enabled in repo settings (or disable the workflow).
- Environment-only items (Docker build on a Docker host, live Deepgram/VICIdial calls, real SIP registrar) remain deployment-environment steps, not code defects.

## 4. Deployment readiness by target

| Target | Config | Status |
|---|---|---|
| **AWS EC2 native (recommended)** | `deploy/aws-deploy.sh` (nginx TLS + hardened systemd, unprivileged `voiceagent` user) | Static review + `bash -n` clean; run on the instance per §7 of `docs/reports/AUDIT-REPORT-2026-11-19.md` |
| **Docker / Compose** | non-root `node` user, port 8080, `/data` volume, `/health/live` healthcheck | Statically sound; Docker unavailable in this sandbox — run one `docker build` on the target host |
| **Render** | `render.yaml` (`npm ci && npm run build`, health `/api/health`, Node 22.14) | Ready; set `DEEPGRAM_API_KEY` + `ADMIN_PASSWORD` in the dashboard |
| **Vercel / GitHub Pages** | static `public/` browser demo only (`vercel.json` → `outputDirectory: public`) | Ready as the browser-only demo; the Node API/WebSocket/bridge need a server host (by design, documented in README) |
| **Python speech service** | `speech-service/` FastAPI (CPU tests 32/32) | Ready; deploy per `speech-service/README.md` when `VOICE_ENGINE=own` or self-hosted STT/TTS is wanted |

**Pre-go-live checklist (operator):** set a strong `ADMIN_PASSWORD`; keep `HOST=127.0.0.1` behind nginx/ALB with `TRUST_PROXY` pinned to the proxy CIDR; keep bridge ports `9092`/`5062` closed to the internet and `BRIDGE_ALLOWED_IPS` restricted to the PBX; run one live Deepgram test call and one isolated VICIdial call; rotate the bootstrap password after creating named owner accounts.

**Sign-off:** within the gates executed above, the console at this commit is deployment-ready for a single-tenant production install.
