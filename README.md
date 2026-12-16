# Household Portal

The first module is a shared weekly meal planner: an editable, archivable household recipe box with structured ingredients, optional ingredient variations, ordered directions, and original recipe links; per-person serving splits and calorie goals; an ingredient shopping list that aggregates quantities while retaining meal sources; and a browsable history with per-member ratings for each planned meal. The recipe box shows the average and count of those occasion-specific ratings.

The household board adds shared notes and tasks with details, optional reminder dates and assignees, creator attribution, and To do, In progress, and Done columns. In local development, choose a demo creator when adding an item; with OIDC, the signed-in member is recorded automatically. Move tasks by dragging them between columns or using each task's status selector. Reminder dates are displayed on the board; notifications are not yet sent. Archive an item to remove it from the active board without losing its history; use **View archive** to restore archived items.

The **My Day** page shows incomplete tasks assigned to the signed-in member or shared with the household, including overdue and due-today items, today’s planned meals with that member’s serving split, tasks due in the next seven days, and this week’s shopping list. The local development mode also lets you switch between demo profiles. Shopping items can be checked off from either My Day or Meal Planning.

The **Workouts** module is personal to each household member. Create named routines such as “Leg Day,” add exercises with sets, reps, weight, and optional focus tags, then schedule them on recurring weekdays. Plans use pounds by default and can be set to kilograms. Scheduled workouts appear on that member’s My Day page, where they can be marked complete; a history retains a snapshot of completed routines and exercises.

The **Household** navigation groups the shared Board and recurring Chores pages. Recurring household chores have a dedicated Chores page for creating, pausing, resuming, and deleting daily or weekly schedules. Schedules can have an optional assignee and a first due date. Their upcoming occurrences stay on the Board for assignment, completion, and history; completing or archiving the current active occurrence advances the schedule, and late chores skip missed periods. If a paused occurrence is archived, it is skipped when the schedule resumes. Archived occurrences stay in the Board archive. Deleting a schedule preserves its existing Board tasks as ordinary tasks.

The appearance menu offers System default, Light mode, and Dark themes. System default follows the operating-system color preference exposed by the browser. In OIDC mode, each theme choice is saved per account in browser storage on that device; syncing preferences between devices can be added later. Theme choices are registered in the frontend and use CSS palette overrides, providing a straightforward place to add future palettes such as Warm, Forest, Ocean, or High Contrast.

## Live household updates

The portal uses authenticated, household-scoped Server-Sent Events (SSE) to notify open pages after a successful change. Change notifications contain only an invalidation signal; each page reloads its data through the existing authorized HTTP API. A separate presence event shares the display names of other currently connected household members, deduplicating multiple tabs for the same person. This keeps the database as the source of truth, avoids a third-party realtime service, and preserves in-progress edits by waiting until an editor closes before refreshing. This is save-level synchronization, not simultaneous keystroke or cursor collaboration. EventSource reconnects automatically, and reconnecting refreshes the current view to catch missed updates. The current single API process uses an in-memory event hub; if the API is later scaled to multiple processes, PostgreSQL `LISTEN`/`NOTIFY` can fan out invalidations without adding an external service.

Enter an ingredient's general name separately from its optional variation (for example, `Tomatoes` + `chopped` or `whole`). Matching names, variations, and units are combined; different preparations stay separate on the shopping list. Use consistent names and units for reliable aggregation. A future ingredient catalog with aliases and unit conversions could help reconcile entries such as `tomato` versus `tomatoes` or `1 cup` versus `240 ml`.

Past planned meals are retained in history; deleting a recipe archives it from the recipe box without removing its history. Ratings are available for past planned meals and can be changed later. OIDC users may rate meals only as themselves. Legacy recipe-level ratings are retained in the database but are not assigned to a meal occasion or included in the new averages.

## Accounts and household setup

Authentication uses OpenID Connect authorization-code login with PKCE, with Google as the default provider. The first verified Google identity to complete household setup with the one-time setup code becomes its owner. Owners can create one-time invitation links that expire after seven days and may optionally be restricted to an email address. Invited users sign in with Google to join. The provider must return a verified email address.

Create a Google OAuth client for a web application and register the portal callback URI exactly. For local development, use `http://localhost:5173/auth/callback`; for deployment, use `https://<your-portal-domain>/auth/callback`. Configure:

