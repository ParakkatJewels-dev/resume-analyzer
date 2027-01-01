# Production deployment

| Component | Project and root | Production destination |
| --- | --- | --- |
| Careers site and staff dashboard | Vercel `parakkat-jewels/resume-analyzer`, root `frontend` | `https://careers.parakkatjewels.com` |
| Express API, résumé worker and WhatsApp queue | Vercel `parakkat-jewels/resume-analyzer-api`, root `backend` | `https://resume-analyzer-api-tau.vercel.app`, region `syd1` |
| Database and private résumé files | Existing Supabase project | Postgres and the configured Storage bucket |

Both Vercel projects use the same repository. The frontend uses the Vite preset, build command `npm run build`, output directory `dist`, and the SPA routes in `frontend/vercel.json`. The backend uses the Express preset and `backend/vercel.json`. The Vercel HTTP function imports `backend/server.js`, which also serves the scheduled résumé work described under [Hand off background work](#hand-off-background-work).

## Production configuration

Set the following values in the **API project's Production environment**. Keep secret values in the provider dashboards or your secret manager. Use the same production credentials across the API and worker during the migration.

| Variable | Production value or purpose |
| --- | --- |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_BUCKET` | Existing Supabase project and private bucket. The service-role key is server-side only. |
| `JWT_SECRET` | Existing signing secret, used for staff and applicant sessions. |
| `SETTINGS_ENC_KEY`, `SETTINGS_ENC_KEY_OLD` | Preserve the current encryption key and any configured legacy key so the worker and API can decrypt saved credentials. If production uses the JWT fallback, preserve that signing secret. |
| `CLIENT_URL`, `APP_URL` | Allow the careers origin in `CLIENT_URL`. Set `APP_URL` to `https://careers.parakkatjewels.com` for password resets and applicant links. |
| `ALLOW_VERCEL_PREVIEWS` | `false` in production. Add any specifically trusted browser origins to the comma-separated `CLIENT_URL`. |
| `RESEND_API_KEY`, `EMAIL_FROM` | Preserve the configured mail credential and verified sender for invitations and password resets. |
| `AI_PROVIDER` and provider-specific keys or model overrides | Carry over any active environment fallback. AI, Meta and WhatsApp credentials managed in Settings are already in Supabase. |
| `VERCEL_SUPPORT_LARGE_REQUEST_BODY` | `1`. The API project's Fluid compute and Performance 4 GB function memory enable the 20 MiB request-body beta. This supports the existing 10 MiB multipart upload routes. |

The **frontend project's Production environment** uses `VITE_API_URL=https://resume-analyzer-api-tau.vercel.app`. Supply only the origin. The frontend appends `/api`. Vite embeds this public value during the build, so a change requires a frontend redeploy. Keep all backend secrets out of `VITE_*`, client code, build output, Git and logs.

Optional: `AI_DAILY_REQUEST_LIMIT` caps all AI requests in a UTC day (default 500; 0 or an invalid value stops AI, and CVs wait for review).

**Run `npm run db:migrate` before deploying the API.** The new code saves applications with columns the old schema lacks. To roll back, redeploy the old code first and leave the schema in place: it only adds to it. Turn data retention off before that, because the old code ignores holds.

Changes to API environment variables require a new API deployment. CLI-only `DATABASE_URL` and `ADMIN_*` are for migrations and initial provisioning. Keep those in the provisioning environment. [Vercel request-body limits](https://vercel.com/docs/functions/limitations#request-body-size)

## Deploy and verify the API

1. Deploy the API project with the production settings above. Retain the existing frontend deployment and the working Render service during the handoff.
2. Check `GET https://resume-analyzer-api-tau.vercel.app/api/health`. Confirm the JSON fields `ok` and `database.connected` both read `true`. From the careers origin, verify a protected route accepts an existing staff session and an unsigned request receives HTTP 401. Record the previous production frontend deployment and API origin for rollback.
3. Exercise the multipart path with an authorized test application and a valid résumé larger than 4.5 MB and within the 10 MiB app limit. Verify its signed download works. A function-level 413 can indicate that large request bodies are disabled in the deployed API environment.

## Hand off background work

On Vercel, background work runs as **Vercel Cron** calls into the API, not as an always-on worker. An always-on `analysis` daemon (2 GB, 24/7) cost about $45 a month to analyse roughly one résumé a week, so it was removed in December 2026. The schedules in `backend/vercel.json` call `/api/internal/cron/<task>` on the production deployment:

| Task | Schedule (UTC) | Work |
|---|---|---|
| `analysis` | every 2 minutes | Reclaims abandoned claims, then analyses pending résumés one at a time until the queue is empty or about 200 seconds have passed. |
| `leads` | every 5 minutes | Polls mapped Meta lead forms. Skipped until Meta is configured in Settings. |
| `sheets` | every 2 minutes | Reads linked Google Sheets, longest-waiting first, for up to about 200 seconds. Skipped until a Google key is saved. |
| `interviews` | every 2 minutes | Sends interview invites, scores finished interviews, expires old links and deletes orphaned recordings. |
| `retention` | every 6 hours | Applies the retention window and empties Trash older than 30 days. Keeps anything still waiting for a person to check. |

Each call does one pass and exits, so nothing is billed between runs. A new résumé is analysed within about two minutes. The routes refuse every call without `Authorization: Bearer $CRON_SECRET`. Vercel adds that header itself, so set `CRON_SECRET` (a random value of 16 or more characters) in the API project's Production environment before deploying. Do **not** add a `daemons` block back to `vercel.json`. Vercel builds a container image for it on every deploy, and a scaled instance bills around the clock.

The API also publishes bulk WhatsApp requests to the separate `whatsapp-resume-requests` queue. Its function processes a bounded page of leads per invocation and queues the next page.

To check the path, upload a test résumé and confirm it moves from `pending` to a saved analysis within a few minutes. Include a scanned PDF or image to exercise OCR. The API project's logs show each `GET /api/internal/cron/...` call.

`backend/worker.js` and `Dockerfile.worker` still run the same jobs as one long-lived process for hosts with an always-on server, such as a VPS. Run at most one such worker, and remove the `crons` entries from the production deployment while it runs.

## Switch traffic and integrations

1. Set the production `VITE_API_URL` in the frontend project and redeploy it. Check an actual browser request from the careers site reaches the Vercel API. Verify staff sign-in, applicant portal access, résumé upload, and the staff analysis result.
2. If inbound WhatsApp résumés are enabled, update the Meta app's callback to `https://resume-analyzer-api-tau.vercel.app/api/public/whatsapp/webhook`. Reuse the verify token and app secret already configured in Settings. Confirm the callback challenge, the `messages` subscription and an authorized test message. Browser traffic and the Meta callback switch independently. See [WhatsApp setup](WHATSAPP_SETUP.md).
3. Update any external uptime monitor or integration pinned to the Render hostname. Verify configured email links still lead to the careers site, and confirm a queued bulk WhatsApp request reaches completion with authorized test recipients before retiring the old service.

## Rollback to Render

The previous production API origin is `https://resume-analyzer-vb6z.onrender.com`. The Render Blueprint is retained in `render.yaml`. It runs `npm ci` and `npm start` with root directory `backend`, and reports database connectivity at `/api/health`.

1. Restore or resume the Render API with its existing production environment and `RUN_WORKER=false`. Verify database connectivity. Allow already accepted bulk WhatsApp pages on Vercel to drain before retiring their queue consumer.
2. Stop the Vercel cron work: remove the `crons` entries from `backend/vercel.json` and redeploy the API, or remove `CRON_SECRET` so every call is refused. Then restore `RUN_WORKER=true` and redeploy Render for the original in-process setup, or start the previously configured standalone worker.

3. Restore the previous `VITE_API_URL` and redeploy the frontend, or roll back to the frontend deployment already built with that Render origin. Point the Meta webhook and any monitors back to Render. Verify the same authenticated requests, upload, worker result and configured callback. Both deployments use the existing Supabase rows and private files.

## Supabase provisioning

For a new installation, apply the schema and seed the initial administrator from a trusted environment. An existing production database needs only migrations associated with the release. Changing API hosts uses the existing project, accounts and bucket.

```sh
cd backend
npm run db:migrate
npm run seed:admin
```

### Upgrading for Google Sheets and video interviews

1. Check that the live `JWT_SECRET` is random and at least 32 characters; the API now refuses to start otherwise.
1. Back up the database, then run `npm run db:migrate` **before** deploying this code. It adds columns and tables, and creates the private `interview-videos` bucket (25 MB per file). Deleting a person, signed-in applications and every lead import or message fail without it. It can be run again safely.
2. Check that the Supabase project's global upload limit is at least 25 MB.
3. Deploy the API and the frontend. The `sheets` and `interviews` schedules in `backend/vercel.json` start with the API deployment and use the existing `CRON_SECRET`. Then follow sections 6 and 7 of [WhatsApp setup](WHATSAPP_SETUP.md). Nothing is sent until a sheet is linked, a job's automatic invites are switched on, or someone sends an invite.
4. Optional: `INTERVIEW_CONCURRENCY` on the API project sets how many interviews each run scores at once (default 2). Runs can overlap, so the real total can be up to three times that.

The schema enables row-level security and revokes anonymous and authenticated access on private tables. Verify the résumé bucket is private. Authenticated, ownership-checked API routes generate short-lived signed downloads. Keep database and storage backups according to the [operations checklist](OPERATIONS.md).
