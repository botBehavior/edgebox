#!/usr/bin/env bash
# Bootstrap a fresh Ubuntu/Debian server for linkBox.
# Run as root on the Hetzner CAX11.

set -euo pipefail

echo "=== Updating system ==="
apt-get update && apt-get upgrade -y

echo "=== Installing Node.js 20 ==="
curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
apt-get install -y nodejs

echo "=== Installing build tools ==="
apt-get install -y git curl build-essential pkg-config

echo "=== Installing binaryen (wasm-opt) ==="
apt-get install -y binaryen

echo "=== Creating linkbox user ==="
id linkbox &>/dev/null || useradd -r -m -s /bin/bash linkbox

echo "=== Installing Rust (as linkbox user) ==="
su - linkbox -c 'curl --proto "=https" --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y'
su - linkbox -c 'source ~/.cargo/env && rustup target add wasm32-unknown-unknown'

echo "=== Installing Caddy ==="
apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list
apt-get update
apt-get install -y caddy

echo "=== Setup complete ==="
echo "Next steps:"
echo "  1. Clone repo:  su - linkbox -c 'git clone <repo-url> /opt/linkbox'"
echo "  2. Seed data:   su - linkbox -c 'bash /opt/linkbox/scripts/seed.sh'"
echo "  3. Edit Caddyfile: /etc/caddy/Caddyfile"
echo "  4. Copy service: cp /opt/linkbox/deploy/linkbox.service /etc/systemd/system/"
echo "  5. Set invite code in /etc/systemd/system/linkbox.service"
echo "  6. systemctl daemon-reload && systemctl enable --now linkbox caddy"