- `AUTH_MODE=oidc`
- `PUBLIC_BASE_URL` — the browser-facing portal URL, including scheme and host.
- `OIDC_ISSUER=https://accounts.google.com`
- `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` — from the Google OAuth web client. Keep the secret out of source control.
- `OIDC_REDIRECT_URI` — exactly `${PUBLIC_BASE_URL}/auth/callback`.
- `HOUSEHOLD_SETUP_CODE` — required in production. Generate a high-entropy code and keep it secret; it becomes unusable after the first household owner is set up.
- `HOUSEHOLD_TIME_ZONE` — optional IANA time zone for the first household; defaults to `UTC`.

The API derives household/member identity from its authenticated session, uses HTTP-only session cookies and CSRF tokens, and enforces member ownership for personal workouts and ratings. Production requires `NODE_ENV=production` and `AUTH_MODE=oidc`; session cookies are then marked Secure. The first household's time zone is stored in the database and used for date-sensitive API decisions.

For local development, copy `deploy/.env.development.example` to `.env` only if you want to seed optional URL overrides. Aspire exposes `public-base-url`, `oidc-issuer`, `oidc-redirect-uri`, `google-oauth-client-id`, and `google-oauth-client-secret` as parameters; it prompts for missing required credentials and masks the secret. You can change parameter values in the Aspire dashboard without restarting the AppHost. Restart the API resource to apply credential or OIDC changes; if you change `public-base-url`, restart both API and Web. PostgreSQL and the AppHost can remain running. The AppHost uses a fresh `household` database; it does not migrate any prior provider-bound household data. Aspire generates and persists the one-time household setup code, which is printed in the API startup logs. To opt into the unauthenticated developer bypass, set `AUTH_MODE=development`; this skips OIDC, seeds the demo household and recipes, and allows switching demo profiles. Never expose this mode outside a trusted development environment. Local profile selection is not an authentication feature.

## Run locally

Prerequisites:

- Node.js 20.19+, 22.13+, or 24+
- npm
- Docker Desktop or another Aspire-supported container runtime

Install dependencies and start the Aspire AppHost:

```powershell
npm install
npm run dev
```

Aspire starts PostgreSQL as a container and sends API traces and action metrics to the Aspire dashboard. By default, the API and Vite frontend run on the host for fast reloads. The API listens on port `3001` and Vite proxies API/auth requests there; `API_PORT` and `WEB_PORT` can be set to change these ports.

The local portal defaults to `http://localhost:5173`. Choose **Get started** to sign in or create an account with Google. After the first sign-in, enter the one-time setup code and household name to create the household owner.

Aspire generates and persists the setup code, then prints it in the API startup logs. Enter it to make the first Google account the household owner. If you prefer to provide your own code, set `HOUSEHOLD_SETUP_CODE` in `.env`.

To run the API and Web as Docker images for a production-like check, set `PORTAL_RUN_MODE=container` before `npm run dev`. Container mode uses the Dockerfiles and requires an image rebuild after source changes. Production defaults to container mode.

For production, deploy with Docker Compose using the instructions in [deploy/README.md](./deploy/README.md). Serve the portal through HTTPS; production session cookies are Secure.

To use the developer bypass in PowerShell:

```powershell
$env:AUTH_MODE = 'development'
npm run dev
```

Restart Aspire after changing AppHost configuration. PostgreSQL persists in its named volume.

Database schema changes run through versioned migrations at API startup. Demo records are inserted only when `AUTH_MODE=development`.

## Checks

```powershell
npm run build
npm --prefix apps/web install
npm --prefix apps/web exec -- playwright install chromium
npm test
```

The frontend test suite runs axe-core accessibility checks against the planner, history, board, workouts, and their dialogs in Chromium. It uses mocked API responses, so it does not require Aspire or a database. Automated checks catch many WCAG issues but do not replace keyboard, screen-reader, and visual contrast review.

The frontend uses browser-native Web Components and TypeScript. Shared API models, preferences, request handling, and household/workout feature views live in separate modules; API startup, app construction, authentication, migrations, and development seeding are separated. The API and frontend are separate Aspire resources so additional portal modules can be introduced independently.
