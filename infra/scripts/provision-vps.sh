#!/usr/bin/env bash
# One-time hardening + Docker install for a fresh Ubuntu 24.04 VPS (§13, §14).
# Run as root:  DEPLOY_USER=deploy SSH_PUBKEY="ssh-ed25519 AAAA..." bash provision-vps.sh
#
# What it does:
#  - creates a sudo deploy user with your SSH key; disables root login and password auth
#  - ufw: only 22, 80, 443 open; fail2ban for sshd
#  - unattended security upgrades, 2 GB swap, Docker Engine + compose plugin
#  - installs a nightly backup cron (02:30) for infra/scripts/backup.sh
set -euo pipefail

DEPLOY_USER="${DEPLOY_USER:-deploy}"
APP_DIR="${APP_DIR:-/opt/p3-frontdesk}"
: "${SSH_PUBKEY:?Set SSH_PUBKEY to the public key that should be able to log in}"

if [[ $EUID -ne 0 ]]; then echo "Run as root"; exit 1; fi
export DEBIAN_FRONTEND=noninteractive

apt-get update
apt-get -y upgrade
apt-get install -y ca-certificates curl gnupg ufw fail2ban unattended-upgrades git

# ── Deploy user + SSH ──
if ! id "$DEPLOY_USER" &>/dev/null; then
  adduser --disabled-password --gecos "" "$DEPLOY_USER"
  usermod -aG sudo "$DEPLOY_USER"
  echo "$DEPLOY_USER ALL=(ALL) NOPASSWD:ALL" > "/etc/sudoers.d/90-$DEPLOY_USER"
fi
install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "/home/$DEPLOY_USER/.ssh"
grep -qxF "$SSH_PUBKEY" "/home/$DEPLOY_USER/.ssh/authorized_keys" 2>/dev/null || echo "$SSH_PUBKEY" >> "/home/$DEPLOY_USER/.ssh/authorized_keys"
chown "$DEPLOY_USER:$DEPLOY_USER" "/home/$DEPLOY_USER/.ssh/authorized_keys"
chmod 600 "/home/$DEPLOY_USER/.ssh/authorized_keys"

cat > /etc/ssh/sshd_config.d/99-p3-hardening.conf <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
EOF
systemctl reload ssh

# ── Firewall + fail2ban ──
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

cat > /etc/fail2ban/jail.d/sshd.local <<'EOF'
[sshd]
enabled = true
maxretry = 5
bantime = 1h
EOF
systemctl enable --now fail2ban

# ── Automatic security updates ──
dpkg-reconfigure -f noninteractive unattended-upgrades

# ── Swap (helps Next.js builds and bursts on an 8 GB box) ──
if ! grep -q /swapfile <<< "$(swapon --show)"; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

# ── Docker Engine ──
if ! command -v docker &>/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
usermod -aG docker "$DEPLOY_USER"
# Docker publishes ports past ufw; only nginx publishes any (80/443), Postgres/Redis publish none.

# ── App directory + backup cron ──
install -d -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$APP_DIR"
cat > /etc/cron.d/p3-backup <<EOF
30 2 * * * $DEPLOY_USER cd $APP_DIR && bash infra/scripts/backup.sh >> /var/log/p3-backup.log 2>&1
EOF
touch /var/log/p3-backup.log && chown "$DEPLOY_USER" /var/log/p3-backup.log

echo
echo "Done. Next, as $DEPLOY_USER:"
echo "  1. git clone <repo> $APP_DIR && cd $APP_DIR"
echo "  2. node infra/scripts/init-env.mjs   (or copy .env.example → .env) and fill in production values"
echo "  3. bash infra/scripts/init-letsencrypt.sh"
echo "  4. bash infra/scripts/deploy.sh"
