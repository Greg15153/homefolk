#!/bin/sh
# Restore the portal database from a backup file (default location: ./data/backups).
# Usage: ./restore.sh data/backups/household-YYYYMMDDTHHMMSSZ.db
set -eu

cd "$(dirname "$0")"

if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
  echo "Usage: $0 path/to/household-backup.db" >&2
  exit 2
fi

backup=$(realpath "$1")
data=$(realpath data)
case "$backup" in
  "$data"/*) relative="${backup#"$data"/}" ;;
  *) mkdir -p data/restore && cp "$backup" data/restore/incoming.db && relative="restore/incoming.db" ;;
esac

docker compose stop app
docker compose run --rm --no-deps -T app \
  node --disable-warning=ExperimentalWarning dist/cli.js restore "/data/$relative"
docker compose start app
