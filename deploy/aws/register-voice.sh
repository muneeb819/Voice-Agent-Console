#!/usr/bin/env bash
# Register a cloned voice on this server (the speaker must have agreed to it).
#   sudo bash register-voice.sh recording.mp3 "Muhammad Muneeb Akram" [name]
# Prints the voice id to use as  voice: "clone:<id>"  in the console (Settings or a playbook).
# Best results: 1-2 minutes of clean speech, one speaker, no music, reading lines the agent will say.
set -euo pipefail
FILE="${1:?usage: register-voice.sh <recording> <speaker full name> [voice name]}"
SPEAKER="${2:?speaker full name required}"
NAME="${3:-${SPEAKER%% *}}"
[ -f "$FILE" ] || { echo "no such file: $FILE" >&2; exit 1; }
cd "$(dirname "$0")"
KEY=$(grep '^SPEECH_CONSOLE_KEY=' .env | cut -d= -f2)
CONSENT="$SPEAKER recorded this sample and authorised cloning of their voice for their own MMA voice agents on $(date -u +%F). Consent can be withdrawn at any time by deleting the voice."
docker compose exec -T speech curl -fsS -H "Authorization: Bearer $KEY" \
  -F "file=@-;filename=$(basename "$FILE")" -F "name=$NAME" -F "speaker_name=$SPEAKER" \
  -F consent_confirmed=true -F "consent_statement=$CONSENT" \
  http://127.0.0.1:8000/v1/voices < "$FILE"
echo
