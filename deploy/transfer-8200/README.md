# Qualified lead transfer through extension 8200

## Status and scope

Prepared from the requested topology; **not deployed and not live-verified**.
The sandbox has no production shell or authenticated console access to either
server. Repository defaults are not evidence of live saved state.

| Component | Required value |
|---|---|
| VICIdial / Asterisk | `5.9.21.61` |
| AI Console | `54.79.152.235` |
| AIBRIDGE | `54.79.152.235:5062` — preserve unchanged |
| Campaign transfer type | `extension` |
| Campaign transfer target | `8200` |
| External SIP destination | `142.132.249.30:7788` |
| Destination number | `12883898983` |

The external SIP address belongs in the PBX dialplan, NOT in the console's
bridge host or campaign transfer target. Do not replace the AIBRIDGE peer.

## What the current code establishes

- `src/vici-client.ts`: extension transfers use VICIdial Agent API
  `ra_call_control`, `stage=EXTENSIONTRANSFER`, `phone_number=8200`.
- `src/vici-bridge.ts`: reads the selected campaign's transfer settings;
  checks campaign qualification blockers and permitted XFER disposition before
  scheduling the bot transfer. Qualification policy depends on the campaign;
  this does not prove every arbitrary campaign enforces explicit consent.
- Fallback: AMI Redirect uses `default` context unless otherwise specified
  (`src/ami-client.ts`); the bridge currently does not supply another context.
  An optional SIP REFER fallback also targets the extension, not the external SIP URI.
- Shipped campaign defaults use closer in-groups. Existing installations use
  saved settings, so neither these defaults nor the browser demo determine the
  production route.
- An API success / `transferredTo` record is NOT proof of destination answer.

## 1. Inspect the PBX before changing anything

On **5.9.21.61**, run these read-only commands as an authorized operator:

```sh
asterisk -rx 'core show version'
asterisk -rx 'module show like chan_sip.so'
asterisk -rx 'module show like chan_pjsip.so'
asterisk -rx 'sip show peer AIBRIDGE'
asterisk -rx 'dialplan show 8200@default'
asterisk -rx 'dialplan show 8200@ai-qualified-transfer'
```

Use the actual peer name if it differs from AIBRIDGE. For PJSIP, inspect the
actual endpoint with `pjsip show endpoint <endpoint-name>` instead. Inspect
8200 in the actual VICIdial transfer context too; it need not be `default`.
Confirm AIBRIDGE still resolves to **54.79.152.235:5062**.
Do not post credentials, full SIP traces, or customer call details publicly.

## 2. Configure only the intended console campaigns

The user selected **Wavebot** as the source campaign. On the real console
**54.79.152.235**, open **Campaigns → Wavebot** and set:

```json
{
  "xferType": "extension",
  "xferTarget": "8200"
}
```

Use Save & Verify. Reload and confirm the saved values. Keep the existing
campaign ID, bot assignments, dispositions, fallback, consent/qualification
rules, VICIdial server settings and AIBRIDGE connection unchanged. XFER must
be permitted. Apply only to Wavebot, not unrelated campaigns. Its internal ID
must be resolved from the live console; Wavebot is not present in the repository's
bundled defaults. Do not invent an ID or create a duplicate campaign. These
instructions do not mean the live campaign has been changed.

Before a live test, verify the campaign requires caller qualification AND
explicit transfer consent and blocks transfer on refusal/DNC. Changing the
route does not implement or certify those conversational rules.

## 3. Install the PBX route (chan_sip only)

The supplied `extensions-ai-transfer.conf` is a **chan_sip** template assuming
the destination authorizes the PBX by IP. If PJSIP is used, or the destination
requires authentication/a configured trunk, do NOT install this template as-is;
use the actual endpoint/trunk configuration. Do not enable guest SIP access.

1. Back up the existing dialplan and record the current 8200 route and campaign
   transfer values. Check for duplicate/pattern-matched 8200 routes.
2. Place the template in an administrator-managed persistent location, for
   example `/etc/asterisk/extensions-ai-transfer.conf`.
3. Add a file include in the appropriate persistent dialplan configuration:
   `#include "extensions-ai-transfer.conf"`.
4. Inside the **existing** intended transfer context, add:
   `include => ai-qualified-transfer`. Ensure `default` can reach it for the
   current AMI fallback. Only include it from trusted internal transfer contexts;
   do not expose it to unauthenticated inbound calls or create a toll-fraud route.
5. Use the installation's supported persistent custom configuration mechanism;
   VICIdial may regenerate managed files. Do not replace `extensions.conf`,
   SIP configuration, or AIBRIDGE.
6. During an approved change window run `asterisk -rx 'dialplan reload'`, then
   inspect `dialplan show 8200@default` and the actual transfer context. A full
   Asterisk restart is not required for this dialplan-only change.

The effective Dial target must be:

```asterisk
Dial(SIP/12883898983@142.132.249.30:7788,60)
```

Confirm destination authorization, codec compatibility, outbound signaling,
and the actual negotiated RTP ranges/NAT on both sides. Port 7788 is SIP
signaling, not necessarily RTP. Do not change the AI bridge port 5062.

## 4. Controlled end-to-end verification

Use an authorized test caller and receiving party; do not originate a real call
without permission. Confirm each of the following independently:

1. Caller reaches the AI through the unchanged AIBRIDGE.
2. Caller qualifies and explicitly consents to transfer.
3. Console schedules `extension:8200` for the correct campaign and call.
4. VICIdial API requests EXTENSIONTRANSFER to 8200 (or logs the actual fallback).
5. PBX executes 8200 in the intended context.
6. Outbound SIP INVITE uses destination `142.132.249.30:7788` and user
   `12883898983`; receiver answers (200 OK/ACK), both parties hear audio.
7. Bot leaves the transferred conversation; call completion releases its slot.
8. Refusal/DNC/no-consent cases do NOT reach 8200. Busy/no-answer/unreachable
   behavior is tested and documented; console API acceptance alone cannot
   detect every downstream Dial failure or guarantee a callback.

Retain redacted timestamps/call IDs and observed outcomes. Never report this
route as verified solely because the configuration loaded or XFER was logged.

## Rollback

Restore the recorded campaign transfer fields and previous 8200 definition.
Remove only the includes added for this route, reload the dialplan, and verify
the former route and unchanged AIBRIDGE. Preserve existing calls where possible.
