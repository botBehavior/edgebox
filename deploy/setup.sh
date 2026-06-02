#!/usr/bin/env bash
# Bootstrap a fresh Ubuntu/Debian server for edgeBox.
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

echo "=== Creating edgebox user ==="
id edgebox &>/dev/null || useradd -r -m -s /bin/bash edgebox

echo "=== Installing Rust (as edgebox user) ==="
su - edgebox -c 'curl --proto "=https" --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y'
su - edgebox -c 'source ~/.cargo/env && rustup target add wasm32-unknown-unknown'

echo "=== Installing Caddy ==="
apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list
apt-get update
apt-get install -y caddy

echo "=== Setup complete ==="
echo "Next steps:"
echo "  1. Clone repo:  su - edgebox -c 'git clone <repo-url> /opt/edgebox'"
echo "  2. Seed data:   su - edgebox -c 'bash /opt/edgebox/scripts/seed.sh'"
echo "  3. Edit Caddyfile: /etc/caddy/Caddyfile"
echo "  4. Copy service: cp /opt/edgebox/deploy/edgebox.service /etc/systemd/system/"
echo "  5. Set invite code in /etc/systemd/system/edgebox.service"
echo "  6. systemctl daemon-reload && systemctl enable --now edgebox caddy"
