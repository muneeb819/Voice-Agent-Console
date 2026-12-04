#!/usr/bin/env bash
# Create the AWS server for the MMA Voice Agent platform and install everything on it.
# Run from AWS CloudShell (nothing to install) or any machine with the AWS CLI v2 signed in.
#
#   bash launch-ec2.sh                                   # CPU server in us-east-1, HTTPS on <ip>.sslip.io
#   bash launch-ec2.sh --domain agent.example.com --email you@example.com --dialer-ip 198.51.100.7
#   bash launch-ec2.sh --gpu                             # GPU server: live cloned voice, fastest speech
#
# Creates: an SSH key pair (saved as ./<name>.pem), a security group, one EC2 instance with a
# 100 GB encrypted disk, and an Elastic IP (fixed public address). Then the server installs
# itself (deploy/aws/install.sh); follow it with the command printed at the end.
set -euo pipefail

NAME="mma-voice"
REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-us-east-1}}"
TYPE=""
GPU="no"
DISK=100
DOMAIN=""
EMAIL=""
DIALER_IP=""
SSH_CIDR=""
BRANCH="main"
CLONE_FLAG=""
DRY=""

usage() { sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; cat <<'USAGE'

Options
  --region <r>          AWS region (default us-east-1; pick the one closest to your dialer/carrier)
  --name <n>            Name for the server, key pair and security group (default mma-voice)
  --type <t>            Instance type (default m7i.2xlarge: 8 vCPU, 32 GB; with --gpu: g5.xlarge)
  --gpu                 NVIDIA GPU server (A10G) with drivers preinstalled
  --disk <GB>           Disk size (default 100)
  --domain <name>       Your DNS name; after launch point its A record at the printed IP
  --email <address>     Let's Encrypt contact
  --dialer-ip <ip>      Your VICIdial/Asterisk server: the only address allowed on AudioSocket port 9092
  --ssh-cidr <cidr>     Who may SSH in (default: your current public IP /32)
  --no-clone            Skip the voice-cloning worker
  --branch <b>          Git branch (default main)
  --dry-run             Print what would be created, change nothing
USAGE
}

while [ $# -gt 0 ]; do
  case "$1" in
    --region) REGION="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    --type) TYPE="$2"; shift 2 ;;
    --gpu) GPU="yes"; shift ;;
    --disk) DISK="$2"; shift 2 ;;
    --domain) DOMAIN="$2"; shift 2 ;;
    --email) EMAIL="$2"; shift 2 ;;
    --dialer-ip) DIALER_IP="$2"; shift 2 ;;
    --ssh-cidr) SSH_CIDR="$2"; shift 2 ;;
    --no-clone) CLONE_FLAG="--no-clone"; shift ;;
    --branch) BRANCH="$2"; shift 2 ;;
    --dry-run) DRY="yes"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 2 ;;
  esac
done

