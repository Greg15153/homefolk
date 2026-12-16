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
  zone=$(timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || true)
  [ -n "$zone" ] || zone=UTC
  sed -i \
    -e "s|^HOUSEHOLD_TIME_ZONE=.*|HOUSEHOLD_TIME_ZONE=${zone}|" \
    -e "s|^PORTAL_UID=.*|PORTAL_UID=$(id -u)|" \
    -e "s|^PORTAL_GID=.*|PORTAL_GID=$(id -g)|" \
    .env
  echo "Created .env (time zone: ${zone})."
fi

mkdir -p data

value() {
  sed -n "s/^$1=//p" .env | head -n 1
}

if [ "$(value AUTH_MODE)" = "oidc" ]; then
  missing=""
  for key in PUBLIC_BASE_URL OIDC_CLIENT_ID OIDC_CLIENT_SECRET HOUSEHOLD_SETUP_CODE; do
    [ -n "$(value "$key")" ] || missing="$missing $key"
  done
  if [ -n "$missing" ]; then
    echo "AUTH_MODE=oidc needs these set in .env:$missing" >&2
    exit 2
  fi
fi

docker compose up -d --remove-orphans
docker compose ps

port=$(value PORTAL_PORT)
host=$(hostname -I 2>/dev/null | awk '{print $1}')
echo
echo "Portal started. Open http://${host:-<this-server>}:${port:-8080} from any device on your network."
