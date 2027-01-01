# Recruitment platform architecture

How a lead becomes a ranked, interviewed candidate, and how the system grows.
Setup steps are in [WHATSAPP_SETUP.md](WHATSAPP_SETUP.md) and [DEPLOY.md](DEPLOY.md).

## The flow

```mermaid
flowchart TD
  Ads[Meta ads] --> Sheet[Google Sheet]
  Sheet -->|read every 2 min| Worker
  Ads -->|Lead Ads poll, 5 min| Worker
  Worker -->|WhatsApp template| Lead([Candidate])
  Lead -->|résumé by private upload link| API
  API --> DB[(Postgres)]
  API --> Files[(Private storage)]
  Worker -->|parse, score, rank| DB
  Worker -->|score reaches the job's minimum| Invite[Interview link by WhatsApp and email]
  Invite --> Page[Interview page]
  Page -->|answers, clock, integrity events| API
  Page -->|video, direct upload| Files
  Worker -->|transcribe and score answers| DB
  DB --> Staff[Recruiter: ranked list, video, transcript, flags]
```

## Parts

| Part | Job | Code |
| --- | --- | --- |
| Frontend (React) | Staff dashboard, careers site, interview page | `frontend/src` |
| API (Express) | Short requests only. Slow work becomes a database row. | `backend/server.js` |
| Worker | Résumé scoring, sheet and lead polling, invites, interview scoring, clean-up. On Vercel these are short scheduled runs; elsewhere one long-lived process. | `routes/cronRoutes.js`, `backend/worker.js`, `services/analysisWorker.js` |
| Postgres (Supabase) | Data and the work queue | `backend/db/schema.sql` |
| Storage (Supabase) | Private résumés and interview recordings | `services/interviewStorage.js` |

## Video interviews

`queued → invited → in_progress → submitted → completed`, or `expired` / `failed`.

- **Link.** `/interview/<id>.<signature>`, signed with `JWT_SECRET`. No link is stored in the database. Changing `JWT_SECRET` stops existing links; use **Send new link**.
- **One start per link.** Only the page that started an interview can carry on. After a refresh, a crash or on another device, the candidate asks for a new link with a reason. A recruiter approves or declines under **Video Interviews**. Approval sends a new link and disables the old one. Finished answers are kept, and only the interrupted question is asked again. After a decline they cannot ask again, and finished answers are scored at the deadline.
- **Questions** are the job's own plus AI questions based on the job and résumé. They are fixed when the invite is sent. The server reveals each one only when it starts and keeps the clock.
- **Video** goes from the browser straight to a private bucket through a one-off URL. It never passes through the API.
- **Scoring.** Speech becomes text, then AI marks each answer out of 100. The total is the average across all questions, worked out in code. Unanswered questions count as zero.
- **Deletion.** Deleting a candidate or interview queues its recordings for deletion through a database trigger. The worker removes the files within about 10 minutes.

### Integrity checks

The browser compares head and eye direction with a position calibrated at the start, using MediaPipe on the candidate's device. Only events such as "looked away, 3 s" are sent. It also notes a second face, no face, leaving the page, continuing with a new link and late answers.

These are **flags for a person to review**. They never change the score or reject anyone, because webcam gaze is approximate and light, disability or thinking can trigger it. The browser reports them, so a technically skilled candidate could suppress them. A second phone out of view cannot be detected.

`@mediapipe/tasks-vision` is pinned to `0.10.21` on purpose: the 1.5.0 release sends usage metrics to Google and asks you to obtain users' consent for that. Check this before upgrading. The face model itself is downloaded from `storage.googleapis.com`.

## Scaling

| Pressure | Design | What to change |
| --- | --- | --- |
| Many people interviewing at once | Video bypasses the API. API requests are small and keep no state. | The API scales out by itself. Check Supabase storage and bandwidth limits. |
| Many interviews to score | Workers claim rows with `FOR UPDATE SKIP LOCKED` and a 20-minute lease, so two never take the same one and a crash is picked up again. | Raise `INTERVIEW_CONCURRENCY` (default 2), then add workers. |
| AI or WhatsApp outage | Up to 4 attempts with growing delays. Finished transcripts are kept, so a retry does not pay twice. | Failures show in **Video Interviews** as *Needs attention*. |
| Large sheets | A ledger of hashed rows means each is imported once, even after a candidate is erased. At most 100 people are messaged per sync; the rest follow. | Nothing. |

**Scheduled runs may overlap safely.** Interviews are leased row by row, each Google Sheet is locked while one run reads it, and the database rejects a Meta lead that was already stored. Each run stops starting work well before Vercel's 300-second limit. A stuck AI call is cut off and counts as a failed attempt.

**Deleting files and accounts.** Files live outside the database, so `release_resume_file()` retires a file's name before it is deleted, and a trigger refuses any row that points at a retired name. `delete_portal_account()` locks the account before checking for linked applications. If either can't run, the file or account is kept. `delete_job()` returns every file it orphaned, so each is removed or reported.

Other known limits:

- Per-network rate limits are held in memory per API instance. Use a shared store for exact limits.
- Daily limits are counted atomically in the database (`take_daily_slot()`) and reset at midnight UTC: 15 applications per account or guest email are analysed automatically, up to 60 are saved, and the rest are asked to return the next day. New emails or accounts get new allowances, so `AI_DAILY_REQUEST_LIMIT` (default 500) caps all AI requests together, retries included. It caps requests, not money. When it is reached or can't be read, CVs are held for review.
- A matching email, phone or account never refuses or merges an application. It is saved with `contact_hold` until a recruiter checks it.
- A WhatsApp send counts as sent when Meta accepts it. Later delivery failures are not tracked.
- Recordings are about 3.5 MB a minute, and 25 MB at most. They follow the candidate retention setting.
