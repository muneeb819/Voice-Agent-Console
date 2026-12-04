# MMA-Build-In-Agent

Self-hosted AI voice agent console (Next.js + Postgres) that runs on the speech service in `../speech-service`.

- **Rename the agent:** click its name in the top bar. The name is saved in the database and used on new call records; the `AGENT_NAME` env var sets the first default.
- **Inbound identity verification:** the built-in flow. See `docs/CONVERSATION.md`, `docs/PERSONA.md` and `SPEECH_SETUP.md`.
- **Any other job, with no LLM:** playbooks for debt recovery, appointments, sales and more. See `docs/PLAYBOOKS.md`.
- **Voice:** stock Kokoro voices or your own cloned voice in many languages, with human-like pitch, pace and pauses. See `../speech-service/README.md` and `../speech-service/docs/CPU_DEPLOY.md`.

## Run

```bash
cp .env.example .env            # DATABASE_URL, SPEECH_SERVICE_URL, SPEECH_API_KEY, AGENT_NAME, CONSOLE_PASSWORD
npm ci
npx drizzle-kit push            # create tables
npm run build && npm start      # http://localhost:3000
```

## Login

Production needs `CONSOLE_PASSWORD` (any user name). The phone gateway signs in with `GATEWAY_TOKEN`, which must be the same value in the console's and the gateway's env. `/api/health` stays open; the inbound webhook uses `PATCHBAY_WEBHOOK_SECRET`.

## Tests

`npm run test:playbooks` · `npm run test:turns` · `npm run test:auth` · `npx tsc --noEmit`
