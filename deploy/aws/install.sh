#!/usr/bin/env bash
# Install or update the MMA Voice Agent platform on one Linux host (made for AWS EC2, Ubuntu 22.04/24.04).
#
# Run on the server as root:
#   sudo bash install.sh --domain agent.example.com --email you@example.com
#   sudo bash install.sh                      # no domain: uses <ip>.sslip.io, still a real HTTPS certificate
#
# What it does (safe to re-run; secrets and data are kept):
#   1. installs Docker (and the NVIDIA container toolkit when a GPU is present), adds swap on small hosts
#   2. checks out (or updates) the repository in /opt/mma
#   3. writes deploy/aws/.env with generated secrets (first run only) and console.env for settings
#   4. builds and starts: postgres, speech engines (+ voice cloning), console, media gateway, Caddy (HTTPS)
#   5. installs a nightly database backup
set -euo pipefail

REPO_URL="https://github.com/muneeb819/Voice-Agent-Console.git"
BRANCH="main"
DIR="/opt/mma"
DOMAIN=""
EMAIL=""
CLONE="on"
DIALER_IP=""
PUBLIC_IP=""

usage() {
  sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
  cat <<'USAGE'

Options
  --domain <name>     DNS name for the console (its A record must point at this server). Default: <ip>.sslip.io
  --email <address>   Contact for Let's Encrypt expiry notices (recommended)
  --branch <name>     Git branch to deploy (default main)
  --dir <path>        Install directory (default /opt/mma)
  --no-clone          Do not run the voice-cloning worker (saves ~5 GB RAM)
  --dialer-ip <ip>    Your dialer's address (shown in the summary; the security group enforces it)
  --public-ip <ip>    Public IP to use for the sslip.io name (default: read from EC2 metadata)
USAGE
}

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --email) EMAIL="${2:-}"; shift 2 ;;
    --branch) BRANCH="${2:-}"; shift 2 ;;
    --dir) DIR="${2:-}"; shift 2 ;;
    --no-clone) CLONE="off"; shift ;;
    --dialer-ip) DIALER_IP="${2:-}"; shift 2 ;;
    --public-ip) PUBLIC_IP="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 2 ;;
  esac
done

