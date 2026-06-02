#!/usr/bin/env bash
# Boots a local atproto PDS for edgeBox development on http://localhost:2583.
# Generates ephemeral secrets into deploy/dev-pds/.env on first run.
#
# Requirements: Docker + docker compose.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$HERE/.env"

if [ ! -f "$ENV_FILE" ]; then
  echo "[dev-pds] generating ephemeral secrets -> $ENV_FILE"
  JWT_SECRET=$(openssl rand -hex 32)
  ADMIN_PASSWORD=$(openssl rand -hex 16)
  # K-256 private key (32 bytes hex). Ephemeral; dev-only.
  PLC_KEY=$(openssl rand -hex 32)

  cat > "$ENV_FILE" <<EOF
# Ephemeral dev secrets. Regenerate by deleting this file and re-running up.sh.
PDS_JWT_SECRET=$JWT_SECRET
PDS_ADMIN_PASSWORD=$ADMIN_PASSWORD
PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX=$PLC_KEY
EOF
fi

echo "[dev-pds] starting PDS..."
docker compose -f "$HERE/docker-compose.yml" --env-file "$ENV_FILE" up -d

echo ""
echo "[dev-pds] PDS available at http://localhost:2583"
echo "[dev-pds] admin password:"
grep '^PDS_ADMIN_PASSWORD=' "$ENV_FILE" | cut -d= -f2
echo ""
echo "Next:  node scripts/seed_dev_pds.js"