log() { printf '\n\033[1;33m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }
aws_() { aws --region "$REGION" --output text "$@"; }

command -v aws >/dev/null || die "AWS CLI not found. Easiest: open AWS CloudShell in the console and run this there."
[ -n "$TYPE" ] || { [ "$GPU" = yes ] && TYPE="g5.xlarge" || TYPE="m7i.2xlarge"; }
[ -n "$SSH_CIDR" ] || SSH_CIDR="$(curl -fsS -m 5 https://checkip.amazonaws.com | tr -d '[:space:]')/32"

log "Checking AWS access"
ACCOUNT=$(aws_ sts get-caller-identity --query Account) || die "not signed in to AWS (aws configure / CloudShell)"
if [ "$GPU" = yes ]; then
  AMI_PARAM=/aws/service/deeplearning/ami/x86_64/base-oss-nvidia-driver-gpu-ubuntu-22.04/latest/ami-id
else
  AMI_PARAM=/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id
fi
AMI=$(aws_ ssm get-parameter --name "$AMI_PARAM" --query Parameter.Value)
VPC=$(aws_ ec2 describe-vpcs --filters Name=isDefault,Values=true --query 'Vpcs[0].VpcId')
[ "$VPC" != "None" ] || die "no default VPC in $REGION; create one (VPC console → Actions → Create default VPC)"

cat <<EOF
 Account   $ACCOUNT    Region $REGION
 Server    $NAME  ($TYPE, ${DISK} GB, $( [ "$GPU" = yes ] && echo "GPU, NVIDIA drivers" || echo "CPU, Ubuntu 24.04"))  AMI $AMI
 SSH from  $SSH_CIDR
 Web       80, 443 open to everyone (HTTPS console + phone audio)
 Dialer    9092 $( [ -n "$DIALER_IP" ] && echo "open to $DIALER_IP only" || echo "closed (add later with --dialer-ip, or in the security group)")
 Address   ${DOMAIN:-<elastic-ip>.sslip.io}
EOF
[ -z "$DRY" ] || { echo; echo "(dry run: nothing created)"; exit 0; }

log "Key pair"
KEYFILE="./$NAME.pem"
if aws_ ec2 describe-key-pairs --key-names "$NAME" >/dev/null 2>&1; then
  [ -f "$KEYFILE" ] || echo "Key pair '$NAME' already exists in AWS; using it (its .pem is not in this folder)."
else
  aws_ ec2 create-key-pair --key-name "$NAME" --key-type ed25519 --query KeyMaterial > "$KEYFILE"
  chmod 400 "$KEYFILE"
  echo "Saved $KEYFILE  (download it from CloudShell: Actions → Download file; keep it safe)"
fi

log "Security group"
SG=$(aws_ ec2 describe-security-groups --filters Name=group-name,Values="$NAME" Name=vpc-id,Values="$VPC" --query 'SecurityGroups[0].GroupId')
if [ "$SG" = "None" ]; then
  SG=$(aws_ ec2 create-security-group --group-name "$NAME" --description "MMA voice agent platform" --vpc-id "$VPC" --query GroupId)
fi
allow() { aws_ ec2 authorize-security-group-ingress --group-id "$SG" --protocol tcp --port "$1" --cidr "$2" >/dev/null 2>&1 || true; }
allow 22 "$SSH_CIDR"
allow 80 0.0.0.0/0
allow 443 0.0.0.0/0
[ -z "$DIALER_IP" ] || allow 9092 "${DIALER_IP%/*}/32"

log "Elastic IP"
ALLOC=$(aws_ ec2 allocate-address --domain vpc --tag-specifications "ResourceType=elastic-ip,Tags=[{Key=Name,Value=$NAME}]" --query AllocationId)
EIP=$(aws_ ec2 describe-addresses --allocation-ids "$ALLOC" --query 'Addresses[0].PublicIp')
echo "$EIP"

ARGS="--branch $BRANCH --public-ip $EIP $CLONE_FLAG"
[ -z "$DOMAIN" ] || ARGS="$ARGS --domain $DOMAIN"
[ -z "$EMAIL" ] || ARGS="$ARGS --email $EMAIL"
[ -z "$DIALER_IP" ] || ARGS="$ARGS --dialer-ip ${DIALER_IP%/*}"
USERDATA=$(cat <<EOF
#!/bin/bash
exec > /var/log/mma-install.log 2>&1
apt-get update -qq && apt-get install -y -qq git
git clone -q --branch $BRANCH https://github.com/muneeb819/Voice-Agent-Console.git /opt/mma
bash /opt/mma/deploy/aws/install.sh $ARGS
EOF
)

log "Launching the server"
IID=$(aws_ ec2 run-instances --image-id "$AMI" --instance-type "$TYPE" --key-name "$NAME" \
  --security-group-ids "$SG" \
  --block-device-mappings "DeviceName=/dev/sda1,Ebs={VolumeSize=$DISK,VolumeType=gp3,Encrypted=true,DeleteOnTermination=true}" \
  --metadata-options HttpTokens=required,HttpEndpoint=enabled \
  --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=$NAME}]" "ResourceType=volume,Tags=[{Key=Name,Value=$NAME}]" \
  --user-data "$USERDATA" --query 'Instances[0].InstanceId')
echo "$IID"
aws_ ec2 wait instance-running --instance-ids "$IID"
aws_ ec2 associate-address --instance-id "$IID" --allocation-id "$ALLOC" >/dev/null

HOST="${DOMAIN:-${EIP//./-}.sslip.io}"
cat <<EOF

────────────────────────────────────────────────────────────────────
 Server $IID is running at $EIP. It is installing itself now (15-25 minutes).
$( [ -n "$DOMAIN" ] && echo " → Now create a DNS A record:  $DOMAIN  →  $EIP" )

 Watch the install:   ssh -i $KEYFILE ubuntu@$EIP 'sudo tail -f /var/log/mma-install.log'
 When it finishes, the log ends with the console address and password:
                      https://$HOST/
 Later updates:       ssh -i $KEYFILE ubuntu@$EIP 'sudo mma update'
 Stop paying:         aws ec2 terminate-instances --region $REGION --instance-ids $IID
                      aws ec2 release-address --region $REGION --allocation-id $ALLOC
────────────────────────────────────────────────────────────────────
EOF
