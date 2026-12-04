# Deep Audit — Local Deployment Branch vs GitHub `main` — 2026-12-04

- **Repository:** `muneeb819/Voice-Agent-Console`
- **Local branch:** `deploy/pbx-live-20261119` (HEAD `1f2ce93`, pushed to origin)
- **Compared against:** `origin/main` (`a761068`, merge of PR #128)
- **Scope:** git state, architecture drift, missing modules, missing tests and gates, deployment tooling, security posture, release readiness.
- **Method:** `git fetch`, branch/merge-base analysis, file-tree diff, module and test inventory, build + suite execution on the local branch.

## 1. Verdict

**The local branch is safe to deploy only as the *old* architecture; it is not a drop-in replacement for `main`, and it cannot be pushed to `main` without resolving a 261-commit divergence.**

| Check | Local `deploy/pbx-live-20261119` | `origin/main` (`a761068`) |
|---|---|---|
| Commits relative to merge base `16c506c` (PR #38) | +2 | +261 |
| Files changed between trees | — | 993 files, +139,392 / −14,315 |
| Voice architecture | Deepgram Voice Agent (one universal key for STT/LLM/TTS) | Self-hosted speech service (Faster-Whisper/Kokoro/Chatterbox) + Google Gemini; **Deepgram removed in PR #121** |
| Tracked test files | 17 | 68 |
| Quality harness | absent | `npm run test:quality` (10,100 checks) |
| Build | `npm run build` exit 0 | build-clean at audit `e34078b` |
| Automated suite | 14/17 suites pass; 3 blocked by Windows `EPERM` (environment only) | 59 suites pass (`CI=true npm test`) |
| Deployment tooling | `deploy/vicibox-install.sh`, systemd unit only | + `deploy/aws-deploy.sh`, `linux-deploy.sh`, `update-vac.sh`, `deploy/aws/*`, `compose.yaml`, transfer/AMD bundles |
| Latest audit | none | `docs/reports/AUDIT-REPORT-2026-12-03.md` — release gate PASS |

## 2. What this session fixed (now committed)

1. **Deepgram universal key visibility** — `src/deepgram-services.ts`, `GET /api/deepgram/services`, and a Plug-ins card that reports STT/LLM/TTS stage, provider, model, endpoint and masked key, plus one-click "use Deepgram for all three". Documented in `.env.example` and `README.md`.
2. **Bridge playback truncation** — `src/vici-bridge.ts` now drains the paced transport queue by *measured* depth before `end_call`/transfer, instead of assuming a 20 ms pacer. Windows timer granularity (~31 ms) previously cut the final 2 of 10 frames; `bridge-opening` now passes 14/14 on both transports, repeatedly.
3. **Test gates** — corrected `static-console` nav/campaign expectations, normalized greeting hashes for `core.autocrlf`, added missing release-manifest entries.
4. **Bundled pre-existing work** — Medicare KB loader/report, optional SQL Server state mirror, PBX Live tab, Future Board assets, brand/UI updates.

## 3. Critical finding — the branch fork

`origin/main` is **261 commits ahead** of the merge base and has **deliberately removed Deepgram** (`ebe8caa`, PR #121: “Remove Deepgram; speech service + Gemini only”). `src/deepgram-catalog.ts`, `DEEPGRAM_API_KEY` handling and the Deepgram Voice Agent settings path no longer exist on `main`; the console now speaks through a self-hosted speech service and thinks with Gemini.

Consequences:

- A merge of `origin/main` into this branch reports **30 conflicted files**, including `public/app.js` (+7,392 changed lines), `src/server.ts` (+1,297), `src/defaults.ts` (+701), `package.json`, the login/brand assets and `tests/static-console-verify.ts`.
- Resolving those conflicts in favour of the local tree would **reintroduce removed Deepgram code** and discard the newer speech-service/Gemini architecture.
- Resolving in favour of `main` would **drop the Deepgram universal-key card** added here, because the new console no longer has Deepgram-managed providers.
- Local `main` is itself **261 commits behind** `origin/main`; a normal push from this branch is rejected, so “update main” requires a real merge/port, not a fast-forward.

**A direction decision is required before touching `main`.** Force-pushing `main` to this old tree would erase 261 upstream commits (security hardening, auth levels, screening, SIP registration, deployment scripts, the 10,100-check gate).

## 4. Missing work vs `origin/main`

### 4.1 Backend modules present upstream, absent locally (~40)

`alerts`, `auth-levels`, `barge-in`, `bot-sleep`, `call-limit`, `campaign-dialing`, `carrier-sync`, `cto-assistant`, `cto-playbooks`, `diagnostics`, `dialer-config`, `dialer-reports`, `line-personas`, `own-agent`, `own-llm`, `process-guards`, `rds-mssql`, `sentinel-qa`, `sip-refer`, `smoke-test`, `state-guard`, `transfer-probes`, `tts-preview`, `usage-ledger`, `vici-sip-registration`, `voice-catalog`, `voice-clone`, `voice-pick` — plus the Python speech-service application modules.

### 4.2 Missing tests and gates

- Local modules with **zero** test references: `pbx-live.ts`, `medicare-kb.ts`, `sqlserver.ts`, `deepgram-services.ts`, `future-board.js`.
- Missing suites relative to `main`: screening, live-listen, call-start, barge-in, bot-functions, hardening, deployment security/integration, plus the 10,100-check quality harness (`tests/quality/*`, `npm run test:quality`).
- Local CI (`product-ci.yml`) runs `npm test`, which stops at the first failing suite; upstream CI runs the full matrix plus the quality harness.

### 4.3 Missing deployment tooling (directly blocks the EC2 update)

- No `deploy/aws-deploy.sh`, `deploy/linux-deploy.sh`, `deploy/update-vac.sh`.
- No `deploy/aws/` bundle (`launch-ec2.sh`, `compose.yaml`, `compose.gpu.yaml`, `install.sh`, `register-voice.sh`).
- No root `compose.yaml`.
- No `docs/AWS-DEPLOYMENT.md`, `docs/LINUX-DEPLOYMENT.md`, `docs/ARCHITECTURE.md`.

These exist on `origin/main` and are the supported way to update an EC2/ViciBox host.

### 4.4 Security / production gaps carried from prior audits (upstream, still relevant)

- MFA and compromised-password screening not implemented.
- Role checks gate actions, not records — no per-user data isolation.
- Rate limiting is process-local; multi-instance needs a shared store.
- Privileged sessions use the flat seven-day lifetime.
- CSRF relies on SameSite + Origin/Fetch-Metadata (SEC-09/A-06) — acceptable unless non-browser cross-site clients are required.
- Operator-only items: strong `ADMIN_PASSWORD`, `TRUST_PROXY` pinned to the proxy CIDR, bridge ports closed, `BRIDGE_ALLOWED_IPS` restricted, trusted TLS, password rotation, live provider + isolated VICIdial + SIP registrar calls.

## 5. Current-tree hygiene

- Working tree committed and pushed; `origin/deploy/pbx-live-20261119` created.
- `data/medicare-kb.json` (100 KB) and `data/medicare-kb-report.json` (52 KB) are runtime knowledge-base artifacts and were committed so the deployment is self-contained; no secrets found in the staged diff.
- `data/*.sqlite*`, recordings and `.env` remain ignored.
- Windows-only `EPERM` failures in `security`, `backend-audit`, `account-lifecycle` are symlink/temp-dir limitations, not assertion failures.

## 6. Recommended path (needs owner decision)

1. **Option A — Deploy the audited upstream architecture (recommended for EC2):** deploy `origin/main` (`a761068`), which already has `deploy/aws-deploy.sh`, the newer security model and a passing release gate. Keep this branch as the legacy Deepgram deployment; port PBX Live/Medicare/SQL modules as separate PRs only if still needed.
2. **Option B — Keep Deepgram as the voice engine:** merge `origin/main` into this branch, re-add the Deepgram catalog/settings integration on top of the new console, then push a PR to `main`. This is a substantial port and contradicts PR #121; it should be an explicit product decision.
3. **Option C — Emergency-only:** tag and deploy this branch directly to EC2 with the existing `deploy/vicibox-install.sh` flow. It works, but misses 261 commits of fixes and upstream deployment tooling; do not move `main`.

Option A is the only path that both updates `main` and preserves the upstream audit trail.

## 7. Resolution — Option B executed on this branch

The owner chose **Option B**: merge `origin/main` and re-port the Deepgram engine on top of the newer architecture. State after the port:

- `origin/main` (`a761068`) merged into `deploy/pbx-live-20261119`; all 30 conflicts resolved in favour of upstream, then the local features re-added.
- New `src/deepgram-settings.ts` builds the Voice Agent wire settings and connection details (URL, `Authorization: Token …`, provider/model routing) for the Deepgram engine.
- `src/env-store.ts` again manages `DEEPGRAM_API_KEY` and exposes `verifyDeepgramConnection()` (REST `/v1/projects`, TTS `/v2/speak`, Voice Agent WS handshake).
- `src/vici-bridge.ts` and `src/live-simulator.ts` select the Deepgram engine when STT **and** TTS are Deepgram providers; the local speech-service engine stays the default.
- `src/defaults.ts` preserves saved Deepgram providers through `normalizeState()` so the routing survives reloads (upstream previously dropped them).
- `src/server.ts` adds `GET /api/deepgram/services`, `POST /api/deepgram/verify` and `POST /api/deepgram/enable` (viewer-blocked).
- `public/app.js` (and `docs/app.js` via `npm run sync:static`) gains the "Deepgram — One Universal Key" card: per-stage status, one-click routing, key verification and an API Keys shortcut.
- `tests/step1-verify.ts` and `tests/step2-verify.ts` updated: the Deepgram key is a managed optional key, Deepgram routing survives normalization, and `/api/deepgram/services` reports all three stages.
- `.env.example` and `README.md` document the optional engine and the single-key contract.

Remaining gaps are unchanged from §4: the ported PBX Live / Medicare KB / SQL Server modules still lack automated coverage, and the Windows-only `EPERM` suites (`security`, `backend-audit`, `account-lifecycle`) must be validated on Linux CI.
