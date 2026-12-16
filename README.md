# Household Portal

The first module is a shared weekly meal planner: an editable, archivable household recipe box with structured ingredients, optional ingredient variations, ordered directions, and original recipe links; per-person serving splits and calorie goals; an ingredient shopping list that aggregates quantities while retaining meal sources; and a browsable history with per-member ratings for each planned meal. The recipe box shows the average and count of those occasion-specific ratings.

The household board adds shared notes and tasks with details, optional reminder dates and assignees, creator attribution, and To do, In progress, and Done columns. In local development, choose a demo creator when adding an item; with OIDC, the signed-in member is recorded automatically. Move tasks by dragging them between columns or using each task's status selector. Reminder dates are displayed on the board; notifications are not yet sent. Archive an item to remove it from the active board without losing its history; use **View archive** to restore archived items.

The **My Day** page shows incomplete tasks assigned to the signed-in member or shared with the household, including overdue and due-today items, today’s planned meals with that member’s serving split, tasks due in the next seven days, and this week’s shopping list. The local development mode also lets you switch between demo profiles. Shopping items can be checked off from either My Day or Meal Planning.

Every member can edit their own **profile** (click your name in the header): display name, daily calorie goal, and the default weight unit for new workout plans; the email and role from sign-in are shown read-only, and **Sign out everywhere** lives here too. Owners can also rename the household and change its time zone from the **Members** page.

The **Workouts** module is personal to each household member. Create named routines such as “Leg Day,” add exercises with sets, reps, weight, and optional focus tags, then schedule them on recurring weekdays. Plans use pounds by default and can be set to kilograms. Scheduled workouts appear on that member’s My Day page, where they can be marked complete; a history retains a snapshot of completed routines and exercises.

The **Household** navigation groups the shared Board and recurring Chores pages. Recurring household chores have a dedicated Chores page for creating, editing, pausing, resuming, and deleting daily or weekly schedules. Editing a schedule (title, details, frequency, weekday, assignee or next due date) updates its upcoming Board task; completed tasks are kept as they were. Schedules can have an optional assignee and a first due date. Their upcoming occurrences stay on the Board for assignment, completion, and history; completing or archiving the current active occurrence advances the schedule, and late chores skip missed periods. If a paused occurrence is archived, it is skipped when the schedule resumes. Archived occurrences stay in the Board archive. Deleting a schedule preserves its existing Board tasks as ordinary tasks.

The appearance menu offers System default, Light mode, and Dark themes. System default follows the operating-system color preference exposed by the browser. In OIDC mode, each theme choice is saved per account in browser storage on that device; syncing preferences between devices can be added later. Theme choices are registered in the frontend and use CSS palette overrides, providing a straightforward place to add future palettes such as Warm, Forest, Ocean, or High Contrast.

## Reminders

Reminders are personal and off by default. On your **Profile** page you can turn reminders on, then choose which ones you want and when: tasks due, chores due, today's workout and today's meals. Each type has its own on/off switch, time of day and days of the week, and you can pause everything for a day, three days or a week, or switch it all off. At most one notification per type is sent per day, and nothing is sent when there is nothing to report. Times use the household time zone.

