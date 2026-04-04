#!/usr/bin/env bash
# Seed the data directory with required structure and system defaults.
# Run once on a fresh deployment, or after cloning the repo.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
DATA_DIR="${DATA_DIR:-$ROOT_DIR/data}"

echo "Seeding data directory: $DATA_DIR"

# Create required directories
mkdir -p "$DATA_DIR/users"
mkdir -p "$DATA_DIR/profiles"
mkdir -p "$DATA_DIR/subscriptions"
mkdir -p "$DATA_DIR/layouts"
mkdir -p "$DATA_DIR/boxes"
mkdir -p "$DATA_DIR/marketplace/actors"

# Copy system boxes from repo if not already present
REPO_BOXES="$ROOT_DIR/data/boxes"

for f in default.wasm _dslbox.wasm _feedbox.wasm _marketplacebox.wasm; do
  if [ ! -f "$DATA_DIR/boxes/$f" ] && [ -f "$REPO_BOXES/$f" ]; then
    cp "$REPO_BOXES/$f" "$DATA_DIR/boxes/$f"
    echo "  Copied $f"
  fi
done

# Copy dist bundle (system actor seeder)
if [ ! -d "$DATA_DIR/boxes/dist" ] && [ -d "$REPO_BOXES/dist" ]; then
  cp -r "$REPO_BOXES/dist" "$DATA_DIR/boxes/dist"
  echo "  Copied dist bundle"
fi

# Copy shared actors
if [ ! -d "$DATA_DIR/boxes/_shared" ] && [ -d "$REPO_BOXES/_shared" ]; then
  cp -r "$REPO_BOXES/_shared" "$DATA_DIR/boxes/_shared"
  echo "  Copied _shared actors"
fi

if [ ! -d "$DATA_DIR/boxes/_feedbox_actors" ] && [ -d "$REPO_BOXES/_feedbox_actors" ]; then
  cp -r "$REPO_BOXES/_feedbox_actors" "$DATA_DIR/boxes/_feedbox_actors"
  echo "  Copied _feedbox_actors"
fi

# Initialize empty marketplace catalog if missing
if [ ! -f "$DATA_DIR/marketplace/_catalog.json" ]; then
  echo '{"items":[]}' > "$DATA_DIR/marketplace/_catalog.json"
  echo "  Created empty marketplace catalog"
fi

# Create dist user account (system actor seeder)
DIST_PASS="${DIST_PASSWORD:-dist}"
DIST_HASH=$(printf '%s' "$DIST_PASS" | sha256sum | cut -d' ' -f1)

if [ ! -f "$DATA_DIR/users/dist.json" ]; then
  cat > "$DATA_DIR/users/dist.json" <<DISTUSER
{"username":"dist","passwordHash":"$DIST_HASH","createdAt":"$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"}
DISTUSER
  echo "  Created dist user (password: $DIST_PASS)"
fi

if [ ! -f "$DATA_DIR/profiles/dist.json" ]; then
  cat > "$DATA_DIR/profiles/dist.json" <<DISTPROFILE
{"username":"dist","displayName":"dist","bio":"System actor distribution","avatarUrl":"","posts":[],"links":[]}
DISTPROFILE
  echo "  Created dist profile"
fi

if [ ! -f "$DATA_DIR/subscriptions/dist.json" ]; then
  echo '["dist"]' > "$DATA_DIR/subscriptions/dist.json"
  echo "  Created dist subscriptions"
fi

echo "Seed complete."
