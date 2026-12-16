# Linux deployment

This bundle runs the portal, its PostgreSQL database, and a scheduled database-backup service with Docker Compose. Google handles sign-in directly.

## Requirements

- Docker Engine with the Docker Compose plugin
- A Google OAuth web client
- A DNS name and HTTPS reverse proxy on the server

The Compose file binds the portal to `127.0.0.1:8080` by default. Configure your HTTPS reverse proxy to forward the portal domain to `http://127.0.0.1:8080`. Do not expose the portal over plain HTTP: production session cookies are Secure.

## Configure Google sign-in

1. In Google Cloud Console, configure the OAuth consent screen and create an OAuth client ID for a **Web application**.
2. Set its authorized redirect URI to exactly `https://<your-portal-domain>/auth/callback`.
3. Copy `.env.example` to `.env` and set `PUBLIC_BASE_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, and `OIDC_REDIRECT_URI` to match. The default issuer is `https://accounts.google.com`.
4. Generate new secrets for `POSTGRES_PASSWORD` and `HOUSEHOLD_SETUP_CODE`:

   ```sh
   openssl rand -hex 32
   ```

   Use one generated value for each variable. Keep `.env` private:

   ```sh
   chmod 600 .env
   ```

The setup code is required to create the first household owner. Sign in with Google, then enter the code and household name. After the household has been created, the code cannot be used to claim it again.

## Start the portal

From the extracted bundle directory:

```sh
docker compose up -d --build
docker compose ps
docker compose logs -f api
```

The API applies database migrations at startup. PostgreSQL data is stored in the Compose-managed `postgres-data` volume. `docker compose down` stops and removes the containers but keeps that volume. **Do not use `docker compose down -v`** unless you intentionally want to erase the database.

## Backups and restore

The backup service creates an initial dump when it starts, then runs nightly at `02:00 UTC` by default. Compressed PostgreSQL custom-format dumps are written to `./backups`, with 14 days retained. Set `BACKUP_SCHEDULE` (standard five-field cron syntax) or `BACKUP_RETENTION_DAYS` in `.env` to change this. Set `BACKUP_UID` and `BACKUP_GID` to the Linux user/group IDs that should own the backup files; the defaults are `1000`.

Backups stay on this server. Copy `./backups` to separate storage for off-site protection. Dumps contain household data and should be kept private.

To restore a dump, stop the API so it cannot write during the restore, then run:

```sh
docker compose stop api
./deploy/restore.sh ./backups/household-YYYYMMDDTHHMMSSZ.dump
docker compose start api
```

The restore replaces the current database contents. Keep a copy of the current backup before restoring.

## Updating

After replacing the application files with a newer bundle, rebuild and restart:

```sh
docker compose up -d --build
```

Database migrations run automatically. Keep the PostgreSQL image on the same major version when updating the bundle; PostgreSQL major upgrades require a separate data-upgrade procedure.
