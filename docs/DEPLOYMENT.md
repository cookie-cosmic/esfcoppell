# Deployment & Operations

## Option A — Single Node host (recommended, simplest)

Works on Render / Railway / Fly.io / a VPS / chapter server. The Express server serves both
the API and the built SPA, so there is exactly one origin and cookies just work.

```bash
npm ci
npm run build                 # dist/ (client) + dist-server/ (server)
NODE_ENV=production PORT=8080 COOKIE_SECURE=true MEMBER_COOKIE_SECRET="$(openssl rand -base64 32)" node dist-server/server/index.js
```

Persistent volume: point `DATA_DIR` (SQLite file + uploads) at mounted storage when using SQLite. The application also supports durable Supabase persistence through the server-only `SUPABASE_DB_URL` variable. When that variable is present, the server restores every application table and uploaded media from Supabase during startup and schedules a durable snapshot after every successful write. The production process also flushes any queued snapshot during graceful shutdown. The server logs and `/api/health` expose the active persistence backend so a deployment can be verified. The server normalizes its file URL correctly on Windows, and uses `data/app.db` by default locally; do not place the database in a disposable build/output directory.
Health check: `GET /api/health`.

On a fresh database, set `ADMIN_PIN` to a six-digit value and sign in once; the first
successful PIN sign-in creates the owner identity automatically. There is no password
bootstrap or password reset flow.

## Option B — GitHub Pages (static) + external API

GitHub Pages cannot run a backend, so the SPA is hosted statically and talks to an
Option-A API (or the Supabase option below) cross-origin.

1. Deploy the API somewhere with HTTPS (Option A). Enable CORS there for the Pages origin
   and set `COOKIE_SECURE=true` + `SameSite=None` if you rely on cookies; simpler: keep the
   API as the canonical host and use Pages only as a mirror.
2. Build with the API origin baked in:
   `VITE_API_BASE=https://api.your-host.dev npm run build:client`
3. Publish `dist/` to Pages (e.g. `peaceiris/actions-gh-pages`). The included `404.html`
   preserves SPA routes by redirecting back into the app.
4. Never put secrets in the static bundle — the client only ever receives public data and
   its own session cookie.

## Option C — Supabase durability (Postgres-backed application state)

The production Express application keeps its existing SQLite-compatible query layer so the
current routes remain stable, but uses Supabase Postgres as its durable state store. This
avoids a risky synchronous-to-asynchronous rewrite while still surviving Render restarts.

Configure the following server-only Render variable:

```text
SUPABASE_DB_URL=postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres
```

Use the transaction pooler URL, keep the password secret, and never expose this variable to
the browser or commit it to the repository.

Copy the whole string from the Supabase **Connect** dialog (Session or Transaction pooler) and
replace only the password. A hand-built host or a plain `postgres` username fails with
`FATAL: (ENOTFOUND) tenant/user postgres.<project-ref> not found`: the pooler routes by the
`<role>.<project-ref>` username, so it needs the project ref, and the `aws-N` host prefix is a
pooler cluster index rather than the region. Also confirm the project is not paused.

A wrong or unreachable `SUPABASE_DB_URL` never stops the API: the server logs the failure with
that hint, keeps serving from local SQLite, retries the restore with backoff while the local
database is still empty, and reports `persistence.supabase_state` as `degraded` on
`/api/health`. Data written while degraded is not durable, so fix the variable and redeploy. On first boot the server creates the private
`app_persistence_snapshots` and `app_persistence_assets` tables in Supabase automatically.
The snapshot contains all application tables, including admin sessions, volunteer submissions,
submissions, approvals, settings, CMS content, audit logs, and version history. Media files
are stored in `app_persistence_assets` so profile photos also survive filesystem resets.

The existing `supabase/migrations/0001_init.sql` remains available for teams that want the
normalized Supabase Auth/RLS schema. It is not required for this Express durability bridge.
To adopt that normalized schema separately:

1. `supabase init` + copy the migration, `supabase db push`.
2. Create staff users in Supabase Auth with the `owner`/`admin`/`reviewer` role in
   `auth.users` raw_user_meta_data (or the `admin_roles` table + trigger).
3. Swap the Express data layer for `@supabase/supabase-js` using the **anon** key in the
   browser and the **service-role** key only server-side (never in the bundle).
4. Move uploads to a private Storage bucket with policies mirroring the media rules.


## Option D — Firebase Hosting + Render free API

Firebase Hosting remains the static frontend and Render runs the Express API on its free
plan. The [render.yaml](../render.yaml) Blueprint creates the service configuration.
Because Render's free filesystem is ephemeral, this is appropriate for testing/demo use;
use durable storage before keeping real student records or uploads.

1. In Render, choose **New → Blueprint**, connect the GitHub repository, and apply
   `render.yaml`.
