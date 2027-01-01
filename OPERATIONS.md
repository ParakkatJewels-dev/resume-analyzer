# Operations & Scaling Checklist (50+ branches)

Prioritized actions to run this app reliably and securely at scale. **P0** = do
before/at 50-branch load; **P1** = soon; **P2** = when convenient. Items marked
_(code done)_ are already handled in the app — the action is yours (config/ops).

---

## P0 — Provisioning & the two biggest risks

### 1. Verify the API, worker and queue

The Express API runs in `syd1`. Vercel Cron calls it every 2 minutes to
analyse pending résumés (OCR and AI), every 2 minutes for Google
Sheets and for video interviews, every 5 minutes for Meta leads and every 6
hours for retention. There is no always-on worker on Vercel. Supabase holds
the résumé queue rows and private files. See the
[production deployment and rollback guide](DEPLOY.md).

- [ ] Check the production API health response for `ok: true` and a connected
      database. Review function memory and duration for file parsing and uploads.
- [ ] Confirm `CRON_SECRET` is set in the API project's Production environment
      and the project's Cron Jobs page lists the five schedules. An increase in
      the age of pending résumés warrants a check of the
      `/api/internal/cron/analysis` logs, OCR memory and AI quota.
- [ ] Monitor delivery and retries on the separate `whatsapp-resume-requests`
      queue when bulk résumé requests are in use. Its consumer processes each
      page within the configured 300-second function duration before continuing
      with the next page.
- [ ] Enable **Postgres backups** (Supabase daily backups / PITR) and confirm the
      storage bucket is backed up or reproducible.

### 2. Set a dedicated encryption key (security) _(code done)_
Stored provider tokens (AI/Meta/WhatsApp) are encrypted at rest, but the key
defaults to `JWT_SECRET` if `SETTINGS_ENC_KEY` is unset — so one leaked auth
secret could also decrypt them.
- [ ] Set a **distinct random `SETTINGS_ENC_KEY`** (32+ random chars) in the
      backend env. Decryption falls back to `JWT_SECRET` automatically, so nothing
      breaks.
- [ ] Run **`npm run reencrypt-secrets`** once to upgrade stored secrets to the new
      key, then you can retire the fallback.

### 3. Rotate & protect the Supabase service-role key (security)

The service-role key bypasses row-level security on private candidate data.

- [ ] **Rotate `SUPABASE_SERVICE_ROLE_KEY`** (it briefly lived in a tracked
      `.env.example` historically) and update the backend env.
- [ ] Confirm it is **never** in the frontend bundle (it isn't — not `VITE_`-
      prefixed), logs, or error responses.
- [ ] Limit who has production env access.

---

### 4. Make the résumé storage bucket PRIVATE (security) _(code done)_
Résumés are PII. The app no longer exposes any permanent public résumé URL — it
serves each download through an authenticated, ownership-checked endpoint that
mints a **60-second signed URL** (`/candidates/:id/resume-url`,
`/applicants/:id/resume-url`, `/portal/me/resume-url`). New object names are
random UUIDs. To complete the fix:
- [ ] In the Supabase dashboard, set the résumé bucket (`SUPABASE_BUCKET`) to
      **Private**. Signed URLs keep working; direct `.../object/public/...` links
      stop working (that's the point). Existing rows keep functioning because the
      download endpoints sign by object path.
- [ ] Verify a résumé opens from the recruiter Candidate page and the portal
      Profile page after flipping to private.

---

## P1 — Soon

### 5. Rate-limit store for multiple instances _(code done for single instance)_
Auth limiting is now two-layer (per-IP flood cap + per-account cap) so a branch
behind one NAT isn't locked out. The store is in-memory (per-instance).

- [ ] For consistent limits across autoscaled Vercel functions, use a shared store
      (Upstash/Redis or a Postgres store) so limits are enforced fleet-wide.

### 6. Meta lead and Google Sheet polls: single-writer _(code done — polling is per-instance)_

- [ ] If >1 instance runs the poll, add a DB claim-lock (like the analysis queue's
      `claimNextPending`) so leads aren't fetched
      or messaged twice. This applies to the Google Sheet poll too. During a hosting switch,
      stop the old poller before enabling the new one.

### 7. Data retention (DB growth + GDPR)
Retention is **off by default**, so candidate rows (and résumé files) accumulate
unbounded — the main driver of DB size at 50 branches.
- [ ] Set **Settings → Data & Privacy → retention days** to a sane window (e.g.
      365) so old, non-hired candidates + their résumés are auto-purged. Held files and
      unclear contacts are kept until a recruiter checks them.

### 8. JWT lifetime _(hardening shipped)_
Access tokens last 30 days. Deleting a user or changing their role takes effect
immediately (the server re-checks each request). A **password change/reset now
revokes all existing sessions** (tokens issued earlier are rejected), and the
server **refuses to boot** unless `JWT_SECRET` is ≥32 chars and not a placeholder.
- [ ] Consider a shorter access token + refresh flow if the threat model warrants.

---

## P2 — When convenient

- [ ] **Put a CDN/WAF in front** (Cloudflare) — real DDoS/credential-stuffing
      defense, plus caching for the frontend.
- [ ] **Row-level security** — verify the deployed Supabase schema has RLS enabled
      and the restricted table grants applied after schema changes.
- [ ] **Malware scanning** on public résumé uploads (`/public/apply`,
      `/public/lead/:token/resume`).
- [ ] **Front-end code-splitting** — the SPA ships one ~1.3 MB JS chunk; lazy-load
      routes for faster loads across branches.
- [ ] **Notifications polling** — the dashboard polls every 45 s per open tab;
      lengthen or switch to server-sent events at high user counts.

---

## Already shipped in code (no action needed)
- SQL-side candidate list pagination + search (no more whole-table scans).
- "Deleted mid-analysis" guard (no wasted AI credit when a candidate is trashed
  while being analyzed).
- Encrypted-at-rest provider tokens with safe key rotation.
- Two-layer auth rate limiting (branch-safe + brute-force-safe), now also on the
  applicant-portal auth routes.
- Prompt-injection defense on résumé text; audit log for accountability.
- SSRF-safe résumé fetch (only our own storage origin, size-capped).
- Stored-XSS defense: all applicant/résumé-derived URLs are scheme-sanitized on
  write AND on render (`javascript:`/`data:` blocked).
- Résumé downloads via short-lived signed URLs (private bucket) — see P1 #4.
- Upload content validation by magic bytes (a renamed executable is rejected).
- `helmet` security headers; error responses no longer leak internals.
- Session revocation on password change; boot-time `JWT_SECRET` strength check.
- Public/lead upload abuse controls: email validation, per-field size caps,
  per-email daily submission cap, single-use + expiring lead upload tokens.