Reminders arrive as **Web Push** notifications on each device where you enable them (Profile, *Enable notifications on this device*), even when the app is closed. This needs HTTPS (so it isn't available when the portal is opened over plain HTTP on a home network without the optional HTTPS setup) and, on iPhone and iPad (iOS 16.4+), the app added to the Home Screen first. The server sends an encrypted message to the push service run by your browser's vendor (Google, Mozilla or Apple), which delivers it to the device; no account or key setup is required because the server creates its own VAPID keys on first start and keeps them in the database. The server therefore needs outbound HTTPS access. Set `REMINDERS_ENABLED=false` to disable the scheduler, or `VAPID_SUBJECT` to change the contact URL sent to push services (defaults to `PUBLIC_BASE_URL`).

## Live household updates

The portal uses authenticated, household-scoped Server-Sent Events (SSE) to notify open pages after a successful change. Change notifications contain only an invalidation signal; each page reloads its data through the existing authorized HTTP API. A separate presence event shares the display names of other currently connected household members, deduplicating multiple tabs for the same person. This keeps the database as the source of truth, avoids a third-party realtime service, and preserves in-progress edits by waiting until an editor closes before refreshing. This is save-level synchronization, not simultaneous keystroke or cursor collaboration. EventSource reconnects automatically, and reconnecting refreshes the current view to catch missed updates. Each notification names the data areas that changed (meals, plan, shopping, tasks, chores, workouts, members, …), so a page refetches only what it displays. The portal is a single process with an in-memory event hub, which suits one household.

Enter an ingredient's general name separately from its optional variation (for example, `Tomatoes` + `chopped` or `whole`). Matching names, variations, and units are combined; different preparations stay separate on the shopping list. Use consistent names and units for reliable aggregation. A future ingredient catalog with aliases and unit conversions could help reconcile entries such as `tomato` versus `tomatoes` or `1 cup` versus `240 ml`.

Past planned meals are retained in history; deleting a recipe archives it from the recipe box without removing its history. Ratings are available for past planned meals and can be changed later. OIDC users may rate meals only as themselves. Legacy recipe-level ratings are retained in the database but are not assigned to a meal occasion or included in the new averages.

## Accounts and household setup

There are two ways to sign in, chosen with `AUTH_MODE`:

**`local` (default for the Docker bundle): pick your name.** Built for a trusted home network. The first person to open the portal sets up the household (household name, their name, time zone). After that, anyone who opens it sees **Who's using homefolk?**, taps their name, or adds themselves. Each device remembers who you picked for about six months, and **Switch user** in the header returns to the list. No accounts, no Google, no HTTPS and no reverse proxy are needed. Everyone is treated as a household manager and can add or remove members, so **anyone who can reach the server can sign in as any member: keep it on your home network and never expose it to the internet.** Reminders and "Install app" need HTTPS (browsers only allow them on secure pages); see [deploy/README.md](./deploy/README.md#optional-https).

**`oidc`: Google sign-in, for when you want real accounts.** Authentication uses OpenID Connect authorization-code login with PKCE, with Google as the default provider. The first verified Google identity to complete household setup with the one-time setup code becomes its owner. Owners can create one-time invitation links that expire after seven days and may optionally be restricted to an email address, revoke pending invitations, change member roles and remove members from the **Members** page. Anyone can sign out of all their devices. This mode requires HTTPS. Create a Google OAuth client for a web application and register the portal callback URI exactly (`http://localhost:5173/auth/callback` for local development, `https://<your-portal-domain>/auth/callback` for deployment), then configure:

- `AUTH_MODE=oidc`
- `PUBLIC_BASE_URL` — the browser-facing portal URL, including scheme and host.
- `OIDC_ISSUER=https://accounts.google.com`
- `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` — from the Google OAuth web client. Keep the secret out of source control.
- `OIDC_REDIRECT_URI` — exactly `${PUBLIC_BASE_URL}/auth/callback`.
- `HOUSEHOLD_SETUP_CODE` — required in production. Generate a high-entropy code and keep it secret; it becomes unusable after the first household owner is set up.
- `HOUSEHOLD_TIME_ZONE` — optional IANA time zone for the first household; defaults to `UTC`.

Both modes use HTTP-only session cookies and CSRF tokens, and the API enforces member ownership for personal workouts and ratings. In `oidc` mode with `NODE_ENV=production` session cookies are marked Secure; set `TRUST_PROXY=true` when running behind a reverse proxy so rate limits see real client addresses. `AUTH_MODE=development` (a seeded demo household with a profile switcher) must be requested explicitly and is refused in production. Moving a household from `local` to Google accounts later is not automated yet.

## Run locally

Prerequisites:

- Node.js 22.13+ or 24+ (the API uses the built-in `node:sqlite`)
- npm
- The [Aspire CLI](https://aspire.dev) and Docker (only for the optional container run mode)

```sh
npm install
npm --prefix apps/api install
npm --prefix apps/web install
npm run dev
```

Aspire runs the API (port `3001`, SQLite file in `./data/household.db`) and the Vite frontend (port `5173`, proxying `/api` and `/auth` to the API) with fast reloads, and sends traces and metrics to the Aspire dashboard. `API_PORT` and `WEB_PORT` change the ports. By default it runs in `local` mode, so the first visit lets you create the household and pick your name. To try Google sign-in set `AUTH_MODE=oidc`: Aspire then prompts for the Google OAuth credentials and generates and persists the one-time household setup code, printed in the API startup logs (set `HOUSEHOLD_SETUP_CODE` in `.env` to choose your own); register `http://localhost:5173/auth/callback` as the redirect URI.

To skip Google sign-in on your own machine, run with `AUTH_MODE=development`: this seeds a demo household and lets you switch demo profiles. Never expose it outside a trusted environment.

To run the production image under Aspire, set `PORTAL_RUN_MODE=container` before `npm run dev`; the portal is then served by the API container on `API_PORT`.

## Deploy

```sh
npm run package        # builds the image and writes build/household-portal-<version>.tar.gz
```

Copy that single tarball to a Linux server with Docker, extract it, and run `./install.sh`. See [deploy/README.md](./deploy/README.md) for installing, optional HTTPS and Google sign-in, backups, restore and updates.

The production image contains the API, the built web app and nothing else; data lives in one SQLite file (`/data/household.db`) with automatic online backups.

## Checks

```sh
npm run lint
npm run typecheck
npm run build
npm --prefix apps/web exec -- playwright install chromium
npm test
```

API tests run against a real in-memory SQLite database. The frontend suite runs axe-core accessibility checks against the planner, history, board, workouts, members page and dialogs in Chromium using mocked API responses. Automated checks catch many WCAG issues but do not replace keyboard, screen-reader, and visual contrast review.

The portal is an installable PWA: browsers offer **Install app** (also in the appearance menu), and on phones use *Add to Home Screen* (HTTPS required). A small service worker caches the app shell and static assets so the installed app opens instantly and shows a clear offline message; API data is never cached. Regenerate the icons from `apps/web/public/icon.svg` with `npm --prefix apps/web run icons`.

The frontend is built with [Lit](https://lit.dev) web components and TypeScript. The API (Fastify + SQLite) serves both the JSON API and the built web app, so production is a single container.
