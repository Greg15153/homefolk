# Household Portal — Linux deployment

One self-contained tarball: the portal image (API + web app + SQLite), an optional Caddy HTTPS proxy image, and `compose.yaml`. The server does not need internet access except to reach Google for sign-in (and Let's Encrypt if you use the bundled Caddy with a public domain).

## Requirements

- Docker Engine with the Compose plugin
- A Google OAuth client (type **Web application**)
- A DNS name served over **HTTPS** (session cookies are Secure). Either bring your own reverse proxy, or use the bundled Caddy.

## Install

```sh
tar -xzf household-portal-<version>.tar.gz
cd household-portal-<version>
./install.sh          # loads the images, creates .env with a generated setup code
nano .env             # PUBLIC_BASE_URL, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET (+ time zone)
./install.sh          # starts the portal
```

Google Cloud Console: create an OAuth client ID for a **Web application** and register the redirect URI exactly as `https://<your-domain>/auth/callback`.

Open `PUBLIC_BASE_URL`, choose **Get started**, sign in with Google, then enter the setup code from `.env` and a household name. That account becomes the owner. The setup code stops working once the household exists. Owners invite other members from the **Members** page.

### HTTPS

- **Your own proxy** (nginx, Traefik, Tailscale Serve, …): forward your domain to `http://127.0.0.1:8080` (`PORTAL_PORT`). Keep WebSocket/SSE buffering off for `/api/events`.
- **Bundled Caddy**: in `.env` set `COMPOSE_PROFILES=tls` and `PORTAL_DOMAIN=home.example.com`, then `docker compose up -d`. Ports 80/443 must reach this machine. For a LAN-only name without public DNS use `CADDY_TLS=internal` (Caddy's private CA; install its root certificate on your devices).

## Reminders and outbound access

Reminders use Web Push. The container must be able to make outbound HTTPS requests to the browser push services (for example `fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.push.apple.com`); nothing needs to be opened inbound beyond your normal HTTPS port. Members turn reminders on from their Profile page. The server generates its push (VAPID) keys on first start and stores them in the database, so they are included in backups. Keep `PUBLIC_BASE_URL` stable: browsers tie subscriptions to the server's keys, not to its address, but notifications open that address.

## Data and backups

Everything lives in `./data` next to `compose.yaml`: the SQLite database (`household.db`, plus `-wal`/`-shm` while running) and `./data/backups`. The app takes a consistent online backup at start-up and daily at `BACKUP_HOUR_UTC`, keeping `BACKUP_RETENTION_DAYS` days. Copy `./data/backups` to other storage for off-site protection; backups contain all household data.

Restore (replaces the current database; keep a copy first):

```sh
./restore.sh data/backups/household-YYYYMMDDTHHMMSSZ.db
```

## Updating

Extract the new bundle over the old directory (keep `.env` and `data/`) and run `./install.sh`. It loads the new images and recreates the container; database migrations run on start. Older images stay tagged by version for rollback (`PORTAL_VERSION=<old-version> docker compose up -d`).

## Operations

```sh
docker compose ps
docker compose logs -f app
docker compose down        # stops; ./data is kept
```

The container runs as the user in `PORTAL_UID`/`PORTAL_GID` with a read-only root filesystem and no extra capabilities.
