-- =============================================================================
--  PARAKKAT ATS — Supabase / Postgres schema
-- =============================================================================
--  Run this once in the Supabase SQL Editor (Dashboard → SQL → New query) to
--  create every table the backend needs. The app talks to these tables via
--  @supabase/supabase-js using the service-role key (which bypasses RLS), and
--  all access is gated server-side by JWT + roles. RLS is nonetheless ENABLED
--  with no policies at the end of this file, so the publishable `anon` key
--  cannot reach the data directly — see the ROW LEVEL SECURITY section.
--
--  Nested/array data that used to live inside Mongo documents is stored as:
--    - text[]  for simple string lists (skills, certifications, departments…)
--    - jsonb   for structured objects/arrays (education, experience, projects,
--              notes, aiAnalysis) — their inner keys stay camelCase, matching
--              the API/JSON the frontend already consumes.
-- =============================================================================

create extension if not exists pgcrypto;   -- provides gen_random_uuid()

-- ---------------------------------------------------------------------------
--  users
-- ---------------------------------------------------------------------------
create table if not exists users (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  email      text not null unique,
  password   text not null,                -- bcrypt hash (never returned to clients)
  role       text not null default 'Recruiter'
             check (role in ('Admin', 'Recruiter', 'Hiring Manager')),
  reset_token_hash    text,                 -- sha256 of the emailed reset token
  reset_token_expires timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- For installs created before the reset columns existed:
alter table users add column if not exists reset_token_hash text;
alter table users add column if not exists reset_token_expires timestamptz;
-- Session revocation: tokens minted before this timestamp are rejected, so a
-- password change/reset logs out other sessions.
alter table users add column if not exists password_changed_at timestamptz;

-- ---------------------------------------------------------------------------
--  applicants  (candidate-facing careers portal accounts — SEPARATE from the
--  recruiter `users` table above. Applicants self-register on the public
--  careers portal; they can only ever see their own applications.)
-- ---------------------------------------------------------------------------
create table if not exists applicants (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  email      text not null unique,           -- stored lowercased
  password   text not null,                  -- bcrypt hash (never returned to clients)
  phone      text,
  reset_token_hash    text,                   -- sha256 of the emailed reset token
  reset_token_expires timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists applicants_email_idx on applicants(lower(email));
-- Self-service profile fields (careers portal → Profile page).
alter table applicants add column if not exists linkedin_url  text;
alter table applicants add column if not exists portfolio_url text;
alter table applicants add column if not exists bio          text;
alter table applicants add column if not exists resume_url   text;  -- reusable "primary résumé"
alter table applicants add column if not exists location     text;  -- current location
-- Session revocation (see users.password_changed_at).
alter table applicants add column if not exists password_changed_at timestamptz;

-- ---------------------------------------------------------------------------
--  jobs
-- ---------------------------------------------------------------------------
create table if not exists jobs (
  id               uuid primary key default gen_random_uuid(),
  title            text not null,
  department       text not null,
  description      text not null,
  required_skills  text[] not null default '{}',
  preferred_skills text[] not null default '{}',
  experience       text not null,
  salary_range     text,
  employment_type  text not null default 'Full-time'
                   check (employment_type in ('Full-time','Part-time','Contract','Internship','Remote')),
  location         text not null,
  number_openings  integer not null default 1,
  status           text not null default 'Active'
                   check (status in ('Active','Closed','Draft','Archived')),
  screening_questions jsonb not null default '[]', -- optional applicant questions (array of strings)
  quiz             jsonb not null default '{}',    -- { timeLimitMinutes, questions:[{id,type,question,options,correctIndex}] }
  created_by       uuid references users(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists jobs_status_idx on jobs(status);
alter table jobs add column if not exists screening_questions jsonb not null default '[]';
alter table jobs add column if not exists quiz jsonb not null default '{}';
-- Semantic matching: an embedding of the role text (jsonb float array) + the model
-- tag that produced it. Stored as jsonb (not pgvector) so it stays provider-agnostic
-- on dimensionality — switching the embedding provider never requires a column
-- migration. Cosine similarity is computed in JS (fine at this scale; pgvector +
-- an ANN index is the future upgrade once the pool reaches thousands of rows).
alter table jobs add column if not exists embedding jsonb;
alter table jobs add column if not exists embedding_model text;
-- Meta Lead Ads mapping: a job can be linked to a Meta lead form so its leads
-- auto-ingest as candidates for this role. meta_lead_cursor is the per-form
-- watermark (last lead created_time synced) for idempotent incremental fetches.
alter table jobs add column if not exists meta_form_id text;
alter table jobs add column if not exists meta_lead_cursor timestamptz;
create index if not exists jobs_meta_form_id_idx on jobs(meta_form_id);

-- ---------------------------------------------------------------------------
--  candidates
-- ---------------------------------------------------------------------------
create table if not exists candidates (
  id             uuid primary key default gen_random_uuid(),
  name           text not null,
  email          text not null,
  phone          text,
  resume_url     text not null,
  skills         text[] not null default '{}',
  education      jsonb  not null default '[]',
  experience     jsonb  not null default '[]',
  projects       jsonb  not null default '[]',
  certifications text[] not null default '{}',
  languages      text[] not null default '{}',
  github_url     text,
  linkedin_url   text,
  portfolio_url  text,
  notes          jsonb  not null default '[]',   -- [{ _id, note, author:{_id,name,role}, createdAt }]
  interviews     jsonb  not null default '[]',   -- [{ _id, stage, scheduledAt, mode, locationOrLink, interviewer, notes, createdAt }]
  status         text not null default 'Applied'
                 check (status in ('Applied','Screening','Shortlisted','Interview',
                                   'Technical Round','HR Round','Offer','Hired','Rejected')),
  job_id         uuid not null references jobs(id) on delete cascade,
  ai_analysis    jsonb not null default '{}',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists candidates_job_id_idx on candidates(job_id);
create index if not exists candidates_status_idx on candidates(status);
create index if not exists candidates_email_idx on candidates(lower(email));
-- Indexes backing SQL-side candidate search/pagination (search_candidates RPC).
create extension if not exists pg_trgm;                                    -- fast ILIKE
create index if not exists candidates_name_trgm_idx on candidates using gin (name gin_trgm_ops);
create index if not exists candidates_skills_gin_idx on candidates using gin (skills);
create index if not exists candidates_created_at_idx on candidates(created_at desc);
-- For installs created before these columns existed:
alter table candidates add column if not exists interviews jsonb not null default '[]';
alter table candidates add column if not exists source text not null default 'Manual';        -- Manual | Application
alter table candidates add column if not exists screening_answers jsonb not null default '[]'; -- [{question, answer}]
-- Async analysis pipeline: résumé parsing + AI scoring runs in a background
-- worker so uploads return instantly. Existing rows default to 'completed'.
alter table candidates add column if not exists analysis_status text not null default 'completed'
  check (analysis_status in ('pending','processing','completed','failed'));
alter table candidates add column if not exists analysis_error text;
create index if not exists candidates_analysis_status_idx on candidates(analysis_status);
-- Allow 'rejected' — the upload was readable but is NOT a résumé/CV (e.g. an ID
-- card), so it was rejected WITHOUT spending an AI analysis. The reason is stored
-- in analysis_error. (Recreate the check constraint to add the new value.)
alter table candidates drop constraint if exists candidates_analysis_status_check;
alter table candidates add constraint candidates_analysis_status_check
  check (analysis_status in ('pending','processing','completed','failed','rejected'));
-- Screening quiz result (auto-scored MCQ): { score, correct, totalScored, answers[], timeSpentSeconds, tabSwitches }
alter table candidates add column if not exists quiz_result jsonb not null default '{}';
-- GDPR consent timestamp (set when an applicant submits via the public portal)
alter table candidates add column if not exists consent_at timestamptz;
-- Careers-portal account that owns this application (nullable; anonymous applies
-- stay null and are never matched to an account by email). ON DELETE SET NULL so
-- deleting a portal account never cascades away the application record.
alter table candidates add column if not exists applicant_id uuid references applicants(id) on delete set null;
create index if not exists candidates_applicant_id_idx on candidates(applicant_id);
-- Set only when the application was sent while signed in to that account. Links
-- without it (older rows, or any made by hand) are not proof of who applied.
alter table candidates add column if not exists applicant_linked_at timestamptz;
-- Why someone must check whose record this is (see services/contactGuard.js), and
-- when a recruiter did. While held, a record is never purged automatically.
alter table candidates add column if not exists contact_hold text;
alter table candidates add column if not exists contact_checked_at timestamptz;
-- Applicant-provided details captured on the public apply form.
alter table candidates add column if not exists current_location text;
alter table candidates add column if not exists salary_expectation text;
-- Soft delete ("Trash"): non-null = trashed (recoverable). All normal reads
-- exclude these; a periodic sweep purges rows trashed longer than the window.
alter table candidates add column if not exists deleted_at timestamptz;
create index if not exists candidates_deleted_at_idx on candidates(deleted_at);
-- Manually-added candidates have no résumé on file, so the URL is optional.
alter table candidates alter column resume_url drop not null;
-- Semantic matching embedding (see the jobs.embedding note above). Generated by the
-- analysis worker after a résumé is parsed, and by the backfill endpoint.
alter table candidates add column if not exists embedding jsonb;
alter table candidates add column if not exists embedding_model text;
-- pgvector column mirroring `embedding` for FAST server-side nearest-neighbour
-- search (the match_candidates RPC below). Dimension is pinned to the current
-- embedding model (nvidia/nv-embedqa-e5-v5 = 1024). The provider-agnostic jsonb
-- `embedding` stays the source of truth; this is a derived index. Switching to a
-- different-dimension provider requires recreating this column at the new size.
create extension if not exists vector;
alter table candidates add column if not exists embedding_vec vector(1024);
-- One-time backfill from the jsonb embeddings (idempotent — only fills nulls).
update candidates set embedding_vec = (embedding::text)::vector
  where embedding is not null and embedding_vec is null and jsonb_array_length(embedding) = 1024;
create index if not exists candidates_embedding_vec_hnsw
  on candidates using hnsw (embedding_vec vector_cosine_ops);
-- Applicant self-service withdrawal (careers portal). Non-null = the candidate
-- pulled out; the row's status is also set to 'Rejected' so it leaves the active
-- recruiter pipeline, while this timestamp preserves that it was self-withdrawn
-- (vs recruiter-rejected).
alter table candidates add column if not exists withdrawn_at timestamptz;
-- Meta Lead Ads ingestion (source='Lead'). lead_meta_id is Meta's leadgen id used
-- to dedupe re-syncs. resume_upload_token backs the personal WhatsApp upload link
-- (${APP_URL}/u/<token>); the requested/submitted timestamps track that flow.
alter table candidates add column if not exists lead_meta_id text;
alter table candidates add column if not exists resume_upload_token text;
alter table candidates add column if not exists resume_requested_at timestamptz;
alter table candidates add column if not exists resume_submitted_at timestamptz;
create unique index if not exists candidates_lead_meta_id_idx on candidates(lead_meta_id) where lead_meta_id is not null;
create unique index if not exists candidates_resume_upload_token_idx on candidates(resume_upload_token) where resume_upload_token is not null;
-- Inbound résumé matching: keep the "lead still awaiting a résumé" subset small &
-- fast so a WhatsApp reply can be matched to its candidate by phone.
create index if not exists candidates_pending_resume_idx
  on candidates (resume_requested_at desc nulls last)
  where resume_url is null and deleted_at is null;
-- Pipeline board: exact per-stage counts and job+status filtered lists stay fast
-- even when a single job holds a very large candidate pool.
create index if not exists candidates_job_status_idx
  on candidates (job_id, status)
  where deleted_at is null;

-- ---------------------------------------------------------------------------
--  notifications
-- ---------------------------------------------------------------------------
create table if not exists notifications (
  id          uuid primary key default gen_random_uuid(),
  title       text default '',
  message     text not null,
  sender      uuid references users(id) on delete set null,
  sender_name text default 'Admin',
  target_type text not null check (target_type in ('all','role','user')),
  target_role text check (target_role in ('Admin','Recruiter','Hiring Manager')),
  target_user uuid references users(id) on delete cascade,
  read_by     uuid[] not null default '{}',      -- user ids who have read it
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists notifications_created_at_idx on notifications(created_at desc);

-- ---------------------------------------------------------------------------
--  settings (single row, id = 1)
-- ---------------------------------------------------------------------------
create table if not exists settings (
  id           integer primary key default 1,
  departments  text[]  not null default '{}',
  locations    text[]  not null default '{}',
  min_ai_score integer not null default 60,
  ai_provider  text    not null default 'mock',
  ai_api_key   text    not null default '',
  ai_model     text    not null default '',
  retention_days integer not null default 0, -- 0 = keep forever; >0 auto-purges old candidates (GDPR)
  updated_by   uuid references users(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint settings_singleton check (id = 1)
);
-- For installs created before the ai_model column existed:
alter table settings add column if not exists ai_model text not null default '';

alter table settings add column if not exists retention_days integer not null default 0;

-- Meta Lead Ads + WhatsApp integration (auto-ingest job leads, request résumés).
-- Tokens are stored ENCRYPTED at rest via utils/secretCrypto (same as ai_api_key);
-- the controller masks them and never returns raw values to clients.
alter table settings add column if not exists meta_access_token text not null default '';   -- Page access token (leads_retrieval)
alter table settings add column if not exists meta_page_id text not null default '';
alter table settings add column if not exists meta_graph_version text not null default 'v21.0';
alter table settings add column if not exists meta_last_synced_at timestamptz;               -- global display only
alter table settings add column if not exists whatsapp_access_token text not null default ''; -- may equal the Meta token
alter table settings add column if not exists whatsapp_phone_number_id text not null default '';
alter table settings add column if not exists whatsapp_template_name text not null default '';
-- Inbound WhatsApp webhook (candidate replies with their résumé in-chat).
-- verify_token is the subscription handshake string; app_secret verifies the
-- X-Hub-Signature-256 HMAC on incoming events. Both encrypted at rest.
alter table settings add column if not exists whatsapp_verify_token text not null default '';
alter table settings add column if not exists whatsapp_app_secret text not null default '';

-- The backend seeds the single settings row (with sensible default departments
-- and locations) on first read, so no INSERT is required here.

-- ---------------------------------------------------------------------------
--  audit_log — accountability trail (who did what). No FK to users so entries
--  survive even if the actor is later deleted.
-- ---------------------------------------------------------------------------
create table if not exists audit_log (
  id          uuid primary key default gen_random_uuid(),
  actor_id    uuid,
  actor_name  text,
  actor_role  text,
  action      text not null,        -- e.g. 'user.create', 'candidate.delete', 'settings.ai_key.update'
  entity_type text,                 -- user | candidate | job | settings | auth
  entity_id   text,
  summary     text,                 -- human-readable one-liner
  meta        jsonb not null default '{}',
  created_at  timestamptz not null default now()
);
create index if not exists audit_log_created_at_idx on audit_log(created_at desc);
create index if not exists audit_log_action_idx on audit_log(action);
create index if not exists audit_log_entity_idx on audit_log(entity_type);

-- ---------------------------------------------------------------------------
--  search_candidates — SQL-side filtered pagination for the recruiter candidate
--  list. Pushes every heavy filter (job, status, min AI score, skill, free-text
--  search, AI verdict) into Postgres and returns ONE page + the full match count,
--  so the API never loads the whole candidates table into the Node process.
--  Returns each row as jsonb (to_jsonb) so it stays in sync with the table shape
--  without re-declaring every column. Ordered newest-first.
-- ---------------------------------------------------------------------------
create or replace function search_candidates(
  p_job_id   uuid    default null,
  p_status   text    default null,
  p_min_score integer default 0,
  p_search   text    default null,
  p_skill    text    default null,
  p_verdict  text    default null,
  p_limit    integer default 25,
  p_offset   integer default 0
) returns table (candidate jsonb, total_count bigint)
language sql stable as $$
  with filtered as (
    select c.*
    from candidates c
    where c.deleted_at is null
      and (p_job_id is null or c.job_id = p_job_id)
      and (p_status is null or c.status = p_status)
      and (p_verdict is null or (c.ai_analysis->>'screeningVerdict') = p_verdict)
      and (coalesce(p_min_score, 0) = 0
           or coalesce(nullif(c.ai_analysis->>'overallScore','')::numeric, 0) >= p_min_score)
      and (p_skill is null or exists (
             select 1 from unnest(c.skills) sk where sk ilike '%' || p_skill || '%'))
      and (p_search is null or (
             c.name  ilike '%' || p_search || '%'
             or c.email ilike '%' || p_search || '%'
             or exists (select 1 from unnest(c.skills) sk where sk ilike '%' || p_search || '%')
             or exists (
                  select 1 from jsonb_array_elements(
                    case when jsonb_typeof(c.experience) = 'array' then c.experience else '[]'::jsonb end) e
                  where (e->>'company') ilike '%' || p_search || '%'
                     or (e->>'title')   ilike '%' || p_search || '%')
      ))
  )
  select to_jsonb(f) as candidate, count(*) over() as total_count
  from filtered f
  -- Best-first (highest AI score), newest as the tiebreak — matches the list UX
  -- so page 1 is the strongest candidates, not just the most recent.
  order by coalesce(nullif(f.ai_analysis->>'overallScore','')::numeric, 0) desc, f.created_at desc
  limit greatest(coalesce(p_limit, 25), 1)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

-- ---------------------------------------------------------------------------
--  match_candidates — pgvector nearest-neighbour search for cross-role
--  recommendations. Returns the top-K analysed candidates most semantically
--  similar to a job's embedding, using the HNSW index — so the recommendation
--  engine never loads the whole pool + every embedding into Node. The heavy
--  `embedding`/`embedding_vec` columns are stripped from the payload (the cosine
--  `similarity` is returned instead). p_job_embedding is the pgvector text
--  form, e.g. '[0.1,0.2,...]'.
-- ---------------------------------------------------------------------------
create or replace function match_candidates(
  p_job_embedding text,
  p_limit integer default 250
) returns table (candidate jsonb, similarity double precision)
language sql stable as $$
  select (to_jsonb(c) - 'embedding' - 'embedding_vec') as candidate,
         1 - (c.embedding_vec <=> (p_job_embedding)::vector) as similarity
  from candidates c
  where c.deleted_at is null
    and c.embedding_vec is not null
    and c.analysis_status = 'completed'
  order by c.embedding_vec <=> (p_job_embedding)::vector
  limit greatest(coalesce(p_limit, 250), 1)
$$;

-- ============================================================================
--  AI VIDEO INTERVIEWS + GOOGLE SHEET SYNC
-- ============================================================================
-- Job: interview automation settings, and an optional live Google Sheet of leads.
alter table jobs add column if not exists interview_config jsonb not null default '{}';
alter table jobs add column if not exists google_sheet_id text;
alter table jobs add column if not exists google_sheet_gid text;
alter table jobs add column if not exists google_sheet_synced_at timestamptz; -- null = first sync pending
alter table jobs add column if not exists google_sheet_status text;           -- last outcome, shown to admins
alter table jobs add column if not exists google_sheet_locked_at timestamptz; -- set while one run is reading it

alter table settings add column if not exists google_service_account text not null default '';        -- encrypted JSON key
alter table settings add column if not exists whatsapp_interview_template_name text not null default '';
alter table settings add column if not exists transcription_api_key text not null default '';         -- encrypted

-- Every sheet row already handled, as a hash of the person's email/phone. Keeps
-- a deleted or erased lead from being re-imported by the next poll without
-- keeping their contact details.
create table if not exists sheet_lead_ledger (
  job_id     uuid not null references jobs(id) on delete cascade,
  row_key    text not null,
  created_at timestamptz not null default now(),
  primary key (job_id, row_key)
);

-- One row per invitation. This table is also the work queue: 'queued' rows wait
-- for an invite to be sent, 'submitted' rows wait to be transcribed and scored.
create table if not exists video_interviews (
  id               uuid primary key default gen_random_uuid(),
  candidate_id     uuid not null references candidates(id) on delete cascade,
  job_id           uuid not null references jobs(id) on delete cascade,
  status           text not null default 'queued'
                   check (status in ('queued','invited','in_progress','submitted','completed','failed','expired')),
  questions        jsonb not null default '[]',
  config           jsonb not null default '{}',  -- timing rules frozen at invite time
  current_question integer not null default 0,
  invite_channels  text[] not null default '{}',
  invited_at       timestamptz,
  expires_at       timestamptz,
  consent_at       timestamptz,
  started_at       timestamptz,
  submitted_at     timestamptz,
  evaluated_at     timestamptz,
  score            integer,
  evaluation       jsonb not null default '{}',
  integrity        jsonb not null default '{}',
  attempts         integer not null default 0,
  next_attempt_at  timestamptz not null default now(),
  locked_at        timestamptz,
  last_error       text,
  created_by       uuid references users(id) on delete set null, -- null = invited automatically
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
-- A link can be started once, by one open page (session_id). Someone who needs
-- another asks for it, and a recruiter's approval raises link_version, which
-- changes the link and disables the old one.
alter table video_interviews add column if not exists session_id text;
alter table video_interviews add column if not exists link_version integer not null default 1;
alter table video_interviews add column if not exists link_request text not null default ''
  check (link_request in ('','pending','rejected'));
alter table video_interviews add column if not exists link_request_reason text;
alter table video_interviews add column if not exists link_requested_at timestamptz;
-- One interview per application: makes automatic invites idempotent.
create unique index if not exists video_interviews_candidate_idx on video_interviews(candidate_id, job_id);
create index if not exists video_interviews_queue_idx on video_interviews(status, next_attempt_at)
  where status in ('queued','submitted');
create index if not exists video_interviews_rank_idx on video_interviews(job_id, score desc nulls last);
create index if not exists video_interviews_expiry_idx on video_interviews(expires_at)
  where status in ('invited','in_progress');

create table if not exists video_interview_answers (
  interview_id   uuid not null references video_interviews(id) on delete cascade,
  question_index integer not null,
  started_at     timestamptz not null default now(), -- when the question was revealed
  recorded_at    timestamptz,                        -- when recording ended
  completed_at   timestamptz,
  video_path     text,
  duration_ms    integer,
  late           boolean not null default false,
  transcript     text,
  primary key (interview_id, question_index)
);

create table if not exists video_interview_events (
  id             bigint generated always as identity primary key,
  interview_id   uuid not null references video_interviews(id) on delete cascade,
  question_index integer,
  type           text not null,
  duration_ms    integer not null default 0,
  occurred_at    timestamptz not null default now()
);
-- Where in the answer's recording it happened; null when that is not known.
alter table video_interview_events add column if not exists at_ms integer;
create index if not exists video_interview_events_interview_idx on video_interview_events(interview_id);

-- Recordings must go when the person's data goes. Candidates are removed from
-- many places (trash, retention, erasure, job cascade), so the database records
-- each orphaned file here and the worker deletes it from storage.
create table if not exists storage_deletions (
  id         bigint generated always as identity primary key,
  path       text not null,
  created_at timestamptz not null default now()
);
create or replace function queue_interview_video_deletion() returns trigger
language plpgsql as $$
begin
  if old.video_path is not null
     and (tg_op = 'DELETE' or new.video_path is distinct from old.video_path) then
    insert into storage_deletions(path) values (old.video_path);
  end if;
  return null;
end $$;
drop trigger if exists video_answer_file_cleanup on video_interview_answers;
create trigger video_answer_file_cleanup
  after delete or update of video_path on video_interview_answers
  for each row execute function queue_interview_video_deletion();

-- Atomically lease one job. SKIP LOCKED lets any number of workers run without
-- two of them taking the same interview; an expired lease is picked up again.
create or replace function claim_video_interview(p_status text, p_lease_minutes integer default 20)
returns setof video_interviews
language sql volatile as $$
  update video_interviews set
    locked_at = now(), attempts = attempts + 1, updated_at = now()
  where id = (
    select v.id from video_interviews v
    join candidates c on c.id = v.candidate_id and c.deleted_at is null
    where v.status = p_status
      and v.next_attempt_at <= now()
      and (v.locked_at is null or v.locked_at < now() - make_interval(mins => p_lease_minutes))
    order by v.next_attempt_at
    limit 1
    for update of v skip locked
  )
  returning *;
$$;

-- Recruiter ranking list (hides trashed candidates).
create or replace view video_interview_list with (security_invoker = true) as
  select v.id, v.candidate_id, v.job_id, v.status, v.score, v.integrity, v.evaluation,
         v.invite_channels, v.invited_at, v.expires_at, v.started_at, v.submitted_at,
         v.evaluated_at, v.last_error, v.created_at,
         c.name as candidate_name, c.email as candidate_email, c.phone as candidate_phone,
         coalesce(nullif(c.ai_analysis->>'overallScore','')::numeric, 0) as resume_score,
         j.title as job_title,
         v.link_request, v.link_request_reason, v.link_requested_at
  from video_interviews v
  join candidates c on c.id = v.candidate_id and c.deleted_at is null
  join jobs j on j.id = v.job_id;

-- Private bucket for recordings. The size and type limits are enforced by
-- Storage itself, since browsers upload to it directly.
do $$ begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('interview-videos', 'interview-videos', false, 26214400, array['video/webm','video/mp4'])
    on conflict (id) do update set
      public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
  end if;
end $$;

-- ---------------------------------------------------------------------------
--  Deleting résumé files and portal accounts without a race
-- ---------------------------------------------------------------------------
-- A file is deleted from storage outside the database, so "nobody uses it" must
-- stay true from the check until long after the delete. release_resume_file()
-- retires the name for good: from that commit on, the trigger refuses any row,
-- from any writer, that points at it. Names are random and never reused.
create table if not exists retired_resume_files (
  name       text primary key,
  retired_at timestamptz not null default now()
);
alter table retired_resume_files enable row level security;

-- The file name in a link, ignoring the kind of link, its token and letter case.
-- '%' means it can't be told (an encoded name in a storage link).
create or replace function resume_file_name(p_url text) returns text
language sql immutable as $$
  select case when u like '%/object/%' and n like '%\%%' then '%' else n end
  from (select u, regexp_replace(regexp_replace(u, '[?#].*$', ''), '^.*/', '') as n
        from (select lower(replace(regexp_replace(coalesce(p_url, ''), '[[:space:][:cntrl:]]', '', 'g'), '\', '/')) as u) a) b
$$;

-- Both sides take the same lock, then look. Each look must see what the other
-- side just committed, which only READ COMMITTED (the default) guarantees.
create or replace function lock_resume_files() returns void
language plpgsql volatile as $$
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'résumé file links can only be changed in READ COMMITTED transactions';
  end if;
  perform pg_advisory_xact_lock(hashtext('resume_files'));
end $$;

create or replace function refuse_retired_resume_file() returns trigger
language plpgsql as $$
declare v_name text := resume_file_name(new.resume_url);
begin
  if v_name = '' then return new; end if;
  perform lock_resume_files();
  if v_name = '%' or exists (select 1 from retired_resume_files where name = v_name) then
    raise exception 'this résumé file was deleted or its link is not valid' using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists candidates_resume_file_guard on candidates;
create trigger candidates_resume_file_guard before insert or update of resume_url on candidates
  for each row execute function refuse_retired_resume_file();
alter table candidates enable always trigger candidates_resume_file_guard;
drop trigger if exists applicants_resume_file_guard on applicants;
create trigger applicants_resume_file_guard before insert or update of resume_url on applicants
  for each row execute function refuse_retired_resume_file();
alter table applicants enable always trigger applicants_resume_file_guard;

-- Files people sent to the WhatsApp number. A phone number doesn't prove who sent
-- one, so it waits here, linked to nobody, until a recruiter chooses the application.
-- Handled rows keep only the message ID, so a repeated delivery is not taken twice.
create table if not exists chat_files (
  id          uuid primary key default gen_random_uuid(),
  message_id  text not null unique,
  status      text not null default 'waiting' check (status in ('waiting','attached','closed')),
  from_phone  text not null default '',
  file_name   text not null default '',
  resume_url  text,
  received_at timestamptz not null default now()
);
create index if not exists chat_files_waiting_idx on chat_files(received_at) where status = 'waiting';
alter table chat_files enable row level security;
revoke all on chat_files from public, anon, authenticated;
drop trigger if exists chat_files_resume_file_guard on chat_files;
create trigger chat_files_resume_file_guard before insert or update of resume_url on chat_files
  for each row execute function refuse_retired_resume_file();
alter table chat_files enable always trigger chat_files_resume_file_guard;

-- Move a waiting file to the application a recruiter chose. Never replaces a résumé.
create or replace function attach_chat_file(p_file uuid, p_candidate uuid) returns text
language plpgsql volatile as $$
declare v_url text;
begin
  select resume_url into v_url from chat_files where id = p_file and status = 'waiting' for update;
  if v_url is null then return 'gone'; end if;
  update candidates set resume_url = v_url, analysis_status = 'pending', analysis_error = null,
    resume_submitted_at = now(), updated_at = now()
  where id = p_candidate and deleted_at is null and coalesce(resume_url, '') = '' and resume_submitted_at is null;
  if not found then return 'unavailable'; end if;
  update chat_files set status = 'attached', from_phone = '', file_name = '', resume_url = null where id = p_file;
  return 'attached';
end $$;

-- True when no applicant, account or waiting chat file uses the file. With p_retire, the name is
-- also retired, and only then may the file be deleted from storage.
create or replace function release_resume_file(p_url text, p_retire boolean) returns boolean
language plpgsql volatile as $$
declare v_name text := resume_file_name(p_url);
begin
  if v_name in ('', '%') then return false; end if;
  perform lock_resume_files();
  if exists (select 1 from candidates where resume_file_name(resume_url) in (v_name, '%'))
     or exists (select 1 from applicants where resume_file_name(resume_url) in (v_name, '%'))
     or exists (select 1 from chat_files where resume_file_name(resume_url) in (v_name, '%')) then
    return false;
  end if;
  if p_retire then
    insert into retired_resume_files(name) values (v_name) on conflict do nothing;
  end if;
  return true;
end $$;

-- Every current record holding one of these phones (last ten digits) or emails
-- (lower case). One statement, so one consistent snapshot however busy the table
-- is, and one JSON value, so a cap on rows per reply can't quietly shorten it.
create or replace function contact_matches(p_phones text[], p_emails text[]) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'name', name, 'email', email, 'phone', phone,
    'applicant_id', applicant_id, 'applicant_linked_at', applicant_linked_at, 'contact_hold', contact_hold)), '[]')
  from candidates
  where deleted_at is null
    and (right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 10) = any(p_phones)
      or lower(btrim(email, E' \t\r\n')) = any(p_emails))
$$;

-- Delete a portal account. Locking its row first makes a new application wait
-- (the foreign key needs that row), so none can be linked, and then silently
-- unlinked by ON DELETE SET NULL, between the count and the delete.
-- Returns status 'deleted', 'linked' (kept, applications still use it) or 'missing'.
create or replace function delete_portal_account(p_id uuid, p_unlink boolean)
returns table (status text, linked integer, email text, resume_url text)
language plpgsql volatile as $$
declare v_account applicants; v_linked integer;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'portal accounts can only be deleted in READ COMMITTED transactions';
  end if;
  select * into v_account from applicants a where a.id = p_id for update;
  if not found then return query select 'missing', 0, null::text, null::text; return; end if;
  select count(*) into v_linked from candidates c where c.applicant_id = p_id;
  if v_linked > 0 and not p_unlink then
    return query select 'linked', v_linked, null::text, null::text; return;
  end if;
  delete from applicants a where a.id = p_id;
  return query select 'deleted', v_linked, v_account.email, v_account.resume_url;
end $$;

-- Daily limits (UTC): all AI requests together, and applications per account or per
-- email typed by a guest (stored as a hash). Limits on load, not a record of who
-- applied. One statement counts and checks, so simultaneous requests on any server
-- each get their own number.
create table if not exists daily_usage (
  bucket text not null,
  day    date not null,
  used   integer not null,
  primary key (bucket, day)
);
alter table daily_usage enable row level security;
revoke all on daily_usage from public, anon, authenticated;

-- The caller's number for today, or p_max + 1 when the day is full.
create or replace function take_daily_slot(p_bucket text, p_max integer) returns integer
language plpgsql volatile as $$
declare v_used integer;
begin
  insert into daily_usage as u (bucket, day, used) values (p_bucket, (now() at time zone 'utc')::date, 1)
    on conflict (bucket, day) do update set used = u.used + 1 where u.used < p_max
    returning u.used into v_used;
  return coalesce(v_used, p_max + 1);
end $$;

-- Delete a job with everyone in it, returning their résumé links so the files can
-- be accounted for. Locking the job first makes a new application wait, so none
-- can be deleted unseen. Null when there is no such job.
create or replace function delete_job(p_id uuid) returns jsonb
language plpgsql volatile as $$
declare v_result jsonb;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'jobs can only be deleted in READ COMMITTED transactions';
  end if;
  perform 1 from jobs where id = p_id for update;
  if not found then return null; end if;
  with gone as (delete from candidates where job_id = p_id returning resume_url)
  select jsonb_build_object('candidates', count(*), 'resume_urls', coalesce(jsonb_agg(resume_url) filter (where resume_url is not null), '[]'))
    into v_result from gone;
  delete from jobs where id = p_id;
  return v_result;
end $$;

-- Server only. Postgres lets every role (PUBLIC) call a new function unless told
-- otherwise. They also run with the caller's own rights, never the owner's, so
-- table grants and row level security would still stop anyone else.
revoke all on function resume_file_name(text), lock_resume_files(), refuse_retired_resume_file(),
  release_resume_file(text, boolean), contact_matches(text[], text[]), delete_portal_account(uuid, boolean), delete_job(uuid), take_daily_slot(text, integer), attach_chat_file(uuid, uuid)
  from public, anon, authenticated;
grant execute on function resume_file_name(text), lock_resume_files(), refuse_retired_resume_file(),
  release_resume_file(text, boolean), contact_matches(text[], text[]), delete_portal_account(uuid, boolean), delete_job(uuid), take_daily_slot(text, integer), attach_chat_file(uuid, uuid)
  to service_role;
grant select, insert on retired_resume_files to service_role;
grant select, insert, update, delete on chat_files to service_role;
grant select, insert, update, delete on daily_usage to service_role;

-- One reminder per person for a missing CV, and one for an unstarted interview.
alter table candidates       add column if not exists reminded_at timestamptz;
alter table video_interviews add column if not exists reminded_at timestamptz;
-- Null = reminders are off. Only people first messaged after this time get one.
alter table settings add column if not exists reminders_enabled_at timestamptz;
alter table settings add column if not exists reminder_hours integer not null default 24;

-- One thank-you after a finished interview. An empty message name = off.
alter table video_interviews add column if not exists thanked_at timestamptz;
alter table settings add column if not exists whatsapp_thanks_template_name text not null default '';

-- Private links: choosing a meeting time, and answering a job offer.
create table if not exists candidate_links (
  id           uuid primary key default gen_random_uuid(),
  candidate_id uuid not null references candidates(id) on delete cascade,
  job_id       uuid not null references jobs(id) on delete cascade,
  kind         text not null check (kind in ('meeting','offer')),
  token        text not null unique,
  details      jsonb not null default '{}',
  status       text not null default 'open' check (status in ('open','accepted','declined','cancelled')),
  chosen_slot  timestamptz,
  answered_at  timestamptz,
  expires_at   timestamptz not null,
  created_by   uuid references users(id) on delete set null,
  created_at   timestamptz not null default now()
);
create index if not exists candidate_links_candidate_idx on candidate_links(candidate_id);
-- Each time can be taken once per job.
create unique index if not exists candidate_links_slot_idx on candidate_links(job_id, chosen_slot)
  where kind = 'meeting' and status = 'accepted';
alter table candidate_links enable row level security;
revoke all on candidate_links from public, anon, authenticated;
grant select, insert, update, delete on candidate_links to service_role;

-- Where each person is in the hiring flow, and what staff need to do next (null =
-- nothing; we are waiting for them or for the portal). The steps are worked out
-- from what has happened, so there is nothing to keep in step by hand.
create or replace view candidate_steps with (security_invoker = true) as
  select s.*,
         case s.step when 'cv' then s.resume_score when 'interview' then s.interview_score
                     when 'final' then coalesce(s.interview_score, s.resume_score) end as rank_score,
         case s.step
           when 'waiting' then case when s.contact_hold is not null then 'check_contact'
                                    when s.resume_requested_at is null then 'ask_cv' end
           when 'cv' then case s.analysis_status when 'failed' then 'cv_failed' when 'rejected' then 'check_file'
                               when 'completed' then case when s.misses_must_have then 'check_answers' else 'invite' end end
           when 'interview' then case when s.link_request = 'pending' then 'approve_link'
                                      else case s.interview_status when 'completed' then 'review'
                                           when 'failed' then 'score_failed' when 'expired' then 'link_expired' end end
           when 'final' then case when s.offer_accepted then 'mark_hired' end
         end as todo
  from (
    select c.id, c.job_id, c.name, c.status, c.analysis_status, c.contact_hold, c.resume_requested_at, c.created_at,
           nullif(c.ai_analysis->>'overallScore','')::numeric as resume_score,
           c.screening_answers @> '[{"mustHave": true, "met": false}]' as misses_must_have,
           v.id as interview_id, v.status as interview_status, v.score::numeric as interview_score,
           v.integrity->>'level' as integrity_level, v.link_request,
           exists (select 1 from candidate_links l where l.candidate_id = c.id and l.job_id = c.job_id
                     and l.kind = 'offer' and l.status = 'accepted') as offer_accepted,
           case when c.status = 'Rejected' or c.withdrawn_at is not null then 'closed'
                when c.status = 'Hired' then 'hired'
                when c.status in ('Interview','Technical Round','HR Round','Offer') then 'final'
                when v.id is not null then 'interview'
                when c.resume_url is null and c.source in ('Lead','Sheet') then 'waiting'
                else 'cv' end as step
    from candidates c
    left join video_interviews v on v.candidate_id = c.id and v.job_id = c.job_id
    where c.deleted_at is null
  ) s;

create or replace function workflow_counts() returns table (job_id uuid, step text, todo text, people bigint)
language sql stable as $$
  select s.job_id, s.step, s.todo, count(*) from candidate_steps s group by 1, 2, 3
$$;
revoke all on candidate_steps from public, anon, authenticated;
revoke all on function workflow_counts() from public, anon, authenticated;
grant select on candidate_steps to service_role;
grant execute on function workflow_counts() to service_role;

alter table sheet_lead_ledger       enable row level security;
alter table video_interviews        enable row level security;
alter table video_interview_answers enable row level security;
alter table video_interview_events  enable row level security;
alter table storage_deletions       enable row level security;


-- ===========================================================================
--  ROW LEVEL SECURITY — lock the tables against the public API roles
-- ===========================================================================
--  Why this exists (it supersedes the "RLS is left disabled" note at the top
--  of this file):
--
--  Supabase exposes every table in `public` through PostgREST, and the project's
--  `anon` key is DESIGNED to be shipped in client code — it is not a secret.
--  New projects also grant `anon` / `authenticated` table privileges by default.
--  With RLS disabled those grants apply unfiltered, so anyone holding that
--  publishable key could read and write every candidate, résumé URL, applicant
--  account and audit row directly, completely bypassing this application's JWT
--  and role checks.
--
--  The backend authenticates with the SERVICE ROLE key, which carries BYPASSRLS.
--  So enabling RLS with NO policies costs the app nothing — every server query
--  keeps working exactly as before — while reducing the anon/authenticated roles
--  to zero access. Deny-by-default: adding a table later is safe by omission.
--
--  Re-runnable: enabling RLS twice and revoking a privilege twice are both no-ops.
-- ---------------------------------------------------------------------------
alter table users         enable row level security;
alter table applicants    enable row level security;
alter table jobs          enable row level security;
alter table candidates    enable row level security;
alter table notifications enable row level security;
alter table settings      enable row level security;
alter table audit_log     enable row level security;

-- Belt and braces: strip the default PostgREST grants as well, so the tables are
-- unreachable for those roles even if RLS were ever switched off again.
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated;

-- And stop future tables/functions from silently re-granting themselves.
alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;

--  NOTE — storage is configured separately: the résumé bucket must be set to
--  PRIVATE in the Supabase dashboard (Storage → bucket → Public = off). The app
--  never hands out a permanent object URL; it mints short-lived signed URLs via
--  StorageService.getSignedUrl behind authenticated, ownership-checked endpoints.
