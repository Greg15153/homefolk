# Household Portal — Linux deployment

One self-contained tarball: the portal image (API + web app + SQLite), an optional Caddy HTTPS proxy image, and `compose.yaml`. The server needs no internet access after the images are loaded.

By default the portal runs in **local mode** for a trusted home network: people open it in a browser, pick their name from a list (or add themselves), and that's it. No Google account, no HTTPS and no reverse proxy.

## Requirements

- Docker Engine with the Compose plugin
- A machine on your home network (ideally with a fixed IP or a reserved address in your router)

## Install

```sh
tar -xzf household-portal-<version>.tar.gz
cd household-portal-<version>
./install.sh
```

`install.sh` loads the Docker images, creates `.env` (filling in your server's time zone and user ID), creates `./data` and starts the portal. When it finishes it prints the address to open, for example `http://192.168.1.20:8080`.

Open that address from any device on your network. The first person sets up the household (household name, their own name, time zone); after that everyone chooses their name from **Who's using homefolk?** or adds themselves. Each device remembers who you picked, and **Switch user** in the header changes it. To use another port, set `PORTAL_PORT` in `.env` and run `docker compose up -d`.

> **Keep it on your home network.** In local mode anyone who can reach the server can sign in as any member, and everyone can manage members. Do not port-forward it or otherwise expose it to the internet. Use the optional HTTPS and Google sign-in steps below if you ever want real accounts.

## Optional: HTTPS

Plain HTTP is enough to use the portal. Browsers only allow reminders (push notifications) and "Install app" on secure (HTTPS) pages, so add HTTPS if you want those on phones.

- **Bundled Caddy**: in `.env` set `COMPOSE_PROFILES=tls`, `PORTAL_DOMAIN=home.example.com` and `TRUST_PROXY=true`, then `docker compose up -d`. Ports 80/443 must reach this machine, and the name must resolve to it on your devices. For a LAN-only name without public DNS use `CADDY_TLS=internal` (Caddy's private certificate authority; install its root certificate on each device). You can also set `PORTAL_BIND=127.0.0.1` so the plain-HTTP port is only reachable from the server itself.
- **Your own proxy** (nginx, Traefik, Tailscale Serve, …): forward your domain to `http://<server>:8080` (`PORTAL_PORT`), set `TRUST_PROXY=true`, and keep response buffering off for `/api/events`.

## Optional: Google sign-in

For real accounts instead of picking a name (needed if the portal is ever reachable from outside your home), switch to Google sign-in. It requires HTTPS.

1. In Google Cloud Console, configure the OAuth consent screen and create an OAuth client ID for a **Web application** with the redirect URI `https://<your-domain>/auth/callback`.
2. In `.env` set `AUTH_MODE=oidc`, `PUBLIC_BASE_URL=https://<your-domain>`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` and a `HOUSEHOLD_SETUP_CODE` (`openssl rand -hex 32`).
3. Run `./install.sh` again. Sign in with Google, then enter the setup code and a household name. That account becomes the owner and invites other members from the **Members** page.

Switching an existing local household to Google accounts is not automated: members created in local mode are not linked to any Google account.

## Reminders and outbound access

Reminders use Web Push and need HTTPS (see above). The container must be able to make outbound HTTPS requests to the browser push services (for example `fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.push.apple.com`); nothing needs to be opened inbound. Members turn reminders on from their Profile page. The server generates its push (VAPID) keys on first start and stores them in the database, so they are included in backups.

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
