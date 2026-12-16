#!/bin/sh
# One-step installer for the Household Portal bundle: loads the bundled Docker images,
# creates .env on first run, and starts the portal.
set -eu

cd "$(dirname "$0")"

command -v docker >/dev/null 2>&1 || { echo "Docker Engine with the Compose plugin is required." >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "The Docker Compose plugin is required." >&2; exit 1; }

images=$(ls household-portal-images-*.tar.gz 2>/dev/null | head -n 1 || true)
if [ -n "$images" ]; then
  echo "Loading Docker images from $images ..."
  docker load -i "$images"
fi

if [ ! -f .env ]; then
  cp .env.example .env
  chmod 600 .env
  setup_code=$(openssl rand -hex 32 2>/dev/null || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
  sed -i \
    -e "s|^HOUSEHOLD_SETUP_CODE=.*|HOUSEHOLD_SETUP_CODE=${setup_code}|" \
    -e "s|^PORTAL_UID=.*|PORTAL_UID=$(id -u)|" \
    -e "s|^PORTAL_GID=.*|PORTAL_GID=$(id -g)|" \
    .env
  echo "Created .env with a generated setup code."
fi

mkdir -p data

missing=""
for key in PUBLIC_BASE_URL OIDC_CLIENT_ID OIDC_CLIENT_SECRET; do
  value=$(sed -n "s/^${key}=//p" .env | head -n 1)
  case "$value" in
    ''|*example.com*) missing="$missing $key" ;;
  esac
done
if [ -n "$missing" ]; then
  echo "Edit .env and set:$missing" >&2
  echo "Then run ./install.sh again." >&2
  exit 2
fi

docker compose up -d --remove-orphans
docker compose ps
echo "Portal started. Setup code (first sign-in only): $(sed -n 's/^HOUSEHOLD_SETUP_CODE=//p' .env)"
