// The steps that could race (two deletions and the shared-contact check), run against a real Postgres with the real
// schema. Starts its own empty, private server in a temporary folder (no network
// port) and removes it afterwards. Skipped where Postgres isn't installed.
const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
process.env.SUPABASE_URL = 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
const { Client } = require('pg');
let rpc = async () => { throw new Error('The test database is not ready'); };
globalThis.fetch = async () => { throw new Error('This test must not use the network'); };
// Refuse to touch any database except the one this file just created.
const assertIsolated = async (c) => {
  const { rows: [r] } = await c.query("select current_setting('data_directory') d, current_setting('listen_addresses') l, inet_server_addr() a");
  if (!dir || fs.realpathSync(r.d) !== fs.realpathSync(`${dir}/data`) || r.l !== '' || r.a !== null) throw new Error('Not the throwaway test database');
};
require('../config/supabase').getClient = () => ({ rpc: (...args) => rpc(...args) }); // before anything loads it
const Storage = require('../services/storageService');
const ResumeFiles = require('../services/resumeFiles');
const ApplicantRepo = require('../models/applicantRepo');
const CandidateRepo = require('../models/candidateRepo');
const JobRepo = require('../models/jobRepo');

const bin = ['/opt/homebrew/opt/postgresql@16/bin', '/usr/lib/postgresql/16/bin', ...(process.env.PATH || '').split(':')]
  .find((d) => fs.existsSync(path.join(d, 'initdb')));
const skip = bin ? false : 'Postgres is not installed';
const run = (cmd, args) => execFileSync(path.join(bin, cmd), args, { env: { PATH: process.env.PATH, LC_ALL: 'en_US.UTF-8' }, stdio: 'ignore', timeout: 30000 });

