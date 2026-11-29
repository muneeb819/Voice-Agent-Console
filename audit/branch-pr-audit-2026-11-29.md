# Branch and pull-request integration audit — 2026-11-29

Audited main: `6c48e0747e47933a5c4de131cbc4fae0a6af784f`.

This is a point-in-time audit. Branch/PR counts and deployment settings below describe the audit snapshot, before opening the documentation PR for this report.

## Result

57 remote branches (including main), 100 PRs: 94 merged, 6 closed unmerged, 0 open. Every merged PR merge commit is an ancestor of main. No missing approved branch integration was identified; no push, merge, branch deletion, or deployment-setting change was performed.

## Exceptions

- `fix/jessica-transfer-and-voice`: five divergent commit IDs, but its complete tree is identical to squash merge `1681bbe` (PR #64), which is in main. Do not merge again.
- PR #17: explicitly superseded by merged PR #18.
- PRs #22/#23: closed alternate auth implementations; overlapping security work was merged through #21/#24/#25. No explicit owner explanation for their closure was found in the reviewed material, so rejection or complete feature equivalence is not established. Unique behavior requires a current-code comparison, not blind restoration.
- PRs #60/#61: owner explicitly closed during rollback; smoke-test/prompt work was subsequently reworked in #63. Do not restore the abandoned UI/template wholesale.
- PR #72: owner explicitly closed the rollback because it would undo newer work.

## Deployment and verification

- Latest main Product CI run 46237170493: successful, including Node build/tests/dependency audit and Python speech-service CPU tests.
- Local npm ci and TypeScript build passed; npm audit reports zero vulnerabilities.
- Static mirror regeneration produced no changes.
- Follow-up clean dependency install/build verification: fetched main and confirmed it still matches HEAD at the audited SHA. npm ci, npm run build, npm audit --audit-level=high, and npm run sync:static all passed; dist/docs have no tracked differences.
- Full offline npm test completed successfully (exit 0), covering all 52 configured verification suites. This supersedes the earlier 180-second incomplete run.
- Local speech-service CPU tests: 32 passed, with one Starlette/httpx deprecation warning.
- Brand asset verification: all 8 transparent assets match their source banners.
- No application changes, merge, push, or deployment was necessary for this verification. The report is retained locally on the working branch.
- GitHub Pages is disabled (`has_pages: false`; Pages API returns 404). Workflow 46237154400 fails at Configure Pages, before static verification/deployment. Enabling Pages is a separate publication-setting decision, not a missing merge.
- Production backend, provider credentials, database migrations, and live telephony were not tested. Repository integration is not a production deployment certification.

## Every remote branch

| Branch | Commits behind main | Commits not ancestral to main | Disposition |
|---|---:|---:|---|
| `arena/1277760e-voice-agent-console` | 134 | 0 | Contained in main |
| `arena/600a80f3-voice-agent-console` | 136 | 0 | Contained in main |
| `arena/9a7c64f4-voice-agent-console` | 132 | 0 | Contained in main |
| `audit/2026-11-20-production-hardening` | 130 | 0 | Contained in main |
| `audit/2026-11-20-review-fixes` | 127 | 0 | Contained in main |
| `audit/production-hardening` | 59 | 0 | Contained in main |
| `chore/cleanup-final` | 19 | 0 | Contained in main |
| `chore/code-cleanup` | 31 | 0 | Contained in main |
| `chore/update-script` | 82 | 0 | Contained in main |
| `feat/alerts` | 43 | 0 | Contained in main |
| `feat/background-voice-filter` | 108 | 0 | Contained in main |
| `feat/barge-in-sensitivity-percent` | 111 | 0 | Contained in main |
| `feat/bot-sleep-switch` | 49 | 0 | Contained in main |
| `feat/bot-voices` | 40 | 0 | Contained in main |
| `feat/call-screening-amd` | 97 | 0 | Contained in main |
| `feat/call-time-limit-rapid-humanlike` | 122 | 0 | Contained in main |
| `feat/console-cleanup` | 35 | 0 | Contained in main |
| `feat/default-prosody` | 93 | 0 | Contained in main |
| `feat/default-skills` | 21 | 0 | Contained in main |
| `feat/diagnostics` | 37 | 0 | Contained in main |
| `feat/dialer-reports` | 27 | 0 | Contained in main |
| `feat/help-popups` | 33 | 0 | Contained in main |
| `feat/human-sound-skills` | 15 | 0 | Contained in main |
| `feat/live-listen` | 89 | 0 | Contained in main |
| `feat/medicare-template-smoke-test` | 107 | 2 | Closed by owner; intentionally not restored |
| `feat/own-engine-ui` | 23 | 0 | Contained in main |
| `feat/own-voice-engine` | 25 | 0 | Contained in main |
| `feat/rotate-campaign-bots` | 69 | 0 | Contained in main |
| `feat/sip-refer-transfer-fallback` | 52 | 0 | Contained in main |
| `feat/sleep-pauses-dialer` | 9 | 0 | Contained in main |
| `feat/sqlserver-mirror` | 85 | 0 | Contained in main |
| `feat/usage-cost-report` | 46 | 0 | Contained in main |
| `feat/vicidial-three-mode-sip-connector` | 142 | 0 | Contained in main |
| `feature/builtin-bot-campaign` | 168 | 0 | Contained in main |
| `fix/ami-optional-checks` | 72 | 0 | Contained in main |
| `fix/bot-call-ending-policy` | 125 | 0 | Contained in main |
| `fix/console-false-unsaved-changes` | 117 | 0 | Contained in main |
| `fix/dialplan-extension-pattern` | 57 | 0 | Contained in main |
| `fix/installer-port80-coexistence` | 119 | 0 | Contained in main |
| `fix/jessica-transfer-and-voice` | 100 | 5 | Identical tree to squash-merged PR #64 |
| `fix/local-voice-keeps-deepgram` | 62 | 0 | Contained in main |
| `fix/pages-verify` | 17 | 0 | Contained in main |
| `fix/prompt-reach-smoke-test` | 101 | 0 | Contained in main |
| `fix/release-manifest-future-css` | 166 | 0 | Contained in main |
| `fix/remote-agent-user-per-line` | 75 | 0 | Contained in main |
| `fix/seed-builtin-bots-existing-installs` | 114 | 0 | Contained in main |
| `fix/settings-ui-clarity` | 107 | 1 | Closed by owner; intentionally not restored |
| `fix/speech-url-normalize` | 65 | 0 | Contained in main |
| `main` | 0 | 0 | Contained in main |
| `perf/smooth-console` | 80 | 0 | Contained in main |
| `revert/background-voice-filter` | 106 | 0 | Contained in main |
| `revert/sqlserver-mirror` | 78 | 0 | Contained in main |
| `rollback/to-6eb7078` | 77 | 1 | Closed by owner; intentionally not restored |
| `ui/blueprint-3.2` | 181 | 0 | Contained in main |
| `ui/hud-nova-3.1` | 182 | 0 | Contained in main |
| `ui/logo-wave-3.3` | 180 | 0 | Contained in main |
| `ui/unified-font` | 179 | 0 | Contained in main |

## Every pull request

| PR | State | Title |
|---|---|---|
| [#1](https://github.com/muneeb819/Voice-Agent-Console/pull/1) | MERGED | Fix Aura v1 speak validation, agent prompts/rates, campaign disclosur… |
| [#2](https://github.com/muneeb819/Voice-Agent-Console/pull/2) | MERGED | Arena/ee440647 voice agent console |
| [#3](https://github.com/muneeb819/Voice-Agent-Console/pull/3) | MERGED | Arena/effcca72 voice agent console |
| [#4](https://github.com/muneeb819/Voice-Agent-Console/pull/4) | MERGED | feat: Executive Command & Quality Dashboard, 3-Zone Header, Playing Login Waves & 1-Click HTTPS Demo Tunnel |
| [#5](https://github.com/muneeb819/Voice-Agent-Console/pull/5) | MERGED | chore(release): update Windows demo launcher, IPv4 ops scripts & elite-2.17 release notes |
| [#6](https://github.com/muneeb819/Voice-Agent-Console/pull/6) | MERGED | feat: Speech Service v1.1.0 (all 5 fixes) + 1-Click Local STT/TTS Provider Integration (elite-2.18) |
| [#7](https://github.com/muneeb819/Voice-Agent-Console/pull/7) | MERGED | fix: SignUp/SignIn Cross-Site Iframe Auth, Local Speech Streaming & Public Docs Sync (elite-2.19) |
| [#8](https://github.com/muneeb819/Voice-Agent-Console/pull/8) | MERGED | chore: Merge All Remaining Unmerged Branch Commits (arena/ee440647) into main |
| [#9](https://github.com/muneeb819/Voice-Agent-Console/pull/9) | MERGED | Harden console and add opt-in Live Bot recordings |
| [#10](https://github.com/muneeb819/Voice-Agent-Console/pull/10) | MERGED | Import randomized greetings for every agent |
| [#11](https://github.com/muneeb819/Voice-Agent-Console/pull/11) | MERGED | Use one varied opening and wait before speaking |
| [#12](https://github.com/muneeb819/Voice-Agent-Console/pull/12) | MERGED | feat: enforce campaign readiness and safe one-second openings |
| [#13](https://github.com/muneeb819/Voice-Agent-Console/pull/13) | MERGED | Support multi-bot campaign assignments |
| [#14](https://github.com/muneeb819/Voice-Agent-Console/pull/14) | MERGED | Revert multi-bot campaign assignment changes |
| [#15](https://github.com/muneeb819/Voice-Agent-Console/pull/15) | MERGED | docs: establish Phase 0 architecture baseline |
| [#16](https://github.com/muneeb819/Voice-Agent-Console/pull/16) | MERGED | ci: add product build and security verification |
| [#17](https://github.com/muneeb819/Voice-Agent-Console/pull/17) | CLOSED | feat: add application liveness and readiness probes |
| [#18](https://github.com/muneeb819/Voice-Agent-Console/pull/18) | MERGED | feat: add application liveness and readiness probes |
| [#19](https://github.com/muneeb819/Voice-Agent-Console/pull/19) | MERGED | Harden speech-service network exposure and CORS defaults |
| [#20](https://github.com/muneeb819/Voice-Agent-Console/pull/20) | MERGED | Security: authentication and authorization audit |
| [#21](https://github.com/muneeb819/Voice-Agent-Console/pull/21) | MERGED | Security: enforce account roles and cookie-only browser sessions |
| [#22](https://github.com/muneeb819/Voice-Agent-Console/pull/22) | CLOSED | Security: enforce user roles and cookie-only browser sessions |
| [#23](https://github.com/muneeb819/Voice-Agent-Console/pull/23) | CLOSED | Security: enforce role-based access and cookie-only browser sessions |
| [#24](https://github.com/muneeb819/Voice-Agent-Console/pull/24) | MERGED | Security: validate trusted proxy before setting secure auth cookies |
| [#25](https://github.com/muneeb819/Voice-Agent-Console/pull/25) | MERGED | Security: harden user session lifecycle |
| [#26](https://github.com/muneeb819/Voice-Agent-Console/pull/26) | MERGED | Fix post-merge auth conflicts and deploy the GitHub Pages console |
| [#27](https://github.com/muneeb819/Voice-Agent-Console/pull/27) | MERGED | Backend audit: fix verified security, persistence, bridge, and speech-service defects |
| [#28](https://github.com/muneeb819/Voice-Agent-Console/pull/28) | MERGED | Publish static demo elite-2.27 and surface the Pages demo link |
| [#29](https://github.com/muneeb819/Voice-Agent-Console/pull/29) | MERGED | Fix GitHub Pages demo sign-in/sign-out blinking loop |
| [#30](https://github.com/muneeb819/Voice-Agent-Console/pull/30) | MERGED | Fix save, multi-bot campaigns, simulator setup and readiness reporting |
| [#31](https://github.com/muneeb819/Voice-Agent-Console/pull/31) | MERGED | Theme-bound animated MMA banner logos (elite-2.30) |
| [#32](https://github.com/muneeb819/Voice-Agent-Console/pull/32) | MERGED | Remove dead-air flow and verify mock call audio (elite-2.31) |
| [#33](https://github.com/muneeb819/Voice-Agent-Console/pull/33) | MERGED | Redesign console header, explicit save dock, and two-layer Fleet Matrix |
| [#34](https://github.com/muneeb819/Voice-Agent-Console/pull/34) | MERGED | Full landscape header logo + native right-click/new-tab console navigation (elite-2.33) |
| [#35](https://github.com/muneeb819/Voice-Agent-Console/pull/35) | MERGED | elite-2.34: agent correctness, lighter console, transparent MMA logos |
| [#36](https://github.com/muneeb819/Voice-Agent-Console/pull/36) | MERGED | elite-2.35: backend audit follow-up — close A-04/A-05/A-08 + troubleshooting runbook |
| [#37](https://github.com/muneeb819/Voice-Agent-Console/pull/37) | MERGED | elite-2.36: live animated logo waves |
| [#38](https://github.com/muneeb819/Voice-Agent-Console/pull/38) | MERGED | fix: restore build broken by PR #25 merge resolution |
| [#39](https://github.com/muneeb819/Voice-Agent-Console/pull/39) | MERGED | feat(ui): panel toggle in rail footer + visibly live header logo (elite-2.37) |
| [#40](https://github.com/muneeb819/Voice-Agent-Console/pull/40) | MERGED | fix(deploy): restore client IP behind a load balancer, correct ALB guidance |
| [#41](https://github.com/muneeb819/Voice-Agent-Console/pull/41) | MERGED | fix(deploy): validate real-IP CIDRs before replacing the live nginx config |
| [#42](https://github.com/muneeb819/Voice-Agent-Console/pull/42) | MERGED | Apply Jessica Medicare master training and compliance prompt |
| [#43](https://github.com/muneeb819/Voice-Agent-Console/pull/43) | MERGED | Add SQL Server schema foundation and SQLite migration tooling |
| [#44](https://github.com/muneeb819/Voice-Agent-Console/pull/44) | MERGED | Fix dead New/Duplicate buttons, single campaign-assignment point, truthful prompt preview |
| [#45](https://github.com/muneeb819/Voice-Agent-Console/pull/45) | MERGED | Add Build-In Bot and default campaign |
| [#46](https://github.com/muneeb819/Voice-Agent-Console/pull/46) | MERGED | Fix release manifest for future.css |
| [#47](https://github.com/muneeb819/Voice-Agent-Console/pull/47) | MERGED | Add VICIdial Static Peer, SIP Registration and Hybrid connector modes |
| [#48](https://github.com/muneeb819/Voice-Agent-Console/pull/48) | MERGED | Five house editions, curved controls, and a live readiness ribbon |
| [#49](https://github.com/muneeb819/Voice-Agent-Console/pull/49) | MERGED | Make the console deployable on any Linux distribution |
| [#50](https://github.com/muneeb819/Voice-Agent-Console/pull/50) | MERGED | feat(qa): shared Sentinel QA supervisor for every campaign |
| [#51](https://github.com/muneeb819/Voice-Agent-Console/pull/51) | MERGED | Production hardening: fix EC2 deploy 502, stable campaign routing, RBAC, RTP watchdog/NAT |
| [#52](https://github.com/muneeb819/Voice-Agent-Console/pull/52) | MERGED | Address Codex review on #51: guard provider selection, never re-issue retired campaign slots |
| [#53](https://github.com/muneeb819/Voice-Agent-Console/pull/53) | MERGED | Bots: universal call-ending policy so every bot hangs up; end-to-end bot function test |
| [#54](https://github.com/muneeb819/Voice-Agent-Console/pull/54) | MERGED | Bots: 70-second call limit, fast-transfer behaviour, human-sounding speech |
| [#55](https://github.com/muneeb819/Voice-Agent-Console/pull/55) | MERGED | Installer: coexist with another web server on port 80 (fixes EC2 nginx start failure) |
| [#56](https://github.com/muneeb819/Voice-Agent-Console/pull/56) | MERGED | Console: stop false "Unsaved changes" on load that blocked operator saves |
| [#57](https://github.com/muneeb819/Voice-Agent-Console/pull/57) | MERGED | Add Sentinel QA and Build-In Bot to installs saved before they shipped |
| [#58](https://github.com/muneeb819/Voice-Agent-Console/pull/58) | MERGED | Barge-in sensitivity as a percentage (0-100%) for Live Bot and live phone calls |
| [#59](https://github.com/muneeb819/Voice-Agent-Console/pull/59) | MERGED | Background voice filter: stop bots answering people behind the caller |
| [#60](https://github.com/muneeb819/Voice-Agent-Console/pull/60) | CLOSED | Settings UI: keep labels with their fields, explain every setting |
| [#61](https://github.com/muneeb819/Voice-Agent-Console/pull/61) | CLOSED | Medicare Jessica template + Smoke Test button (includes #60) |
| [#62](https://github.com/muneeb819/Voice-Agent-Console/pull/62) | MERGED | Revert #59: roll main back to after the barge-in % fix |
| [#63](https://github.com/muneeb819/Voice-Agent-Console/pull/63) | MERGED | Saved prompt edits reach calls (meter + Smoke Test), UI pass, Voice Lab cloning |
| [#64](https://github.com/muneeb819/Voice-Agent-Console/pull/64) | MERGED | Jessica: transfers, call start, short greetings, speaking style and voice set per bot |
| [#65](https://github.com/muneeb819/Voice-Agent-Console/pull/65) | MERGED | Call screening: answering machine detection before the bot speaks |
| [#66](https://github.com/muneeb819/Voice-Agent-Console/pull/66) | MERGED | Default voice delivery for every bot: intonation, pace, tone, phrasing, duration |
| [#67](https://github.com/muneeb819/Voice-Agent-Console/pull/67) | MERGED | Live call listening (listen only) on the Wallboard |
| [#68](https://github.com/muneeb819/Voice-Agent-Console/pull/68) | MERGED | SQL Server (AWS RDS) database mirror for SSMS |
| [#69](https://github.com/muneeb819/Voice-Agent-Console/pull/69) | MERGED | Server update script (deploy/update-vac.sh) |
| [#70](https://github.com/muneeb819/Voice-Agent-Console/pull/70) | MERGED | Smooth operation: gzip responses + smooth visual mode |
| [#71](https://github.com/muneeb819/Voice-Agent-Console/pull/71) | MERGED | Revert: remove SQL Server mirror |
| [#72](https://github.com/muneeb819/Voice-Agent-Console/pull/72) | CLOSED | Roll back to 6eb7078 (before SQL Server mirror) |
| [#73](https://github.com/muneeb819/Voice-Agent-Console/pull/73) | MERGED | Bridge: correct VICIdial user per line for multi-line remote agents |
| [#74](https://github.com/muneeb819/Voice-Agent-Console/pull/74) | MERGED | Screening verify: unreachable AMI is optional |
| [#75](https://github.com/muneeb819/Voice-Agent-Console/pull/75) | MERGED | Every campaign bot answers phone calls in turn |
| [#76](https://github.com/muneeb819/Voice-Agent-Console/pull/76) | MERGED | Speech service URL: store a usable base address |
| [#77](https://github.com/muneeb819/Voice-Agent-Console/pull/77) | MERGED | Local voice keeps Deepgram STT + LLM; filters apply to self-hosted voices |
| [#78](https://github.com/muneeb819/Voice-Agent-Console/pull/78) | MERGED | Production audit: SSRF guard, crash safety net, clean deploys |
| [#79](https://github.com/muneeb819/Voice-Agent-Console/pull/79) | MERGED | Fix generated dialplan pattern for 5-digit bot extensions |
| [#80](https://github.com/muneeb819/Voice-Agent-Console/pull/80) | MERGED | Add optional SIP REFER transfer backup after API and AMI |
| [#81](https://github.com/muneeb819/Voice-Agent-Console/pull/81) | MERGED | Add a Sleep/Wake switch for the bots (no AI usage while asleep) |
| [#82](https://github.com/muneeb819/Voice-Agent-Console/pull/82) | MERGED | Add a Deepgram usage ledger and wallboard card |
| [#83](https://github.com/muneeb819/Voice-Agent-Console/pull/83) | MERGED | Add an alert center for failed transfers, provider overload and errors |
| [#84](https://github.com/muneeb819/Voice-Agent-Console/pull/84) | MERGED | Give each bot its own voice; duplicates get a distinct female voice |
| [#85](https://github.com/muneeb819/Voice-Agent-Console/pull/85) | MERGED | Diagnostic scan on the Command deck |
| [#86](https://github.com/muneeb819/Voice-Agent-Console/pull/86) | MERGED | Console cleanup: remove unused settings, fix overclaiming labels |
| [#87](https://github.com/muneeb819/Voice-Agent-Console/pull/87) | MERGED | Item 9: ? help popups on every control |
| [#88](https://github.com/muneeb819/Voice-Agent-Console/pull/88) | MERGED | Item 10: tidy repo layout, remove dead code |
| [#89](https://github.com/muneeb819/Voice-Agent-Console/pull/89) | MERGED | Item 11: VICIdial reports dashboard and API |
| [#90](https://github.com/muneeb819/Voice-Agent-Console/pull/90) | MERGED | Own voice engine: leave Deepgram (VOICE_ENGINE=own) |
| [#91](https://github.com/muneeb819/Voice-Agent-Console/pull/91) | MERGED | Own voice engine: diagnostics readiness row |
| [#92](https://github.com/muneeb819/Voice-Agent-Console/pull/92) | MERGED | Default skills set for every bot |
| [#93](https://github.com/muneeb819/Voice-Agent-Console/pull/93) | MERGED | Docs: default skills set and own-engine settings |
| [#94](https://github.com/muneeb819/Voice-Agent-Console/pull/94) | MERGED | Pages: fix a stale publish check |
| [#95](https://github.com/muneeb819/Voice-Agent-Console/pull/95) | MERGED | Default skills: human sound, objections, complex conversations, sales steps, call types |
| [#96](https://github.com/muneeb819/Voice-Agent-Console/pull/96) | MERGED | Bot lifecycle: sleep/campaign switches, per-bot active and lines, optional limit, live status |
| [#97](https://github.com/muneeb819/Voice-Agent-Console/pull/97) | MERGED | VICIdial user activity/stats API, on-hook RINGAGENT transfer fixes & security hardening |
| [#98](https://github.com/muneeb819/Voice-Agent-Console/pull/98) | MERGED | Fix RINGAGENT callid_info:ERR and concurrent multi-line (9003..9010) call_id isolation |
| [#99](https://github.com/muneeb819/Voice-Agent-Console/pull/99) | MERGED | Configurable BRIDGE_LOG_RETENTION (default 5,000) & AWS RDS SQL Server archive sync |
| [#100](https://github.com/muneeb819/Voice-Agent-Console/pull/100) | MERGED | Deepgram credit balance, live Sleep/Campaign status badges & 1-to-many Line Personas |
