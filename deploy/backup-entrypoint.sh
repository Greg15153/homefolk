#!/bin/sh
set -eu

: "${POSTGRES_HOST:=postgres}"
: "${POSTGRES_PORT:=5432}"
: "${BACKUP_SCHEDULE:=0 2 * * *}"
: "${BACKUP_RETENTION_DAYS:=14}"
: "${BACKUP_UID:=1000}"
: "${BACKUP_GID:=1000}"

case "$BACKUP_RETENTION_DAYS" in
  ''|*[!0-9]*) echo "BACKUP_RETENTION_DAYS must be a positive integer." >&2; exit 1 ;;
esac
if [ "$BACKUP_RETENTION_DAYS" -lt 1 ]; then
  echo "BACKUP_RETENTION_DAYS must be a positive integer." >&2
  exit 1
fi

case "$BACKUP_UID" in
  ''|*[!0-9]*) echo "BACKUP_UID must be a non-negative integer." >&2; exit 1 ;;
esac
case "$BACKUP_GID" in
  ''|*[!0-9]*) echo "BACKUP_GID must be a non-negative integer." >&2; exit 1 ;;
esac

mkdir -p /backups
chown "$BACKUP_UID:$BACKUP_GID" /backups
chmod 0750 /backups

attempt=0
until pg_isready -h "$POSTGRES_HOST" -p "$POSTGRES_PORT" -U "$POSTGRES_USER" -d "$POSTGRES_DB"; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 60 ]; then
    echo "PostgreSQL did not become ready for backups." >&2
    exit 1
  fi
  sleep 2
done

export PGHOST="$POSTGRES_HOST"
export PGPORT="$POSTGRES_PORT"
export PGDATABASE="$POSTGRES_DB"
export PGUSER="$POSTGRES_USER"
export PGPASSWORD="$POSTGRES_PASSWORD"
export BACKUP_RETENTION_DAYS BACKUP_UID BACKUP_GID

{
  printf 'PGHOST=%s\n' "$POSTGRES_HOST"
  printf 'PGPORT=%s\n' "$POSTGRES_PORT"
  printf 'PGDATABASE=%s\n' "$POSTGRES_DB"
  printf 'PGUSER=%s\n' "$POSTGRES_USER"
  printf 'PGPASSWORD=%s\n' "$POSTGRES_PASSWORD"
  printf 'BACKUP_RETENTION_DAYS=%s\n' "$BACKUP_RETENTION_DAYS"
  printf 'BACKUP_UID=%s\n' "$BACKUP_UID"
  printf 'BACKUP_GID=%s\n' "$BACKUP_GID"
  printf '%s /usr/local/bin/backup.sh >> /proc/1/fd/1 2>&1\n' "$BACKUP_SCHEDULE"
} > /etc/crontabs/root

/usr/local/bin/backup.sh
exec crond -f -l 2
