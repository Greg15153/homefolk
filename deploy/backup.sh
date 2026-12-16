#!/bin/sh
set -eu

timestamp=$(date -u +%Y%m%dT%H%M%SZ)
destination="/backups/household-${timestamp}.dump"
temporary="${destination}.partial"
trap 'rm -f "$temporary"' EXIT

pg_dump \
  --format=custom \
  --no-owner \
  --no-acl \
  --file="$temporary"

chmod 0600 "$temporary"
chown "$BACKUP_UID:$BACKUP_GID" "$temporary"
mv "$temporary" "$destination"

find /backups -maxdepth 1 -type f -name 'household-*.dump' \
  -mtime "+${BACKUP_RETENTION_DAYS}" -delete

printf 'Created database backup: %s\n' "$destination"
