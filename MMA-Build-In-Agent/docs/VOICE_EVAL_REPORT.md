# Voice & script QA — Meridian Credit Union — Inbound Member Services

Persona **Riley**, the automated assistant for Meridian Credit Union member services. Voice `af_heart` (speech-service), language en-US.

**Go-live gate (automated part): PASS** — 0 critical, 0 to fix, TTS ok, TTS latency p50 108 ms / max 120 ms.

## Findings

| Severity | Line | Check | Detail |
|---|---|---|---|
| note | q1-confirm.prompt | contractions | no contractions: tends to sound stiff |
| note | q3-last4.prompt | contractions | no contractions: tends to sound stiff |
| note | intent.callback | contractions | no contractions: tends to sound stiff |
| note | intent.reassure_safe | contractions | no contractions: tends to sound stiff |

## Pronunciation test list

| Item | Written | Sent to TTS as | TTS | ms |
|---|---|---|---|---|
| agent name | I'm Riley. | I'm Riley. | custom | 120 |
| company name | Thanks for calling Meridian Credit Union. | Thanks for calling Meridian Credit Union. | custom | 112 |
| product name | Your premier checking account. | Your premier checking account. | custom | 106 |
| phone number | You can call us on +1 (415) 555-0142. | You can call us on four one five, five five five, oh one four two. | custom | 108 |
| dollar amount | The fee is $12.50. | The fee is twelve dollars and fifty cents. | custom | 104 |
| date | Your appointment is on 2026-12-03. | Your appointment is on December third, twenty twenty-six. | custom | 113 |
| acronym | Please bring a photo ID to the branch. | Please bring a photo I D to the branch. | custom | 106 |

## Script as spoken

- **opening**: Hi, thanks for calling Meridian Credit Union. I'm Riley, an automated assistant. I'll ask a few quick questions to confirm it's you, then connect you to the right team. You can ask for a person at any time.
- **q1-confirm.prompt**: First, are you the primary member on the account?
- **q1-confirm.retry**: Sorry, I didn't quite catch that. Are you the main account holder? A simple yes or no is fine.
- **q2-dob.prompt**: Thanks. What's your date of birth?
- **q2-dob.retry**: Sorry, that didn't match what I have. Could you say your date of birth once more, with the month, day and year?
- **q3-last4.prompt**: Got it. And what are the last four digits of your member number?
- **q3-last4.retry**: That one didn't line up. Let's try once more. Just the last four digits of your member number, one at a time is fine.
- **q4-otp.prompt**: Almost done. I've just sent a six digit code by text to the phone number we have on file. When it arrives, read it to me.
- **q4-otp.retry**: That code didn't match. Let's try it once more. It's six digits, and you can read them one at a time.
- **transfer**: Thanks, you're all verified. I'm connecting you to a member services specialist now. It'll take just a few seconds.
- **hangup**: I'm sorry, I wasn't able to confirm it's you on this call, so for your security I can't go further today. You're welcome to visit any branch with a photo ID, or call us back any time. Thank you, goodbye.
- **intent.ask_if_bot**: Yes, I'm an automated assistant for Meridian Credit Union. I can finish checking it's you in about a minute, or connect you to a person. Which would you prefer?
- **intent.request_human**: Of course. I'll connect you to a member services specialist now. They'll need to confirm a couple of details with you. It'll take just a few seconds.
- **intent.frustrated**: Sorry, I know this is a few questions. It's only to keep your account safe. I can keep going, or put you through to a person. Which would you like?
- **intent.frustrated_again**: I hear you, and I don't want to hold you up. Let me connect you to a person now. It'll take just a few seconds.
- **intent.unsure**: No problem, take your time.
- **intent.wait**: Sure, take your time. I'll be right here.
- **intent.callback**: No problem at all. You can call us back any time on this same number. Thanks for calling Meridian, goodbye.
- **intent.opt_out**: Understood. I've noted that, and I'll end the call now. Thanks, and goodbye.
- **intent.repeat_prefix**: Sure.
- **intent.fraud_handoff**: I'm putting you straight through to our fraud team. They can lock things down right away, and it'll take just a few seconds.
- **intent.complex_handoff**: This is something a person should help you with. I'm connecting you to a specialist now, and I'll pass on what you've told me so you won't have to repeat it.
- **intent.reassure_safe**: These questions keep your account safe, and you can ask for a person at any time.
- **intent.together**: We'll sort this out together. If you'd rather talk to a person, just say so.
- **intent.account_noted**: I'll make sure the specialist helps with that as soon as we've confirmed it's you.
- **intent.bot_disclosure**: Yes, I'm an automated assistant for Meridian Credit Union. If you'd like a person instead, just say so.
- **intent.struggle_handoff**: Let me get you to a person who can help, so you don't have to keep answering me. It'll take just a few seconds.
- **intent.offer_person**: And if it's easier, just say 'a person' and I'll connect you.
- **intent.no_speech**: Sorry, I didn't catch that.
- **intent.not_primary**: Thanks for letting me know. I can only confirm the main account holder on this line, so I'll connect you to a person who can help. It'll take just a few seconds.

## Still to do by ear (not automatable)

- [ ] Listen to the 7 pronunciation clips on a phone handset, not headphones
- [ ] 10 real test calls: calm, hesitant, angry, chatty caller and a noisy line; score each area 1-5 (3 = acceptable)
- [ ] Robotic / monotone / artifact checks by ear, with timestamps
- [ ] Latency feels immediate in all 10 calls