log() { printf '\n\033[1;33m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run as root: sudo bash $0 $*"
command -v apt-get >/dev/null || die "this script supports Ubuntu/Debian (apt). Use an Ubuntu 22.04 or 24.04 AMI."

# ---------------------------------------------------------------- 1. packages
log "Installing system packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq git curl ca-certificates openssl jq >/dev/null
if ! command -v docker >/dev/null; then
  apt-get install -y -qq docker.io >/dev/null
fi
if ! docker compose version >/dev/null 2>&1; then
  apt-get install -y -qq docker-compose-v2 >/dev/null 2>&1 || apt-get install -y -qq docker-compose-plugin >/dev/null
fi
systemctl enable --now docker >/dev/null

GPU="no"
if command -v nvidia-smi >/dev/null && nvidia-smi -L >/dev/null 2>&1; then
  GPU="yes"
  if ! docker info 2>/dev/null | grep -qi nvidia; then
    log "GPU found: installing the NVIDIA container toolkit"
    curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey | gpg --dearmor --yes -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
    curl -fsSL https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
      | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#' \
      > /etc/apt/sources.list.d/nvidia-container-toolkit.list
    apt-get update -qq && apt-get install -y -qq nvidia-container-toolkit >/dev/null
    nvidia-ctk runtime configure --runtime=docker >/dev/null
    systemctl restart docker
  fi
fi

MEM_GB=$(awk '/MemTotal/ {printf "%d", $2/1024/1024}' /proc/meminfo)
if [ "$MEM_GB" -lt 16 ] && ! swapon --show | grep -q .; then
  log "Adding an 8 GB swap file (host has ${MEM_GB} GB RAM)"
  fallocate -l 8G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
if [ "$CLONE" = "on" ] && [ "$GPU" = "no" ] && [ "$MEM_GB" -lt 15 ]; then
  echo "WARNING: voice cloning on CPU needs ~5 GB RAM on top of the rest; ${MEM_GB} GB may be too little (use --no-clone or a bigger instance)."
fi

# ---------------------------------------------------------------- 2. code
log "Fetching the code ($BRANCH) into $DIR"
if [ -d "$DIR/.git" ]; then
  git -C "$DIR" fetch -q origin "$BRANCH"
  git -C "$DIR" checkout -q "$BRANCH"
  git -C "$DIR" reset -q --hard "origin/$BRANCH"
else
  git clone -q --branch "$BRANCH" "$REPO_URL" "$DIR"
fi
cd "$DIR/deploy/aws"

# ---------------------------------------------------------------- 3. configuration
if [ -z "$DOMAIN" ]; then
  if [ -z "$PUBLIC_IP" ]; then
    TOKEN=$(curl -fsS -m 2 -X PUT http://169.254.169.254/latest/api/token -H "X-aws-ec2-metadata-token-ttl-seconds: 60" 2>/dev/null || true)
    PUBLIC_IP=$(curl -fsS -m 2 -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/public-ipv4 2>/dev/null || true)
    [ -n "$PUBLIC_IP" ] || PUBLIC_IP=$(curl -fsS -m 5 https://checkip.amazonaws.com | tr -d '[:space:]')
  fi
  [ -n "$PUBLIC_IP" ] || die "could not find this server's public IP; pass --domain or --public-ip"
  DOMAIN="${PUBLIC_IP//./-}.sslip.io"
fi

secret() { openssl rand -hex 24; }
umask 077
if [ ! -f .env ]; then
  log "Generating secrets (deploy/aws/.env, readable by root only)"
  cat > .env <<EOF
# Generated by install.sh on $(date -u +%F). Keep private. Re-running install.sh never changes these.
POSTGRES_PASSWORD=$(secret)
SPEECH_CONSOLE_KEY=$(secret)
SPEECH_ADMIN_KEY=$(secret)
CLONE_TOKEN=$(secret)
CONSOLE_PASSWORD=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)
GATEWAY_TOKEN=$(secret)
PATCHBAY_WEBHOOK_SECRET=$(secret)
EOF
fi
# host-specific values: rewritten on every run
sed -i '/^# ---- host/,$d' .env
{
  echo "# ---- host (rewritten by install.sh on every run)"
  echo "DOMAIN=$DOMAIN"
  if [ "$GPU" = "yes" ]; then
    echo "COMPUTE_DEVICE=cuda"; echo "STT_COMPUTE_TYPE=float16"; echo "SPEECH_STT_MODEL=large-v3-turbo"
    echo "TORCH_INDEX=https://download.pytorch.org/whl/cu126"; echo "CLONE_TORCH_INDEX=https://download.pytorch.org/whl/cu124"
  else
    CPUS=$(nproc)
    echo "COMPUTE_DEVICE=cpu"; echo "STT_COMPUTE_TYPE=int8"
    echo "SPEECH_STT_CPU_THREADS=$(( CPUS > 8 ? 8 : CPUS ))"; echo "CLONE_CPU_THREADS=$(( CPUS > 8 ? 8 : CPUS ))"
    [ "$CPUS" -ge 8 ] && echo "SPEECH_STT_MODEL=large-v3-turbo" || echo "SPEECH_STT_MODEL=small"
  fi
  [ "$CLONE" = "on" ] && echo "SPEECH_CLONE_URL=http://clone:8100" || echo "SPEECH_CLONE_URL="
} >> .env

if [ ! -f console.env ]; then
  # Your settings: agent name, voice, language, LLM. Edit and run install.sh again (or: docker compose up -d).
  # Database, speech URL/key, passwords and tokens come from .env and are set by compose.yaml.
  grep -vE '^(DATABASE_URL|SPEECH_SERVICE_URL|SPEECH_API_KEY|CONSOLE_PASSWORD|PATCHBAY_WEBHOOK_SECRET|GATEWAY_TOKEN|CONSOLE_URL|GATEWAY_PORT|AUDIOSOCKET_PORT)=' \
    ../../MMA-Build-In-Agent/.env.example > console.env
fi
umask 022

cat > Caddyfile <<EOF
{
	${EMAIL:+email $EMAIL}
}
$DOMAIN {
	encode zstd gzip
	# phone audio from the dialer / carrier (Media Streams over WebSocket), token-protected by the gateway
	@gateway path /media /media/* /prepare
	reverse_proxy @gateway gateway:8090
	reverse_proxy console:3000 {
		flush_interval -1
	}
	header {
		Strict-Transport-Security "max-age=31536000"
		X-Content-Type-Options nosniff
		Referrer-Policy strict-origin-when-cross-origin
		-Server
	}
}
EOF

# AudioSocket port 9092: Docker-published ports bypass ufw, so access is controlled by the AWS security
# group (launch-ec2.sh opens 9092 to --dialer-ip only). Do not open 9092 to 0.0.0.0/0.

# ---------------------------------------------------------------- 4. build and start
FILES=(-f compose.yaml)
[ "$GPU" = "yes" ] && FILES+=(-f compose.gpu.yaml)
PROFILES=()
[ "$CLONE" = "on" ] && PROFILES+=(--profile clone)
DC=(docker compose "${FILES[@]}" "${PROFILES[@]}")

log "Building images (first run takes 10-20 minutes)"
"${DC[@]}" build --pull
log "Starting services"
"${DC[@]}" up -d --remove-orphans

log "Waiting for the console"
for _ in $(seq 1 90); do
  if curl -fsSk -m 5 -o /dev/null --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/api/health" 2>/dev/null; then OK=1; break; fi
  sleep 5
done
"${DC[@]}" ps

# ---------------------------------------------------------------- 5. backups and helper
mkdir -p /var/backups/mma
cat > /etc/cron.daily/mma-db-backup <<EOF
#!/bin/sh
# nightly database dump, 14 days kept
cd $DIR/deploy/aws && docker compose exec -T postgres pg_dump -U mma mma | gzip > /var/backups/mma/mma-\$(date +%F).sql.gz
find /var/backups/mma -name 'mma-*.sql.gz' -mtime +14 -delete
EOF
chmod 755 /etc/cron.daily/mma-db-backup
cat > /usr/local/bin/mma <<EOF
#!/bin/sh
# shortcut: mma ps | mma logs -f console | mma restart gateway | mma update
cd $DIR/deploy/aws || exit 1
if [ "\$1" = "update" ]; then shift; exec bash install.sh --domain "$DOMAIN" ${EMAIL:+--email "$EMAIL"} --branch "$BRANCH" $([ "$CLONE" = off ] && echo --no-clone) ${DIALER_IP:+--dialer-ip "$DIALER_IP"} "\$@"; fi
exec ${DC[*]} "\$@"
EOF
chmod 755 /usr/local/bin/mma

PASS=$(grep '^CONSOLE_PASSWORD=' .env | cut -d= -f2)
GTOK=$(grep '^GATEWAY_TOKEN=' .env | cut -d= -f2)
cat <<EOF

────────────────────────────────────────────────────────────────────
 MMA Voice Agent platform ${OK:+is up}${OK:-started (the console may still be warming up: run  mma ps)}

 Console        https://$DOMAIN/
 Password       $PASS            (any user name)
 Media Streams  wss://$DOMAIN/media?token=$GTOK
 AudioSocket    $DOMAIN:9092      (Asterisk: AudioSocket(\${UUID},$DOMAIN:9092))
 Voice cloning  $CLONE   ·   GPU: $GPU

 Secrets        $DIR/deploy/aws/.env        (keep private)
 Settings       $DIR/deploy/aws/console.env (agent name, voice, LLM; then: mma up -d)
 Commands       mma ps | mma logs -f console | mma update
 Your voice     bash $DIR/deploy/aws/register-voice.sh recording.mp3 "Your Name"
────────────────────────────────────────────────────────────────────
EOF