2. Build the client with the Render service URL:

   ```bash
   $env:VITE_API_BASE = 'https://esfcoppell-api.onrender.com'
   npm run build:client
   firebase use esfcoppell
   firebase deploy --only hosting
   ```

3. Confirm `GET https://esfcoppell-api.onrender.com/api/health` responds before signing in, and verify `persistence.backend` is `supabase-postgres-snapshot`, `persistence.supabase_configured` is `true`, `persistence.supabase_state` is `ready`, `persistence.durable` is `true`, and `database_exists` is `true`.

The API explicitly allows requests from `https://esfcoppell.web.app` and uses bearer
session tokens for cross-origin admin requests.

## Option E — Firebase Hosting + Cloud Run

```bash
gcloud run deploy esfcoppell-api --source . --region us-central1 --allow-unauthenticated
npm run build:client
firebase use esfcoppell
firebase deploy --only hosting
```

The Cloud Run filesystem is ephemeral. Do not use this option for production student
records without first moving the SQLite database and uploads to durable storage (or
using the Supabase option above). After the API is deployed with durable storage, the first successful PIN sign-in creates
the owner identity.

## Administrator onboarding (production)

1. Set the server-only `ADMIN_PIN` to a six-digit staff PIN. If no admin exists, the first
   successful PIN sign-in creates the owner identity.
2. Owner signs in (hidden trigger: five clicks on the tiny footer smile icon within 3 s).
   Sign-in is **PIN-only**; password login is disabled.
3. Review **Settings** (medal targets and hour rules). Public volunteer records are disabled; volunteers use the first-submission PIN or email-based Ticket Status / Self Stats Tool Box.
4. Enter real content: Homepage Editor, Team, Events & Activities, Media Library.
   Skip `npm run seed:sample` in production (it is demo data and refuses to run over real
   student records).

## Backups & retention

- SQLite: snapshot `DATA_DIR/app.db` (WAL checkpoint first: `sqlite3 app.db "PRAGMA wal_checkpoint(TRUNCATE);"`)
  plus the `uploads/` directory.
- Students are soft-deleted by default; hard delete requires the owner-enabled retention flag.
- Audit logs are append-only by design (no mutation endpoints exist).

## Remaining external setup (not code)

- Real chapter photography/profile photos (sample images currently bundled from the
  foundation's public site; replace via Media Library).
- Optional: transactional email for status notifications (currently statuses are pulled
  by the first-submission PIN or submission email address — no email service required).
- Optional: Google Sheets backup. Set the server-only `GOOGLE_SHEETS_WEBHOOK_URL` to the
  deployed Apps Script `/exec` URL, set the same high-entropy secret in the Render
  `GOOGLE_SHEETS_WEBHOOK_TOKEN` variable and the Apps Script `GOOGLE_SHEETS_WEBHOOK_TOKEN`
  Script Property, and set `GOOGLE_SHEETS_TAB=Submissions`. The API sends an
  upsert after each submission and status change, including the current `status` column.
  The matching handler is provided in [google-apps-script/Code.gs](../google-apps-script/Code.gs):
  paste it into the Apps Script project, save it, then choose **Deploy > Manage deployments >
  Edit**, select **Web app**, set **Execute as: Me** and **Who has access: Anyone**, choose
  **New version**, and deploy. Use the resulting `/exec` URL. The endpoint must return JSON
  with `{ "ok": true }`; an HTML error page is treated as a failed backup. The handler creates
  the `Submissions` tab automatically if it does not exist. The script checks the shared
  token before accepting writes or deletes; keep the Script Property and Render variable
  private and identical. The spreadsheet ID is configured in `Code.gs` so this backup
  always targets the intended workbook.
  Replace the entire Apps Script editor contents with [google-apps-script/Code.gs](../google-apps-script/Code.gs);
  do not wrap `doPost` or `doGet` inside `myFunction()`. Save, edit the active Web app deployment,
  choose **New version**, and deploy. The existing deployment URL must be the active new version
  before requests can reach the updated handler.
- Live Google Sheets backup uses the `Submissions` and `Volunteers` tabs. It backfills all
  existing rows on API startup and updates both tabs after volunteer or submission changes.
  The supplied Coppell web-app URL is:
  `https://script.google.com/a/macros/g.coppellisd.com/s/AKfycbzuio_DBPMm8PxlXbKqwQ9LTkTMU_kvFZg9NhBWKPl6YT_-iYoLcoij8OWMX29Bn18B4w/exec`
- Optional: custom domain + TLS on the API host.

## Website versions

Content versions are stored in the `content_versions` table of the same SQLite database, so back up `data/app.db` (including the `-wal` file) as usual. Restoring a version is available to owners and admins under Change History; it is transactional and audited.
