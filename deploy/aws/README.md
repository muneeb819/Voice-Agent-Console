# Deploy on AWS

Everything runs on one EC2 server with Docker: Postgres, the MMA speech engines (and voice cloning), the
MMA Voice Agent Console, the media gateway, and Caddy for HTTPS (free Let's Encrypt certificate).

```
Internet ─443─▶ Caddy ─┬─▶ console   (MMA Voice Agent Console)
                       └─▶ gateway   (/media: Media Streams WebSocket)
Dialer   ─9092─▶ gateway (Asterisk AudioSocket, open to your dialer IP only)
console, gateway ─▶ speech (STT + TTS) ─▶ clone      ·      console ─▶ postgres
```

## 1. Launch (from AWS CloudShell)

Open the AWS console, pick your region, click the CloudShell icon, then:

```bash
git clone https://github.com/muneeb819/Voice-Agent-Console.git && cd Voice-Agent-Console/deploy/aws
bash launch-ec2.sh --dialer-ip <your-vicidial-ip>
# with your own domain:   --domain agent.example.com --email you@example.com
# with a GPU (live cloned voice, fastest speech):   --gpu
```

It prints the server's fixed IP and the command to follow the install (15–25 minutes). The log ends with
the console address and password. Download the saved `.pem` key from CloudShell (Actions → Download file).

| Size | Instance | Good for |
|---|---|---|
| default | m7i.2xlarge, 8 vCPU, 32 GB | stock voices live; cloned voice for pre-rendered lines |
| `--gpu` | g5.xlarge, A10G GPU, 16 GB | cloned voice live, large-v3-turbo speech recognition |

Check the EC2 pricing page for your region before launching; a new account may need a vCPU quota
increase for G instances (Service Quotas → EC2 → "Running On-Demand G and VT instances").

## 2. Already have a server?

On any Ubuntu 22.04/24.04 machine (ports 80 and 443 open):

```bash
sudo apt-get update && sudo apt-get install -y git
sudo git clone https://github.com/muneeb819/Voice-Agent-Console.git /opt/mma
sudo bash /opt/mma/deploy/aws/install.sh --domain agent.example.com --email you@example.com
```

## 3. After install

| Task | Command (on the server) |
|---|---|
| Status / logs | `sudo mma ps` · `sudo mma logs -f console` |
| Update to the latest `main` | `sudo mma update` |
| Change agent name, voice, LLM | edit `/opt/mma/deploy/aws/console.env`, then `sudo mma up -d` |
| Register your cloned voice | `sudo bash /opt/mma/deploy/aws/register-voice.sh recording.mp3 "Your Full Name"` |
| Backups | nightly to `/var/backups/mma/` (14 days kept) |

Secrets (database, speech key, console password, gateway token) are generated once into
`/opt/mma/deploy/aws/.env` (root only) and never change on updates.

**Dialer hookup.** Asterisk AudioSocket: `AudioSocket(${UUID},<server>:9092)`. Twilio-style Media Streams:
`wss://<server>/media?token=<GATEWAY_TOKEN>`. Port 9092 is only open to the `--dialer-ip` you gave; to change it,
edit the `mma-voice` security group.