let dir;
let started = false;
const open = [];
const connect = async () => {
  if (!started) throw new Error('The test database is not running');
  const c = new Client({ host: dir, port: 5432, password: 'unused', user: 'postgres', database: 'postgres', statement_timeout: 8000 });
  c.on('error', () => {});
  await c.connect();
  open.push(c);
  await assertIsolated(c);
  return c;
};
let app; // the application's connection
let other; // somebody else writing at the same moment
let job;
before(async () => {
  if (skip) return;
  dir = fs.mkdtempSync('/tmp/erase-'); // short: socket paths have a length limit
  run('initdb', ['-D', `${dir}/data`, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8']);
  run('pg_ctl', ['-D', `${dir}/data`, '-w', '-t', '20', '-l', `${dir}/log`, '-o', `-k ${dir} -c listen_addresses=''`, 'start']);
  started = true;
  app = await connect();
  other = await connect();
  // Same roles and generous defaults as a Supabase project.
  await app.query(`create role anon; create role authenticated; create role stranger; create role service_role bypassrls;
    grant usage on schema public to anon, authenticated, stranger, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;`);
  const full = fs.readFileSync(path.join(__dirname, '../db/schema.sql'), 'utf8');
  // Everything except similarity search, which needs the pgvector add-on.
  const schema = full
    .replace(/create extension if not exists vector;[\s\S]*?vector_cosine_ops\);/, '')
    .replace(/create or replace function match_candidates\([\s\S]*?\$\$;/, '');
  assert.match(schema, /release_resume_file/);
  await app.query(schema);
  await app.query(schema); // safe to run again
  job = (await app.query("insert into jobs(title, department, description, experience, location) values ('Test', 'Test', 'Test', 'Test', 'Test') returning id")).rows[0].id;
  rpc = async (fn, args) => {
    const keys = Object.keys(args);
    try {
      const { rows } = await app.query(`select * from ${fn}(${keys.map((k, i) => `${k} => $${i + 1}`)})`, Object.values(args));
      return { data: fn === 'delete_portal_account' ? rows : rows[0][fn], error: null };
    } catch (error) { return { data: null, error }; }
  };
});
after(async () => {
  await Promise.all(open.map((c) => c.end().catch(() => {})));
  if (started) run('pg_ctl', ['-D', `${dir}/data`, '-m', 'immediate', '-w', '-t', '20', 'stop']);
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

const file = () => `http://localhost/storage/v1/object/public/resumes/resume-${randomUUID()}.pdf`;
const addRecord = (c, url, account = null) => c.query("insert into candidates(job_id, name, email, resume_url, applicant_id) values ($1, 'Test', 'x@example.test', $2, $3) returning id", [job, url, account]);
const addAccount = async (url = null) => (await app.query("insert into applicants(name, email, password, resume_url) values ('Test', $1, 'x', $2) returning id", [`${randomUUID()}@example.test`, url])).rows[0].id;
// True once `c` is really waiting for a lock, so the overlap is not left to timing.
const waiting = async (c) => {
  const watch = await connect();
  for (let i = 0; i < 200; i += 1) {
    const { rows } = await watch.query("select 1 from pg_stat_activity where pid = $1 and wait_event_type = 'Lock'", [c.processID]);
    if (rows.length) return true;
    await new Promise((r) => { setTimeout(r, 20); });
  }
  return false;
};
const refused = /deleted or its link is not valid/;
const opts = { skip, timeout: 30000 };

test('file: no writer can start using it while it is being deleted from storage, or later', opts, async () => {
  const url = file();
  const account = await addAccount();
  const existing = (await addRecord(app, null)).rows[0].id;
  let tried = 0;
  const attempt = async () => {
    const signed = `${url.replace('/public/', '/sign/')}?token=x`;
    for (const u of [url, signed, url.toUpperCase(), url.replace('resume-', '%72esume-'), url.replace('/resumes/', '/resumes\\')]) {
      await assert.rejects(addRecord(other, u), refused);
      await assert.rejects(other.query('update candidates set resume_url = $1 where id = $2', [u, existing]), refused);
      await assert.rejects(other.query('update applicants set resume_url = $1 where id = $2', [u, account]), refused);
      tried += 1;
    }
  };
  mock.method(Storage, 'deleteResume', async () => { await attempt(); return true; }); // mid-delete
  assert.deepEqual(await ResumeFiles.removeUnused([url]), { removed: 1, inUse: 0, failed: [], elsewhere: 0 });
  await attempt(); // afterwards
  assert.equal(tried, 10);
  mock.restoreAll();
});

test('file: a record saved just before the check is seen, and the file is kept', opts, async () => {
  const url = file();
  const deleted = mock.method(Storage, 'deleteResume', async () => true);
  await other.query('begin');
  await addRecord(other, url); // not committed yet, so invisible to an ordinary check
  assert.equal((await app.query('select 1 from candidates where resume_url = $1', [url])).rows.length, 0);
  const removal = ResumeFiles.removeUnused([url]);
  assert.ok(await waiting(app));
  await other.query('commit');
  assert.deepEqual(await removal, { removed: 0, inUse: 1, failed: [], elsewhere: 0 });
  assert.equal(deleted.mock.callCount(), 0);
  mock.restoreAll();
});

test('file: kept when its use is uncertain or the database rule is unavailable', opts, async () => {
  const deleted = mock.method(Storage, 'deleteResume', async () => true);
  const why = mock.method(console, 'error', () => {});
  await app.query('begin isolation level repeatable read'); // could miss a newer record
  const r = await ResumeFiles.removeUnused([file()]);
  await app.query('rollback');
  assert.equal(r.failed.length, 1);
  assert.match(why.mock.calls[0].arguments[1], /READ COMMITTED/);
  await app.query('alter function release_resume_file(text, boolean) rename to gone');
  assert.equal((await ResumeFiles.removeUnused([file()])).failed.length, 1);
  assert.match(why.mock.calls[1].arguments[1], /release_resume_file.*does not exist/);
  await app.query('alter function gone(text, boolean) rename to release_resume_file');
  assert.equal(deleted.mock.callCount(), 0);
  mock.restoreAll();
});

test('file: outside links with encoded names still save', opts, async () => {
  await addRecord(app, 'https://files.example.test/My%20CV.pdf');
});

test('account: an application arriving during the delete keeps the account and its link', opts, async () => {
  const id = await addAccount();
  await other.query('begin');
  const record = (await addRecord(other, null, id)).rows[0].id;
  assert.equal((await app.query('select 1 from candidates where applicant_id = $1', [id])).rows.length, 0);
  const removal = ApplicantRepo.deleteAccount(id);
  assert.ok(await waiting(app));
  await other.query('commit');
  assert.equal((await removal).status, 'linked');
  assert.equal((await app.query('select applicant_id from candidates where id = $1', [record])).rows[0].applicant_id, id);
});

test('account: once the delete has started, a new application cannot attach to it', opts, async () => {
  const id = await addAccount();
  await app.query('begin');
  assert.equal((await ApplicantRepo.deleteAccount(id)).status, 'deleted');
  const late = assert.rejects(addRecord(other, null, id), /foreign key/);
  assert.ok(await waiting(other));
  await app.query('commit');
  await late;
});

test('account: a plain delete does unlink silently, which is why it is not used', opts, async () => {
  const id = await addAccount();
  const record = (await addRecord(app, null, id)).rows[0].id;
  await app.query('delete from applicants where id = $1', [id]);
  assert.equal((await app.query('select applicant_id from candidates where id = $1', [record])).rows[0].applicant_id, null);
});

test('account: an explicit account-only delete counts exactly what it unlinked', opts, async () => {
  const id = await addAccount();
  await addRecord(app, null, id);
  await other.query('begin');
  await addRecord(other, null, id);
  const removal = ApplicantRepo.deleteAccount(id, { unlink: true });
  assert.ok(await waiting(app));
  await other.query('commit');
  const r = await removal;
  assert.deepEqual([r.status, r.linked], ['deleted', 2]);
});

test('contact check: returns every match in one answer, in any format', opts, async () => {
  await app.query("insert into candidates(job_id, name, email, phone) select $1, 'Test', 'Many@Example.test ', '+91 00000-00042' from generate_series(1, 1500)", [job]);
  assert.equal((await CandidateRepo.listByContact({ phoneKeys: ['0000000042'] })).length, 1500);
  assert.equal((await CandidateRepo.listByContact({ emails: ['many@example.test'] })).length, 1500);
  assert.equal((await CandidateRepo.listByContact({ phoneKeys: ['0000000043'], emails: ['m_ny@example.test'] })).length, 0);
});

test('contact check: one snapshot, so a record swapped for another is never missed or doubled', opts, async () => {
  const swap = (await other.query("insert into candidates(job_id, name, email, phone) values ($1, 'Test', '', '0000000077') returning id", [job])).rows[0].id;
  let id = swap;
  let busy = true;
  let swaps = 0;
  const churn = (async () => {
    while (busy) {
      await other.query('begin');
      const next = (await other.query("insert into candidates(job_id, name, email, phone) values ($1, 'Test', '', '0000000077') returning id", [job])).rows[0].id;
      await other.query('delete from candidates where id = $1', [id]);
      await other.query('commit');
      id = next;
      swaps += 1;
    }
  })();
  const seen = [];
  for (let i = 0; i < 150; i += 1) seen.push((await CandidateRepo.listByContact({ phoneKeys: ['0000000077'] })).length);
  busy = false;
  await churn;
  assert.ok(swaps > 20);
  assert.deepEqual([...new Set(seen)], [1]);
});

test('contact check: a record not yet committed is invisible, so "no conflict" is not proof', opts, async () => {
  await other.query('begin');
  await other.query("insert into candidates(job_id, name, email, phone) values ($1, 'Test', '', '0000000088')", [job]);
  assert.equal((await CandidateRepo.listByContact({ phoneKeys: ['0000000088'] })).length, 0);
  await other.query('commit');
  assert.equal((await CandidateRepo.listByContact({ phoneKeys: ['0000000088'] })).length, 1);
});

// ---- daily limits and job deletion ----
test('limits: 200 requests at once over 10 connections get 60 different numbers, and the rest are refused', opts, async () => {
  const pool = await Promise.all(Array.from({ length: 10 }, connect)); // like ten separate servers
  const numbers = await Promise.all(Array.from({ length: 200 }, async (_, i) => (await pool[i % 10].query("select take_daily_slot('busy', 60) n")).rows[0].n));
  const ok = numbers.filter((n) => n <= 60).sort((a, b) => a - b);
  assert.deepEqual(ok, Array.from({ length: 60 }, (_, i) => i + 1)); // no gap and no repeat, so exactly 15 are within the AI limit
  assert.equal(numbers.filter((n) => n === 61).length, 140);
  const fresh = await connect(); // kept in the database, not in a server
  assert.equal((await fresh.query("select used from daily_usage where bucket = 'busy'")).rows[0].used, 60);
  assert.equal(await CandidateRepo.takeDailySlot('someone-else', 60), 1);
});

test('AI ceiling: 40 requests at once over 10 connections send exactly the limit', opts, async () => {
  const pool = await Promise.all(Array.from({ length: 10 }, connect));
  const single = rpc;
  let i = 0;
  rpc = async (fn, p) => ({ data: (await pool[(i += 1) % 10].query(`select ${fn}($1, $2) n`, [p.p_bucket, p.p_max])).rows[0].n, error: null });
  process.env.AI_DAILY_REQUEST_LIMIT = '7';
  const sentToAi = mock.method(require('axios'), 'post', async () => ({ data: {} }));
  const Budget = require('../services/aiBudget');
  const all = await Promise.allSettled(Array.from({ length: 40 }, () => Budget.post('http://localhost/fake', {})));
  rpc = single; delete process.env.AI_DAILY_REQUEST_LIMIT;
  assert.equal(sentToAi.mock.callCount(), 7);
  assert.equal(all.filter((r) => r.reason?.code === 'AI_BUDGET').length, 33);
  mock.restoreAll();
});

test('limits: a request waiting on another that fails takes the number it gave back', opts, async () => {
  await other.query('begin');
  assert.equal((await other.query("select take_daily_slot('undo', 60) n")).rows[0].n, 1);
  const second = CandidateRepo.takeDailySlot('undo', 60);
  assert.ok(await waiting(app));
  await other.query('rollback');
  assert.equal(await second, 1);
});

test('limits: a new day starts again', opts, async () => {
  await app.query("insert into daily_usage(bucket, day, used) values ('day', (now() at time zone 'utc')::date - 1, 60)");
  assert.equal(await CandidateRepo.takeDailySlot('day', 60), 1);
});

const addJob = async () => (await app.query("insert into jobs(title, department, description, experience, location) values ('Test', 'Test', 'Test', 'Test', 'Test') returning id")).rows[0].id;
const applyTo = (c, j, url) => c.query("insert into candidates(job_id, name, email, resume_url) values ($1, 'Test', 'x@example.test', $2)", [j, url]);

test('job: an application arriving during the delete is included, never lost unseen', opts, async () => {
  const j = await addJob();
  const [one, late] = [file(), file()];
  await applyTo(app, j, one);
  await other.query('begin');
  await applyTo(other, j, late);
  const removal = JobRepo.removeWithCandidates(j);
  assert.ok(await waiting(app));
  await other.query('commit');
  const r = await removal;
  assert.deepEqual([r.candidates, r.resumeUrls.sort()], [2, [one, late].sort()]);
  assert.equal(await JobRepo.removeWithCandidates(j), null);
});

test('job: once the delete has started, a new application is refused', opts, async () => {
  const j = await addJob();
  await other.query('begin');
  await other.query('select delete_job($1)', [j]);
  const late = applyTo(app, j, file()).then(() => null, (e) => e);
  assert.ok(await waiting(app));
  await other.query('commit');
  assert.equal((await late).code, '23503');
});

test('same form sent twice at once: the database keeps one', opts, async () => {
  const save = (c) => c.query("insert into candidates(job_id, name, email, lead_meta_id) values ($1, 'Test', 'x@example.test', 'apply:same')", [job]).then(() => 'saved', (e) => e.code);
  assert.deepEqual((await Promise.all([save(app), save(other)])).sort(), ['23505', 'saved']);
});

// ---- who may call the new database functions ----
const FUNCTIONS = ['resume_file_name(text)', 'lock_resume_files()', 'refuse_retired_resume_file()', 'release_resume_file(text,boolean)', 'contact_matches(text[],text[])', 'delete_portal_account(uuid,boolean)', 'delete_job(uuid)', 'take_daily_slot(text,integer)', 'attach_chat_file(uuid,uuid)', 'workflow_counts()'];
// Runs `work` as a role, then undoes everything it did.
const as = async (role, setup, work) => {
  await other.query('begin');
  try {
    if (setup) await other.query(setup);
    await other.query(`set local role ${role}`);
    return await work(other);
  } finally { await other.query('rollback'); }
};
const CALLS = {
  contact_matches: "select contact_matches(array['0000000099'], '{}') r",
  delete_portal_account: 'select status r from delete_portal_account($1, true)',
  delete_job: 'select delete_job($1) r',
  take_daily_slot: "select take_daily_slot('x', 60) r",
  attach_chat_file: 'select attach_chat_file($1, $1) r',
  release_resume_file: "select release_resume_file('/uploads/resume-x.pdf', true) r",
};
const seed = async () => {
  await app.query("insert into candidates(job_id, name, email, phone) values ($1, 'Test', '', '0000000099')", [job]);
  return addAccount();
};

test('access: only the server role may call them, and none runs with its owner\'s rights', opts, async () => {
  const { rows } = await app.query(`select f, r, has_function_privilege(r, f::regprocedure, 'execute') ok
    from unnest($1::text[]) f, unnest(array['anon', 'authenticated', 'stranger', 'service_role']) r`, [FUNCTIONS]);
  assert.equal(rows.length, 40);
  for (const x of rows) assert.equal(x.ok, x.r === 'service_role', `${x.r} ${x.f}`);
  const { rows: owners } = await app.query('select count(*)::int n from pg_proc where oid = any($1::regprocedure[]) and prosecdef', [FUNCTIONS]);
  assert.equal(owners[0].n, 0);
});

test('access: untrusted roles are refused, and nothing changes', opts, async () => {
  const id = await seed();
  for (const role of ['anon', 'authenticated', 'stranger']) {
    for (const [fn, sql] of Object.entries(CALLS)) {
      await assert.rejects(as(role, null, (c) => c.query(sql, sql.includes('$1') ? [id] : [])), new RegExp(`permission denied for function ${fn}`));
    }
    for (const table of ['candidates', 'applicants', 'retired_resume_files', 'daily_usage', 'chat_files', 'candidate_links', 'candidate_steps']) {
      if (table === 'candidate_steps') { await assert.rejects(as(role, null, (c) => c.query('select * from candidate_steps')), /permission denied/); continue; }
      await assert.rejects(as(role, null, (c) => c.query(`select * from ${table}`)), new RegExp(`permission denied for table ${table}`));
      await assert.rejects(as(role, null, (c) => c.query(`delete from ${table}`)), new RegExp(`permission denied for table ${table}`));
    }
  }
  assert.equal((await app.query('select 1 from applicants where id = $1', [id])).rows.length, 1);
});

test('access: each later layer holds if an earlier one is opened by mistake', opts, async () => {
  const id = await seed();
  const execute = 'grant execute on all functions in schema public to anon;';
  for (const sql of Object.values(CALLS)) { // functions opened: table grants still refuse
    await assert.rejects(as('anon', execute, (c) => c.query(sql, sql.includes('$1') ? [id] : [])), /permission denied for table/);
  }
  const tables = `${execute} grant all on all tables in schema public to anon;`; // tables opened too: row security hides every row
  assert.deepEqual((await as('anon', tables, (c) => c.query(CALLS.contact_matches))).rows[0].r, []);
  await assert.rejects(as('anon', tables, (c) => c.query(CALLS.take_daily_slot)), /row-level security/);
  assert.equal((await as('anon', tables, (c) => c.query(CALLS.delete_job, [job]))).rows[0].r, null);
  assert.equal((await as('anon', tables, (c) => c.query(CALLS.delete_portal_account, [id]))).rows[0].r, 'missing');
  assert.equal((await app.query('select 1 from applicants where id = $1', [id])).rows.length, 1);
});

test('access: the server role can do everything the app needs', opts, async () => {
  const id = await seed();
  await as('service_role', null, async (c) => {
    assert.ok((await c.query(CALLS.contact_matches)).rows[0].r.length >= 1);
    await addRecord(c, file(), id); // the trigger and its helpers run as the caller
    assert.equal((await c.query(CALLS.release_resume_file)).rows[0].r, true);
    assert.equal((await c.query(CALLS.delete_portal_account, [id])).rows[0].r, 'deleted');
    assert.equal((await c.query(CALLS.take_daily_slot)).rows[0].r, 1);
    const sent = (await c.query("insert into chat_files(message_id, resume_url) values ('role', $1) returning id", [file()])).rows[0].id;
    const lead = (await addRecord(c, null)).rows[0].id;
    assert.equal((await c.query('select attach_chat_file($1, $2) r', [sent, lead])).rows[0].r, 'attached');
    await c.query("delete from daily_usage where day < '2020-01-01'");
    assert.ok((await c.query(CALLS.delete_job, [job])).rows[0].r.candidates >= 1); // undone by as()
  });
});

test('hiring steps: each person is at one step, with the right next action', opts, async () => {
  const j = (await app.query("insert into jobs(title, department, description, experience, location) values ('Steps', 'T', 'T', 'T', 'T') returning id")).rows[0].id;
  const person = async (name, row = {}, interview, offer) => {
    const r = { job_id: j, name, email: '', source: 'Sheet', ...row };
    const keys = Object.keys(r);
    const { id } = (await app.query(`insert into candidates(${keys}) values (${keys.map((_, i) => `$${i + 1}`)}) returning id`, Object.values(r))).rows[0];
    if (interview) await app.query('insert into video_interviews(candidate_id, job_id, status, score, link_request) values ($1, $2, $3, $4, $5)', [id, j, interview[0], interview[1] ?? null, interview[2] || '']);
    if (offer) await app.query("insert into candidate_links(candidate_id, job_id, kind, token, status, expires_at) values ($1, $2, 'offer', $3, $4, now())", [id, j, randomUUID(), offer]);
  };
  const cv = () => ({ resume_url: file(), analysis_status: 'completed', ai_analysis: '{"overallScore": 70}' });
  await person('not asked'); await person('asked', { resume_requested_at: new Date() }); await person('held', { contact_hold: 'shared_phone' });
  await person('reading', { ...cv(), analysis_status: 'pending' }); await person('bad file', { ...cv(), analysis_status: 'rejected' }); await person('scored', cv());
  await person('typed in', { source: 'Manual' });
  await person('mismatch', { ...cv(), screening_answers: '[{"question":"Q","answer":"No","mustHave":true,"met":false}]' });
  await person('invited', cv(), ['invited']); await person('done', cv(), ['completed', 51]); await person('wants link', cv(), ['expired', null, 'pending']);
  await person('final', { ...cv(), status: 'HR Round' }, ['completed', 80]); await person('accepted', { ...cv(), status: 'Offer' }, ['completed', 80], 'accepted'); await person('declined', { ...cv(), status: 'Offer' }, null, 'declined');
  await person('hired', { ...cv(), status: 'Hired' }, ['completed', 80]); await person('no', { ...cv(), status: 'Rejected' }); await person('left', { ...cv(), withdrawn_at: new Date() }); await person('deleted', { deleted_at: new Date() });
  const { rows } = await app.query('select name, step, todo from candidate_steps where job_id = $1 order by created_at', [j]);
  assert.deepEqual(rows.map((r) => `${r.name}: ${r.step} ${r.todo || '-'}`), [
    'not asked: waiting ask_cv', 'asked: waiting -', 'held: waiting check_contact', 'reading: cv -', 'bad file: cv check_file', 'scored: cv invite', 'typed in: cv invite', 'mismatch: cv check_answers',
    'invited: interview -', 'done: interview review', 'wants link: interview approve_link', 'final: final -', 'accepted: final mark_hired', 'declined: final -', 'hired: hired -', 'no: closed -', 'left: closed -']);
  const total = async (c) => (await c.query('select sum(people)::int n from workflow_counts() where job_id = $1', [j])).rows[0].n;
  assert.equal(await total(app), 17);
  assert.equal(await as('service_role', null, total), 17);
  await app.query('delete from jobs where id = $1', [j]);
});

test('meeting time: two people choosing the same time at once, only one gets it', opts, async () => {
  const link = async () => (await app.query("insert into candidate_links(candidate_id, job_id, kind, token, expires_at) values ($1, $2, 'meeting', $3, now() + interval '1 day') returning id", [(await addRecord(app, null)).rows[0].id, job, randomUUID()])).rows[0].id;
  const [a, b] = [await link(), await link()];
  const choose = (c, id) => c.query("update candidate_links set status = 'accepted', chosen_slot = '2030-01-01T10:00:00Z' where id = $1 and status = 'open'", [id]).then(() => 'booked', (e) => e.code);
  assert.deepEqual((await Promise.all([choose(app, a), choose(other, b)])).sort(), ['23505', 'booked']);
  await app.query('delete from candidates where id in (select candidate_id from candidate_links)');
  assert.equal((await app.query('select 1 from candidate_links')).rows.length, 0); // links go with the person
});

const addChat = async (url = file()) => (await app.query('insert into chat_files(message_id, from_phone, file_name, resume_url) values ($1, $2, $3, $4) returning id', [randomUUID(), '0000000099', 'cv.pdf', url])).rows[0].id;
const place = (c, f, person) => c.query('select attach_chat_file($1, $2) r', [f, person]).then((r) => r.rows[0].r);

test('chat file: placed on one application only, then its phone, name and link are blank', opts, async () => {
  const url = file();
  const f = await addChat(url);
  const a = (await addRecord(app, null)).rows[0].id;
  const b = (await addRecord(app, null)).rows[0].id;
  await other.query('begin');
  assert.equal(await place(other, f, a), 'attached');
  const second = place(app, f, b); // at the same moment, for someone else
  assert.ok(await waiting(app));
  await other.query('commit');
  assert.equal(await second, 'gone');
  const { rows } = await app.query('select id, resume_url from candidates where id = any($1) and resume_url is not null', [[a, b]]);
  assert.deepEqual(rows, [{ id: a, resume_url: url }]);
  assert.deepEqual((await app.query('select status, from_phone, file_name, resume_url from chat_files where id = $1', [f])).rows, [{ status: 'attached', from_phone: '', file_name: '', resume_url: null }]);
});

test('chat file: an application with a résumé, or a deleted one, is left alone and the file still waits', opts, async () => {
  const f = await addChat();
  const own = file();
  const full = (await addRecord(app, own)).rows[0].id;
  const gone = (await addRecord(app, null)).rows[0].id;
  await app.query('update candidates set deleted_at = now() where id = $1', [gone]);
  for (const id of [full, gone, randomUUID()]) assert.equal(await place(app, f, id), 'unavailable');
  assert.equal((await app.query('select resume_url from candidates where id = $1', [full])).rows[0].resume_url, own);
  assert.equal((await app.query('select status from chat_files where id = $1', [f])).rows[0].status, 'waiting');
});

test('chat file: a waiting file counts as in use, and a deleted one cannot be used again', opts, async () => {
  const url = file();
  await addChat(url);
  const deleted = mock.method(Storage, 'deleteResume', async () => true);
  assert.equal((await ResumeFiles.removeUnused([url])).inUse, 1);
  assert.equal(deleted.mock.callCount(), 0);
  await app.query("update chat_files set status = 'closed', resume_url = null where resume_url = $1", [url]);
  assert.equal((await ResumeFiles.removeUnused([url])).removed, 1);
  await assert.rejects(addChat(url), refused);
  mock.restoreAll();
});
