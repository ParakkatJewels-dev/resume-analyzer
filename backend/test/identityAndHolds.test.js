// Who a record belongs to, and what a held record may look like or do. Runs the
// real code against a small in-memory database. Every person here is made up.
const { test, beforeEach, afterEach, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const jwt = require('jsonwebtoken');
process.env.SUPABASE_URL = 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
const STRONG = 'unit-only-7Qm2Vx9Lr4Tz8Kb1Nc6Wd3Hf5Jg0';
process.env.JWT_SECRET = STRONG;
const FILE = (name) => `http://localhost/storage/v1/object/public/resumes/${name}.pdf`;

// ---- in-memory database: just the query features these paths use ----
let db;
let maxRows = Infinity; // the server's own cap on rows per reply
let badAnswer = false;
let oddCount = null; // { value } the daily counter answers with
let fail = null; // (table, operation) => true makes that query fail
const like = (pattern) => {
  let out = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i];
    if (c === '\\') { i += 1; out += pattern[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
    else if (c === '%') out += '.*';
    else if (c === '_') out += '.';
    else out += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`, 'is');
};
class Query {
  constructor(table) { Object.assign(this, { table, op: 'select', tests: [], sorts: [] }); }
  select(_, opts = {}) { this.opts = opts; return this; }
  insert(v) { this.op = 'insert'; this.value = v; return this; }
  update(v) { this.op = 'update'; this.value = v; return this; }
  delete() { this.op = 'delete'; return this; }
  where(f) { this.tests.push(f); return this; }
  eq(k, v) { return this.where((r) => r[k] === v); }
  neq(k, v) { return this.where((r) => r[k] != null && r[k] !== v); }
  is(k) { return this.where((r) => r[k] == null); }
  not(k) { return this.where((r) => r[k] != null); }
  in(k, list) { return this.where((r) => list.includes(r[k])); }
  lt(k, v) { return this.where((r) => r[k] != null && r[k] < v); }
  lte(k, v) { return this.where((r) => r[k] <= v); }
  gt(k, v) { return this.where((r) => r[k] > v); }
  gte(k, v) { return this.where((r) => r[k] >= v); }
  ilike(k, p) { const re = like(p); return this.where((r) => re.test(r[k] || '')); }
  or(text) {
    const parts = text.split(',').map((t) => { const m = t.match(/^(\w+)\.(ilike|eq|not\.is)\.(.*)$/); assert.ok(m, `unsupported filter ${t}`);
      const [, k, op, v] = m;
      return op === 'ilike' ? (r) => like(v).test(r[k] || '') : op === 'eq' ? (r) => r[k] === v : (r) => r[k] != null; });
    return this.where((r) => parts.some((f) => f(r)));
  }
  order(k, { ascending = true } = {}) { this.sorts.push([k, ascending ? 1 : -1]); return this; }
  range(a, b) { this.slice = [a, b + 1]; return this; }
  limit(n) { this.slice = [0, n]; return this; }
  single() { this.one = true; return this; }
  maybeSingle() { this.one = true; return this; }
  run() {
    if (fail && fail(this.table, this.op)) return { data: null, count: null, error: new Error('offline') };
    const rows = (db[this.table] ||= []);
    let hit;
    if (this.op === 'insert') {
      const add = [].concat(this.value).map((v) => ({ id: randomUUID(), created_at: new Date().toISOString(), status: 'Applied', email: '', ...v }));
      const ids = [...rows, ...add].map((r) => r.lead_meta_id).filter(Boolean);
      if (new Set(ids).size !== ids.length) return { data: null, error: Object.assign(new Error('duplicate key'), { code: '23505' }) };
      rows.push(...add); hit = add;
    } else {
      hit = rows.filter((r) => this.tests.every((t) => t(r)));
      if (this.op === 'update') hit.forEach((r) => Object.assign(r, this.value));
      if (this.op === 'delete') db[this.table] = rows.filter((r) => !hit.includes(r));
    }
    const count = hit.length;
    for (const [k, d] of [...this.sorts].reverse()) hit = [...hit].sort((a, b) => (a[k] < b[k] ? -d : a[k] > b[k] ? d : 0));
    if (this.slice) hit = hit.slice(...this.slice);
    if (this.op === 'select') hit = hit.slice(0, maxRows);
    hit = hit.map((r) => ({ ...r }));
    return { data: this.opts?.head ? null : this.one ? hit[0] || null : hit, count, error: null };
  }
  then(ok, bad) { return Promise.resolve().then(() => this.run()).then(ok, bad); }
}
const supabase = require('../config/supabase');
supabase.getClient = () => ({
  from: (t) => new Query(t),
  // Stands in for the search_candidates function: score order, score filter.
  // release_resume_file and delete_portal_account are modelled simply here; the
  // real ones run against Postgres in erasureRaces.test.js.
  rpc: async (fn, p) => {
    if (fail && fail(fn, 'rpc')) return { data: null, error: new Error('offline') };
    if (fn === 'contact_matches') {
      if (badAnswer) return { data: null, error: null };
      const digits = (v) => String(v || '').replace(/\D/g, '').slice(-10);
      return { data: db.candidates.filter((r) => !r.deleted_at && (p.p_phones.includes(digits(r.phone)) || p.p_emails.includes(String(r.email || '').toLowerCase()))).map((r) => ({ ...r })), error: null };
    }
    if (fn === 'release_resume_file') {
      const name = Storage.storedName(p.p_url);
      return { data: ![...db.candidates, ...db.applicants, ...(db.chat_files || [])].some((r) => Storage.storedName(r.resume_url) === name), error: null };
    }
    if (fn === 'attach_chat_file') { // the real one is tested in erasureRaces.test.js
      const f = (db.chat_files || []).find((r) => r.id === p.p_file && r.status === 'waiting' && r.resume_url);
      const c = db.candidates.find((r) => r.id === p.p_candidate && !r.deleted_at && !r.resume_url);
      if (f && c) { c.resume_url = f.resume_url; c.analysis_status = 'pending'; Object.assign(f, { status: 'attached', resume_url: null, from_phone: '' }); }
      return { data: !f ? 'gone' : !c ? 'unavailable' : 'attached', error: null };
    }
    if (fn === 'take_daily_slot') {
      if (oddCount) return { data: oddCount.value, error: null };
      const u = (db.usage ||= {});
      if ((u[p.p_bucket] || 0) >= p.p_max) return { data: p.p_max + 1, error: null };
      u[p.p_bucket] = (u[p.p_bucket] || 0) + 1;
      return { data: u[p.p_bucket], error: null };
    }
    if (fn === 'workflow_counts') return { data: db.workflow, error: null };
    if (fn === 'delete_job') {
      if (!db.jobs.some((j) => j.id === p.p_id)) return { data: null, error: null };
      const gone = db.candidates.filter((c) => c.job_id === p.p_id);
      db.candidates = db.candidates.filter((c) => !gone.includes(c));
      db.jobs = db.jobs.filter((j) => j.id !== p.p_id);
      return { data: { candidates: gone.length, resume_urls: gone.map((c) => c.resume_url).filter(Boolean) }, error: null };
    }
    if (fn === 'delete_portal_account') {
      const a = db.applicants.find((r) => r.id === p.p_id);
      const links = db.candidates.filter((c) => c.applicant_id === p.p_id);
      if (!a) return { data: [{ status: 'missing', linked: 0 }], error: null };
      if (links.length && !p.p_unlink) return { data: [{ status: 'linked', linked: links.length }], error: null };
      links.forEach((c) => { c.applicant_id = null; });
      db.applicants = db.applicants.filter((r) => r !== a);
      return { data: [{ status: 'deleted', linked: links.length, email: a.email, resume_url: a.resume_url }], error: null };
    }
    const score = (r) => r.ai_analysis?.overallScore || 0;
    const all = db.candidates.filter((r) => !r.deleted_at && (!p.p_job_id || r.job_id === p.p_job_id) && score(r) >= p.p_min_score).sort((a, b) => score(b) - score(a));
    return { data: all.slice(p.p_offset, p.p_offset + p.p_limit).map((candidate) => ({ candidate: { ...candidate }, total_count: all.length })), error: null };
  },
});

const express = require('express');
const CandidateRepo = require('../models/candidateRepo');
const JobRepo = require('../models/jobRepo');
const realSeenSheetRows = JobRepo.seenSheetRows;
const realBuildQuestions = require('../services/interviewAi').buildQuestions; // a name mocked twice outlives restoreAll
const AuditRepo = require('../models/auditRepo');
const SettingsRepo = require('../models/settingsRepo');
const UserRepo = require('../models/userRepo');
const ApplicantRepo = require('../models/applicantRepo');
const InterviewRepo = require('../models/videoInterviewRepo');
const Storage = require('../services/storageService');
const MetaLeads = require('../services/metaLeadsService');
const WhatsApp = require('../services/whatsappService');
const Email = require('../services/emailService');
const Ai = require('../services/interviewAi');
const Interviews = require('../services/videoInterviewService');
const Guard = require('../services/contactGuard');
const Leads = require('../services/leadIngestion');
const { importTable, importCsvLeads } = require('../services/sheetImport');
const bulk = require('../services/bulkResumeRequests');
const { computeAnalytics } = require('../services/analyticsService');

const JOB = { _id: 'j1', title: 'Sales', status: 'Active', metaFormId: 'f1', interviewConfig: { enabled: true, minScore: 50 } };
const P1 = '+910000000001';
const P2 = '+910000000002';
let sent; // résumé requests
let invites;
let audits;
let n = 0;
const add = (row) => {
  n += 1;
  const full = { id: `c${n}`, name: 'Test Person', email: '', phone: '', status: 'Applied', source: 'Application', job_id: 'j1', analysis_status: 'completed', resume_url: null, resume_upload_token: `t${n}`, created_at: new Date(1e12 + n).toISOString(), ai_analysis: {}, ...row };
  db.candidates.push(full);
  return full;
};
beforeEach(() => {
  db = { candidates: [], jobs: [{ id: 'j1', title: 'Sales' }], applicants: [], settings: [] };
  fail = null; badAnswer = false; oddCount = null; maxRows = Infinity; sent = []; invites = []; audits = [];
  for (const level of ['log', 'error', 'warn']) mock.method(console, level, () => {});
  mock.method(AuditRepo, 'log', async (_, action, d) => { audits.push([action, d.summary]); });
  mock.method(JobRepo, 'findById', async () => JOB);
  mock.method(SettingsRepo, 'get', async () => ({}));
  mock.method(WhatsApp, 'isConfigured', () => true);
  mock.method(WhatsApp, 'sendResumeRequest', async (_, m) => { sent.push(m.toPhone); return { sent: true }; });
  mock.method(WhatsApp, 'sendInterviewInvite', async (_, m) => { invites.push(`whatsapp ${m.toPhone}`); return { sent: true }; });
  mock.method(Email, 'sendVideoInterviewInvite', async (c) => { invites.push(`email ${c.email}`); return { sent: true }; });
});
// restoreAll leaves a stand-in behind when one name is replaced twice, so every
// function is also put back by hand. No test can then affect the next.
const originals = [AuditRepo, JobRepo, CandidateRepo, SettingsRepo, UserRepo, ApplicantRepo, InterviewRepo, Storage, MetaLeads, WhatsApp, Email, Ai,
  require('../services/aiService'), require('../services/interviewStorage'), require('axios')]
  .flatMap((o) => Object.getOwnPropertyNames(o).filter((k) => typeof Object.getOwnPropertyDescriptor(o, k).value === 'function' && Object.getOwnPropertyDescriptor(o, k).writable).map((k) => [o, k, o[k]]));
afterEach(() => {
  mock.restoreAll();
  for (const [o, k, fn] of originals) if (o[k] !== fn) o[k] = fn;
});

// ======================= sheet imports =======================
const sheet = async (rows, { head = ['ID', 'Name', 'Phone', 'Email'], ledger = new Set(), sourceKey = 'sheet-A' } = {}) => {
  mock.method(JobRepo, 'seenSheetRows', async (_, keys) => new Set(keys.filter((k) => ledger.has(k))));
  mock.method(JobRepo, 'markSheetRows', async (_, keys) => keys.forEach((k) => ledger.add(k)));
  return importTable({}, JOB, [head, ...rows], { live: true, sourceKey });
};

test('sheet: distinct source records with the same name, phone and email are both kept and held', async () => {
  const s = await sheet([['A1', 'Test One', P1, 'one@example.test'], ['A2', 'Test One', P1, 'one@example.test'], ['A3', 'Test Three', P2, '']]);
  assert.equal(db.candidates.length, 3);
  assert.equal(s.held, 2);
  assert.deepEqual(sent, [P2]);
  assert.match(db.candidates[1].notes[0].note, /email is also on another record/);
  assert.doesNotMatch(db.candidates[1].notes[0].note, /Test One|example\.test|0000/);
});

test('sheet: two people with the same name and a shared phone are both kept and held', async () => {
  await sheet([['A1', 'Test One', P1, ''], ['A2', 'Test One', P1, '']]);
  assert.equal(db.candidates.length, 2);
  assert.deepEqual(sent, []);
});

test('sheet: the same source row is imported once, across syncs and repeats', async () => {
  const ledger = new Set();
  const row = ['A1', 'Test One', P1, 'one@example.test'];
  await sheet([row, row], { ledger });
  assert.equal(db.candidates.length, 1);
  assert.deepEqual(sent, [P1]);
  await sheet([row], { ledger });
  await sheet([['A1', 'Test One Corrected', P2, 'one@example.test']], { ledger }); // same ID, edited
  await sheet([row]); // even if the ledger was lost
  assert.equal(db.candidates.length, 1);
  assert.deepEqual(sent, [P1]);
});

test('sheet: an ID reused for different details is kept as a second record and held', async () => {
  const s = await sheet([['A1', 'Test One', P1, ''], ['A1', 'Test Two', P2, '']]);
  assert.equal(db.candidates.length, 2);
  assert.equal(s.held, 1);
  assert.deepEqual(sent, [P1]);
});

test('sheet without IDs: identical rows stay two held records, and a re-sync adds nothing', async () => {
  const ledger = new Set();
  const rows = [['Test One', P1, ''], ['Test One', P1, '']];
  const head = ['Name', 'Phone', 'Email'];
  await sheet(rows, { head, ledger });
  await sheet(rows, { head, ledger });
  assert.equal(db.candidates.length, 2);
  assert.deepEqual(sent, []);
});

test('sheet: rows with a missing name are kept and held, alone or sharing an email', async () => {
  await sheet([['A1', '', P1, 'x@example.test'], ['A2', '', P2, 'x@example.test'], ['A3', '', '+910000000003', '']]);
  assert.equal(db.candidates.length, 3);
  assert.deepEqual(sent, []);
});

test('sheet: a contact already on an existing applicant is held, in any phone or email format', async () => {
  add({ name: 'Test One', phone: '0000-000 001', email: 'One@Example.test' });
  await sheet([['A1', 'Test One', P1, ''], ['A2', 'Test One', P2, 'one@example.test']]);
  assert.equal(db.candidates.length, 3);
  assert.deepEqual(sent, []);
});

test('sheet: nothing is stored or sent when existing records cannot be read', async () => {
  fail = (fn) => fn === 'contact_matches';
  const s = await sheet([['A1', 'Test One', P1, '']]);
  assert.equal(db.candidates.length + sent.length, 0);
  assert.match(s.errors[0], /Nothing was imported/);
});

test('CSV: the same file again adds nothing; a different file is compared, not assumed a repeat', async () => {
  const file = (extra = '') => Buffer.from(`Name,Phone\nTest One,${P1}\n${extra}`);
  await importCsvLeads({}, JOB, file());
  await importCsvLeads({}, JOB, file());
  assert.equal(db.candidates.length, 1);
  await importCsvLeads({}, JOB, file(`Test Two,${P2}\n`));
  assert.equal(db.candidates.length, 3);
  assert.deepEqual(sent, [P1, P2]);
});

// ======================= incomplete lookups =======================
test('lookup: an answer that is not a list is an error, not "no conflict"', async () => {
  fail = null;
  badAnswer = true;
  await assert.rejects(Guard.review([{ name: 'Test One', phone: P1 }]), /no list/);
  const s = await sheet([['A1', 'Test One', P1, '']]);
  assert.match(s.errors[0], /Nothing was imported/);
  assert.equal(db.candidates.length + sent.length, 0);
});

const arrivesAfterSaving = (method) => {
  const real = CandidateRepo[method];
  mock.method(CandidateRepo, method, async (...a) => { const out = await real.apply(CandidateRepo, a); add({ name: 'Somebody Else', phone: P1 }); return out; });
};
test('check-to-send: a shared contact saved during the import stops the message', async () => {
  arrivesAfterSaving('createMany');
  const s = await sheet([['A1', 'Test One', P1, '']]);
  assert.deepEqual([s.created, s.held, sent], [1, 1, []]);
  db.candidates = [];
  arrivesAfterSaving('create');
  const r = await poll([meta('1', 'Test One', P1, '')]);
  assert.deepEqual([r.created, r.held, sent], [1, 1, []]);
});

test('check-to-send: if the last check fails, the record is kept and not messaged', async () => {
  const real = CandidateRepo.createMany;
  mock.method(CandidateRepo, 'createMany', async (...a) => { const out = await real.apply(CandidateRepo, a); fail = (fn) => fn === 'contact_matches'; return out; });
  const s = await sheet([['A1', 'Test One', P1, '']]);
  assert.deepEqual([s.created, s.held, sent, db.candidates.length], [1, 1, [], 1]);
});

test('check-to-send: bulk checks each person, so a clash arriving mid-page stops the next send', async () => {
  add({ source: 'Lead', name: 'Test One', phone: P1 });
  add({ source: 'Lead', name: 'Test Two', phone: P2 });
  mock.method(WhatsApp, 'sendResumeRequest', async (_, m) => { sent.push(m.toPhone); add({ name: 'Somebody Else', phone: P1 }); add({ name: 'Somebody Else', phone: P2 }); return { sent: true }; });
  await bulk.handleQueuedPage(batch());
  // The first message had already left when its clash was saved: that gap remains.
  assert.equal(sent.length, 1);
});

test('lookup: a cut-off list of stored leads or rows is an error, not "new"', async () => {
  for (const id of ['1', '2', '3']) add({ lead_meta_id: id });
  db.sheet_lead_ledger = ['a', 'b', 'c'].map((row_key) => ({ job_id: 'j1', row_key }));
  maxRows = 2;
  await assert.rejects(CandidateRepo.knownLeadMetaIds(['1', '2', '3']), /incomplete/);
  await assert.rejects(realSeenSheetRows('j1', ['a', 'b', 'c']), /incomplete/);
  maxRows = Infinity;
  assert.equal((await CandidateRepo.knownLeadMetaIds(['1', '2', '3'])).size, 3);
});

// ======================= Meta leads =======================
const meta = (id, name, phone, email) => ({ id, created_time: '2027-01-01T00:00:00+0000', field_data: [['full_name', name], ['phone_number', phone], ['email', email]].filter(([, v]) => v).map(([k, v]) => ({ name: k, values: [v] })) });
const poll = (leads) => { mock.method(MetaLeads, 'fetchLeadsSince', async () => leads); return Leads.ingestForJob({}, { ...JOB, metaLeadCursor: null }); };

test('Meta: a lead without an email is kept, and messaged only if its phone is its own', async () => {
  const r = await poll([meta('1', 'Test One', P1, ''), meta('2', 'Test Two', P2, ''), meta('3', 'Test Three', P2, '')]);
  assert.equal(r.created, 3);
  assert.equal(r.held, 2);
  assert.deepEqual(sent, [P1]);
  assert.ok(db.candidates.every((c) => c.consent_at === null));
});

test('Meta: distinct leads with identical details are both kept and held', async () => {
  await poll([meta('1', 'Test One', P1, 'one@example.test'), meta('2', 'Test One', P1, 'one@example.test')]);
  assert.equal(db.candidates.length, 2);
  assert.deepEqual(sent, []);
});

test('Meta: the same lead is stored once, whether polled again or listed in a sheet', async () => {
  const lead = meta('77', 'Test One', P1, '');
  await poll([lead, lead]);
  await poll([lead]);
  await sheet([['l:77', 'Test One', P1, '']]);
  assert.equal(db.candidates.length, 1);
  assert.deepEqual(sent, [P1]);
});

test('Meta: leads with no name or no contact are kept for review, not dropped', async () => {
  const r = await poll([meta('1', '', P1, ''), meta('2', 'Test Two', '', ''), meta('', 'Test Three', P2, '')]);
  assert.equal(r.created, 3);
  assert.equal(r.held, 2);
  assert.deepEqual(sent, [P2]);
});

test('Meta: if checking or saving fails, nothing is sent and the lead is tried again', async () => {
  fail = (fn) => fn === 'contact_matches';
  let r = await poll([meta('1', 'Test One', P1, '')]);
  assert.ok(r.error && r.newCursor === null);
  fail = (t, op) => op === 'insert';
  r = await poll([meta('1', 'Test One', P1, '')]);
  assert.ok(r.error && r.newCursor === null);
  assert.deepEqual(sent, []);
  fail = null;
  await poll([meta('1', 'Test One', P1, '')]);
  assert.deepEqual(sent, [P1]);
});

// ======================= bulk and single sends =======================
const batch = () => ({ id: 'b', startedAt: new Date().toISOString(), jobId: 'j1', actor: {}, cursor: null, page: 0, sent: 0, total: 5 });

test('bulk send: shared, nameless and unusable contacts are skipped and stay as they were', async () => {
  add({ source: 'Lead', name: 'Test One', phone: P1 });
  add({ source: 'Lead', name: 'Test Two', phone: P2 });
  add({ source: 'Sheet', name: 'Test Two', phone: P2 });
  add({ source: 'Lead', name: 'Lead (name pending)', phone: '+910000000003' });
  add({ source: 'Lead', name: 'Test Five', phone: '123' });
  await bulk.handleQueuedPage(batch());
  assert.deepEqual(sent, [P1]);
  assert.equal(db.candidates.length, 5);
  assert.ok(db.candidates.every((c) => c.status === 'Applied'));
  assert.match(audits[0][1], /sent 1\/5, 4 held for review/);
});

test('bulk send: a clash that appeared after import, or on another page, is still caught', async () => {
  add({ source: 'Lead', name: 'Test One', phone: P1 });
  add({ source: 'Application', name: 'Someone Else', phone: '0000000001', resume_url: 'x' });
  await bulk.handleQueuedPage(batch());
  assert.deepEqual(sent, []);
});

test('bulk send: sends nothing when records cannot be compared', async () => {
  add({ source: 'Lead', name: 'Test One', phone: P1 });
  mock.method(CandidateRepo, 'listByContact', async () => { throw new Error('offline'); });
  await assert.rejects(bulk.handleQueuedPage(batch()), /offline/);
  assert.deepEqual(sent, []);
});

// ======================= signed-in account links =======================
const clear = (rows) => Guard.review(rows.map((r) => ({ _id: r.id, name: r.name, email: r.email, phone: r.phone })));
const contact = { phone: P1, email: 'one@example.test' };

test('account link: only stamped sign-ins under the same name are treated as one person', async () => {
  const at = new Date().toISOString();
  const pair = async (a, b) => { db.candidates = []; return clear([add({ ...contact, ...a }), add({ ...contact, job_id: 'j2', ...b })]); };
  const signedIn = { applicant_id: 'a1', applicant_linked_at: at, name: 'Test One' };
  assert.deepEqual(await pair(signedIn, signedIn), ['', '']);
  const held = ['shared_email', 'shared_email'];
  assert.deepEqual(await pair(signedIn, { ...signedIn, applicant_linked_at: null }), held, 'legacy or inferred link');
  assert.deepEqual(await pair(signedIn, { ...signedIn, applicant_id: 'a2' }), held, 'another account');
  assert.deepEqual(await pair(signedIn, { ...signedIn, name: 'Test Two' }), held, 'different name');
  assert.deepEqual(await pair(signedIn, { ...signedIn, name: '' }), held, 'missing name');
  assert.deepEqual(await pair({ ...signedIn, name: '' }, { ...signedIn, name: '' }), held, 'both names missing');
  assert.deepEqual(await pair({ name: 'Test One' }, { name: 'Test One' }), held, 'no account at all');
});

test('account link: a caller cannot claim one', async () => {
  add({ ...contact, name: 'Test One', applicant_id: 'a1', applicant_linked_at: 'x' });
  assert.deepEqual(await Guard.review([{ ...contact, name: 'Test One', applicantId: 'a1', applicantLinkedAt: 'x' }]), ['shared_email']);
});

// ======================= interview invites =======================
const invite = async (row) => {
  mock.method(Ai, 'buildQuestions', async () => ({ questions: [{ text: 'Q1', points: '', seconds: 0 }], spares: [] }));
  const updates = [];
  mock.method(InterviewRepo, 'update', async (id, patch) => { updates.push(patch); return { id, ...patch }; });
  await Interviews.handleInvite({ id: randomUUID(), job_id: 'j1', candidate_id: row.id, status: 'queued', attempts: 1, questions: [], config: {}, link_version: 1 });
  return updates.at(-1);
};

test('interview link: not sent to a contact that is on another record; the recruiter is told', async () => {
  const one = add({ name: 'Test One', phone: P1, email: 'one@example.test' });
  add({ name: 'Test Two', phone: P1, email: 'two@example.test' });
  await invite(one);
  assert.deepEqual(invites, ['email one@example.test']); // the email is theirs alone
  invites = [];
  add({ name: 'Test One', phone: P2, email: 'one@example.test' });
  const last = await invite(one);
  assert.deepEqual(invites, []);
  assert.match(last.last_error, /Check who it belongs to, then copy the link/);
});

test('invites: a held file is never invited, even with an old score', async () => {
  const held = add({ analysis_status: 'rejected', ai_analysis: { overallScore: 90 }, phone: P1 });
  const create = mock.method(InterviewRepo, 'create', async (row) => ({ id: 'i', ...row }));
  mock.method(InterviewRepo, 'candidateIdsWithInterview', async () => new Set());
  assert.equal(await Interviews.autoInvite(held.id, JOB), null);
  assert.equal(await Interviews.inviteTop(JOB, 5, null), 0);
  assert.equal(create.mock.callCount(), 0);
});

// ======================= real routes =======================
let server;
let base;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/candidates', require('../routes/candidateRoutes'));
  app.use('/applicants', require('../routes/applicantsRoutes'));
  app.use('/jobs', require('../routes/jobRoutes'));
  app.use('/chat-files', require('../routes/chatFileRoutes'));
  app.use('/workflow', require('../routes/workflowRoutes'));
  app.use('/candidate-links', require('../routes/candidateLinkRoutes'));
  app.use('/public/reply', require('../routes/publicReplyRoutes'));
  app.use('/public', require('../routes/publicRoutes'));
  app.use('/portal', require('../routes/portalRoutes'));
  app.post('/apply', require('../middleware/auth').attachApplicant, require('../controllers/publicController').apply);
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
const call = async (method, url, { as, body } = {}) => {
  mock.method(UserRepo, 'findById', async (id) => ({ Recruiter: 1, 'Hiring Manager': 1 }[id] ? { _id: id, name: id, role: id } : null));
  mock.method(ApplicantRepo, 'findById', async (id) => db.applicants.find((a) => a._id === id) || null);
  const token = as && jwt.sign(as.startsWith('a') ? { id: as, typ: 'applicant' } : { id: as }, STRONG);
  const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
  return { code: res.status, body: await res.json() };
};
const HELD = { analysis_status: 'rejected', analysis_error: 'May not be a résumé.', resume_url: 'x' };

test('re-analysis bypass: only a recruiter who confirms the check can use it', async () => {
  const c = add(HELD);
  const url = `/candidates/${c.id}/reanalyze`;
  const body = { confirmed: true };
  db.applicants.push({ _id: 'a1', email: 'one@example.test' });
  assert.equal((await call('POST', url, { body })).code, 401);
  assert.equal((await call('POST', url, { as: 'a1', body })).code, 401);
  assert.equal((await call('POST', url, { as: 'Hiring Manager', body })).code, 403);
  for (const wrong of [{}, { confirmed: 'true' }, { confirmed: 1 }]) {
    const r = await call('POST', url, { as: 'Recruiter', body: wrong });
    assert.deepEqual([r.code, r.body.needsConfirmation], [409, true]);
  }
  assert.equal(db.candidates[0].analysis_status, 'rejected');
  assert.equal((await call('POST', url, { as: 'Recruiter', body })).code, 200);
  assert.deepEqual([db.candidates[0].analysis_status, db.candidates[0].analysis_error], ['pending', CandidateRepo.REVIEWED]);
  assert.equal(audits.at(-1)[0], 'candidate.file_checked');
});

test('re-analysis bypass: not set for other files, and cleared by a new upload', async () => {
  const c = add({ analysis_status: 'failed', resume_url: 'x' });
  await call('POST', `/candidates/${c.id}/reanalyze`, { as: 'Recruiter', body: { confirmed: true } });
  assert.equal(db.candidates[0].analysis_error, null);
  assert.equal(await CandidateRepo.requeueForAnalysis(c.id, { reviewed: true }), null); // no longer held
  db.candidates[0].analysis_error = CandidateRepo.REVIEWED;
  await CandidateRepo.attachResumeByToken(c.resume_upload_token, 'new-file');
  assert.equal(db.candidates[0].analysis_error, null);
});

test('held file: staff lists, counts, leads and the data export say "needs review", never rejected', async () => {
  const c = add({ ...HELD, source: 'Lead', phone: P1 });
  add({ source: 'Lead', resume_url: 'y', ai_analysis: { overallScore: 80 }, phone: P2 });
  const filtered = await call('GET', '/candidates?minScore=70', { as: 'Recruiter' });
  assert.deepEqual([filtered.body.data.length, filtered.body.needsReview], [1, 1]); // hidden by the filter, still announced
  const review = await call('GET', '/candidates?needsReview=1&minScore=70', { as: 'Recruiter' });
  assert.deepEqual(review.body.data.map((r) => [r._id, r.analysisStatus, r.status]), [[c.id, 'needs_review', 'Applied']]);
  const leads = await call('GET', '/candidates/leads?status=needs_review', { as: 'Recruiter' });
  assert.deepEqual(leads.body.data.map((r) => r.leadStatus), ['needs_review']);
  assert.deepEqual([leads.body.stats.analyzed, leads.body.stats.needsReview], [1, 1]);
  const board = await CandidateRepo.stageCountsForJob('j1', ['Applied', 'Rejected']);
  assert.deepEqual(board, { Applied: 2, Rejected: 0 });
  const exported = await call('GET', `/candidates/${c.id}/export`, { as: 'Recruiter' });
  assert.doesNotMatch(JSON.stringify(exported.body), /rejected/i);
  const rows = await CandidateRepo.allForAnalytics();
  assert.equal(rows.filter((r) => r.analysisStatus === 'needs_review').length, 1);
  assert.equal(computeAnalytics(rows, []).totals.totalCandidates, 2);
  const { candidatesCsv } = await import('../../frontend/src/utils/candidatesCsv.js');
  const csv = candidatesCsv(review.body.data);
  assert.match(csv, /Applied,File needs review/);
  assert.doesNotMatch(csv, /rejected/i);
});

test('held file: the applicant sees an ordinary open application', async () => {
  db.applicants.push({ _id: 'a1', email: 'one@example.test' });
  const c = add({ ...HELD, applicant_id: 'a1' });
  for (const url of ['/portal/applications', `/portal/applications/${c.id}`]) {
    const r = await call('GET', url, { as: 'a1' });
    assert.equal(r.code, 200);
    assert.match(JSON.stringify(r.body), /Application Received/);
    assert.doesNotMatch(JSON.stringify(r.body), /reject|not selected|needs_review|may not be/i);
  }
});

test('single send: an unclear contact needs the recruiter to confirm', async () => {
  const c = add({ source: 'Lead', name: 'Test One', phone: P2, email: 'one@example.test' });
  add({ name: 'Test One', phone: P1, email: 'one@example.test' });
  const url = `/candidates/${c.id}/resend-request`;
  assert.equal((await call('POST', url, { as: 'Recruiter', body: {} })).code, 409);
  assert.deepEqual(sent, []);
  assert.equal((await call('POST', url, { as: 'Recruiter', body: { confirmed: true } })).code, 200);
  assert.deepEqual(sent, [P2]);
});

test('applying: the account link comes only from being signed in', async () => {
  db.applicants.push({ _id: 'a1', name: 'Test One', email: 'one@example.test' });
  const body = { jobId: 'j1', name: 'Test One', email: 'one@example.test', phone: P1, applicantId: 'a1', applicantLinkedAt: 'x',
    manualDetails: JSON.stringify({ skills: ['sales'], experience: [{ title: 'Seller', company: 'Example' }], education: [{ degree: 'BA' }] }) };
  assert.equal((await call('POST', '/apply', { body })).code, 201);
  assert.deepEqual([db.candidates[0].applicant_id, db.candidates[0].applicant_linked_at], [undefined, undefined]);
  assert.equal((await call('POST', '/apply', { as: 'a1', body })).code, 201);
  assert.equal(db.candidates[1].applicant_id, 'a1');
  assert.ok(Date.now() - Date.parse(db.candidates[1].applicant_linked_at) < 60000); // the server's clock, not the 'x' sent
  const forged = { applicantId: 'a1', applicantLinkedAt: STAMP, applicant_id: 'a1', applicant_linked_at: STAMP };
  const r = await call('POST', '/candidates/manual', { as: 'Recruiter', body: { name: 'Test Two', email: 'two@example.test', jobId: 'j1', ...forged } });
  assert.equal(r.code, 201);
  assert.deepEqual([db.candidates[2].applicant_id, db.candidates[2].applicant_linked_at], [undefined, undefined]);
  const stolen = jwt.sign({ id: 'a1', typ: 'applicant' }, 'some-other-signing-value-0123456789abcd');
  await fetch(`${base}/apply`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${stolen}` }, body: JSON.stringify({ ...body, email: 'three@example.test' }) });
  assert.equal(db.candidates[3].applicant_id, undefined);
});

// ======================= deleting a person =======================
const erase = async (url, { deleteFile = () => true } = {}) => {
  const files = [];
  mock.method(Storage, 'deleteResume', async (f) => { const ok = deleteFile(f); if (ok) files.push(Storage.storedName(f)); return ok; });
  const r = await call('DELETE', url, { as: 'Recruiter' });
  return { ...r, files, left: db.candidates.map((c) => c.id) };
};
const person = (c) => `/candidates/${c.id}/person`;
const STAMP = '2027-01-01T00:00:00.000Z';
const account = (extra) => db.applicants.push({ _id: 'a1', id: 'a1', name: 'Test One', email: contact.email, resume_url: FILE('account'), ...extra });
const linked = { ...contact, name: 'Test One', applicant_id: 'a1', applicant_linked_at: STAMP };

test('delete person: wildcard characters in an email never reach another address', async () => {
  const target = add({ email: 'a_b%c@example.test', resume_url: FILE('target') });
  const others = ['axb%c@example.test', 'a_bzzc@example.test', 'axbzzc@example.test'].map((email) => add({ email, resume_url: FILE('other') }));
  const r = await erase(person(target));
  assert.deepEqual(r.left, others.map((o) => o.id));
  assert.deepEqual(r.files, ['target.pdf']);
  assert.equal(r.body.data.complete, true);
});

test('delete person: another record with the same email, and an account that only shares it, are kept', async () => {
  account();
  const target = add({ ...contact, name: 'Test One', resume_url: FILE('one') });
  const twin = add({ ...contact, name: 'Test One', resume_url: FILE('two') });
  const r = await erase(person(target));
  assert.deepEqual([r.left, r.files, db.applicants.length], [[twin.id], ['one.pdf'], 1]);
  assert.equal(r.body.data.complete, false);
  assert.match(r.body.message, /Deleted 1 application.*NOT COMPLETE.*1 other record\(s\).*were kept/);
});

test('delete person: proven repeat applications and their account are deleted together', async () => {
  account();
  const target = add({ ...linked, resume_url: FILE('one') });
  add({ ...linked, job_id: 'j2', email: 'older@example.test', resume_url: FILE('two') });
  const r = await erase(person(target));
  assert.deepEqual([r.left, db.applicants.length, r.files], [[], 0, ['one.pdf', 'two.pdf', 'account.pdf']]);
  assert.equal(r.body.data.complete, true);
});

test('delete person: legacy, other-name and nameless links are kept, and so is the account', async () => {
  for (const url of ['person', 'account']) {
    db.candidates = []; db.applicants = [];
    account();
    const target = add({ ...linked });
    const keep = [add({ ...linked, applicant_linked_at: null }), add({ ...linked, name: 'Test Two' }), add({ ...linked, name: '' })];
    const r = await erase(url === 'person' ? person(target) : '/applicants/a1/erase');
    assert.deepEqual(r.left, keep.map((k) => k.id), url);
    assert.ok(db.candidates.every((c) => c.applicant_id === 'a1'));
    assert.equal(db.applicants.length, 1);
    assert.deepEqual(r.files, []);
    assert.match(r.body.message, /NOT COMPLETE.*3 other record.*portal account was kept/);
  }
});

test('delete person: an opened record with an unproven link does not take the account with it', async () => {
  account();
  const target = add({ ...linked, applicant_linked_at: null });
  const r = await erase(person(target));
  assert.deepEqual([r.left, db.applicants.length], [[], 1]);
  assert.match(r.body.message, /portal account was kept/);
});

test('delete person: related records beyond the server\'s row cap are all kept and counted', async () => {
  const target = add({ ...contact, name: 'Test One' });
  for (let i = 0; i < 7; i += 1) add({ ...contact, name: 'Test One' });
  maxRows = 2;
  const r = await erase(person(target));
  assert.deepEqual([r.left.length, r.body.data.recordsKept, r.body.data.complete], [7, 7, false]);
});

test('delete portal user: an application that only shares the email is kept; the account goes', async () => {
  account();
  add(linked);
  const sameEmail = add({ ...contact, name: 'Test One' });
  const r = await erase('/applicants/a1/erase');
  assert.deepEqual([r.left, db.applicants.length], [[sameEmail.id], 0]);
  assert.equal(r.body.data.complete, false);
});

test('files: one still used by any record, trashed record or account is kept', async () => {
  const shared = { resume_url: FILE('shared') };
  const signed = FILE('shared').replace('/public/', '/sign/') + '?token=old'; // same file, other address
  for (const user of [() => add({ ...shared }), () => add({ ...shared, deleted_at: STAMP }), () => add({ resume_url: signed }), () => account({ email: 'other@example.test', ...shared })]) {
    db.candidates = []; db.applicants = [];
    const target = add({ ...contact, ...shared });
    user();
    const r = await erase(person(target));
    assert.deepEqual(r.files, []);
    assert.equal(db.candidates.some((c) => c.id === target.id), false);
    assert.match(r.body.message, /NOT COMPLETE.*1 résumé file\(s\) were kept, because another record uses them/);
  }
});

test('files: shared by two records that are both deleted, it is removed once', async () => {
  account({ resume_url: FILE('same') });
  const target = add({ ...linked, resume_url: FILE('same') });
  add({ ...linked, resume_url: FILE('same') });
  const r = await erase(person(target));
  assert.deepEqual([r.files, r.body.data.complete], [['same.pdf'], true]);
});

test('files: an outside link from a sheet is never treated as ours to delete', async () => {
  const r = await erase(person(add({ resume_url: 'https://files.example.test/cv.pdf' })));
  assert.deepEqual([r.files, r.body.data.complete], [[], true]);
});

test('failure: nothing is deleted when records or file uses cannot be read', async () => {
  account();
  const target = add({ ...linked, resume_url: FILE('one') });
  mock.method(CandidateRepo, 'listErasureCandidates', async () => { throw new Error('offline'); });
  let r = await erase(person(target));
  assert.deepEqual([r.code, r.left, r.files], [500, [target.id], []]);
  CandidateRepo.listErasureCandidates.mock.restore();
  fail = (fn) => fn === 'release_resume_file'; // also what an un-migrated database looks like
  r = await erase(person(target));
  assert.deepEqual([r.code, r.left, r.files, db.applicants.length], [500, [target.id], [], 1]);
});

test('failure: an account or file that could not be deleted is reported', async () => {
  account();
  const target = add({ ...linked, resume_url: FILE('one') });
  fail = (fn) => fn === 'delete_portal_account';
  const r = await erase(person(target), { deleteFile: () => false });
  assert.deepEqual([r.code, r.left, db.applicants.length, r.body.data.complete], [200, [], 1, false]);
  assert.match(r.body.message, /portal account could not be deleted.*1 résumé file\(s\) could not be confirmed as removed from storage: one\.pdf/);
  assert.match(audits.at(-1)[1], /NOT COMPLETE/);
});

test('failure: if uses become unreadable after the records are gone, the file is kept and reported', async () => {
  const target = add({ ...contact, resume_url: FILE('one') });
  const real = CandidateRepo.hardDeleteByIds.bind(CandidateRepo);
  mock.method(CandidateRepo, 'hardDeleteByIds', async (ids) => { const out = await real(ids); fail = (fn) => fn === 'release_resume_file'; return out; });
  const r = await erase(person(target));
  assert.deepEqual(r.files, []);
  assert.match(r.body.message, /NOT COMPLETE.*one\.pdf/);
});

test('account-only delete and permanent delete keep a shared file and say what was unlinked', async () => {
  account({ resume_url: FILE('shared') });
  const c = add({ ...linked, resume_url: FILE('shared') });
  const r = await erase('/applicants/a1');
  assert.deepEqual([r.left, r.files], [[c.id], []]);
  assert.match(r.body.message, /1 application\(s\) were kept and are no longer linked/);
  const twin = add({ resume_url: FILE('shared') });
  assert.deepEqual((await erase(`/candidates/${c.id}/permanent`)).files, []);
  assert.deepEqual((await erase(`/candidates/${twin.id}/permanent`)).files, ['shared.pdf']);
});

test('delete person: needs recruiter access', async () => {
  const target = add({ ...contact });
  assert.equal((await call('DELETE', person(target))).code, 401);
  assert.equal((await call('DELETE', person(target), { as: 'Hiring Manager' })).code, 403);
  assert.equal(db.candidates.length, 1);
});

// ======================= same email, same job =======================
const details = JSON.stringify({ skills: ['sales'], experience: [{ title: 'Seller', company: 'Example' }], education: [{ degree: 'BA' }] });
const form = (extra) => ({ jobId: 'j1', name: 'Test One', email: 'one@example.test', phone: P1, manualDetails: details, submissionId: randomUUID(), ...extra });
const apply = (extra, as) => call('POST', '/apply', { as, body: form(extra) });

test('apply: two people with the same email are both saved; the second is held, and neither is told', async () => {
  const first = await apply();
  const second = await apply({ name: 'Test Two', phone: P2 });
  const same = await apply(); // identical details, another form: still not proof of a repeat
  assert.deepEqual([first.code, second.code, same.code, db.candidates.length], [201, 201, 201, 3]);
  assert.deepEqual(db.candidates.map((c) => c.contact_hold || null), [null, 'shared_email', 'shared_email']);
  assert.deepEqual(db.candidates.map((c) => c.status), ['Applied', 'Applied', 'Applied']);
  assert.deepEqual(second.body, { success: true, message: first.body.message.replace('Test One', 'Test Two') }); // no ID, no hint
  assert.doesNotMatch(db.candidates[1].notes[0].note, /Test One|example\.test|0000/);
  assert.equal(db.candidates.filter((c) => c.applicant_id).length, 0);
});

test('apply: the same form sent again is one application, one after another or at once', async () => {
  const body = form();
  await call('POST', '/apply', { body });
  const again = await call('POST', '/apply', { body });
  assert.deepEqual([again.code, db.candidates.length], [201, 1]);
  const other = form({ name: 'Test Two', email: 'two@example.test', phone: P2 });
  const both = await Promise.all([1, 2, 3].map(() => call('POST', '/apply', { body: other })));
  assert.deepEqual([both.map((r) => r.code), db.candidates.length], [[201, 201, 201], 2]);
});

test('apply: a form ID with other details, another sender, or no valid ID is a new application', async () => {
  db.applicants.push({ _id: 'a1', name: 'Test One', email: 'one@example.test' });
  const body = form();
  await call('POST', '/apply', { body });
  await call('POST', '/apply', { body: { ...body, name: 'Test Two' } });
  await call('POST', '/apply', { as: 'a1', body });
  for (const submissionId of ['', 'guessed', { a: 1 }]) await call('POST', '/apply', { body: { ...body, submissionId } });
  assert.equal(db.candidates.length, 6);
  assert.equal(db.candidates[0].name, 'Test One'); // untouched
});

test('apply: a shared account under the same or another name is saved and held, not refused', async () => {
  db.applicants.push({ _id: 'a1', name: 'Test One', email: 'one@example.test' });
  for (const name of ['Test One', 'Test One', 'Test Two']) assert.equal((await apply({ name }, 'a1')).code, 201);
  assert.deepEqual(db.candidates.map((c) => c.contact_hold || null), [null, 'repeat_account', 'shared_email']);
});

test('apply: if records cannot be compared, it is saved and stays held', async () => {
  fail = (fn) => fn === 'contact_matches';
  assert.equal((await apply()).code, 201);
  assert.equal(db.candidates[0].contact_hold, 'unchecked');
  fail = (table, op) => table === 'candidates' && op === 'update'; // the result can't be saved either
  assert.equal((await apply({ name: 'Test Two' })).code, 201);
  assert.equal(db.candidates[1].contact_hold, 'unchecked');
});

test('manual add: a shared email is kept and held; a double click opens the saved one', async () => {
  const body = { name: 'Test One', email: 'one@example.test', jobId: 'j1', submissionId: randomUUID() };
  const first = await call('POST', '/candidates/manual', { as: 'Recruiter', body });
  const again = await call('POST', '/candidates/manual', { as: 'Recruiter', body });
  assert.deepEqual([first.code, again.code, again.body.data._id, db.candidates.length], [201, 200, first.body.data._id, 1]);
  const other = await call('POST', '/candidates/manual', { as: 'Recruiter', body: { ...body, name: 'Test Two' } });
  assert.deepEqual([other.code, other.body.data.contactHold, db.candidates.length], [201, 'shared_email', 2]);
  assert.match(other.body.message, /held for a check/);
});

test('held contact: listed for review, and only a recruiter who confirms can release it', async () => {
  add({ email: 'one@example.test' });
  const c = add({ contact_hold: 'shared_email', email: 'one@example.test' });
  const list = await call('GET', '/candidates?needsReview=1', { as: 'Recruiter' });
  assert.deepEqual([list.body.data.map((r) => r._id), list.body.needsReview], [[c.id], 1]);
  const url = `/candidates/${c.id}/contact-checked`;
  db.applicants.push({ _id: 'a1', email: 'one@example.test' });
  const body = { confirmed: true };
  assert.deepEqual([(await call('POST', url, { body })).code, (await call('POST', url, { as: 'a1', body })).code, (await call('POST', url, { as: 'Hiring Manager', body })).code, (await call('POST', url, { as: 'Recruiter', body: {} })).code], [401, 401, 403, 409]);
  assert.equal(db.candidates[1].contact_hold, 'shared_email');
  assert.equal((await call('POST', url, { as: 'Recruiter', body })).code, 200);
  assert.deepEqual([db.candidates[1].contact_hold, audits.at(-1)[0]], [null, 'candidate.contact_checked']);
  assert.deepEqual(await Guard.review([{ ...c, _id: c.id }]), ['shared_email']); // checked, yet still never messaged automatically
});

// ======================= daily limits =======================
const Worker = require('../services/analysisWorker');
const AI = require('../services/aiService');
const aiCalls = async () => {
  mock.method(SettingsRepo, 'get', async () => ({ aiApiKey: 'fake', aiProvider: 'openai' }));
  const ai = mock.method(AI, 'analyzeResume', async () => ({ aiAnalysis: {} }));
  await Worker.drainOnce();
  return ai.mock.callCount();
};

test('limits: 70 people sharing one email at the same moment: 60 saved, 15 sent to AI, 45 held for review', async () => {
  const all = await Promise.all(Array.from({ length: 70 }, (_, i) => apply({ name: `Test ${i}` })));
  const refused = all.filter((r) => r.code === 429);
  assert.deepEqual([all.filter((r) => r.code === 201).length, refused.length, db.candidates.length], [60, 10, 60]);
  assert.equal(refused[0].body.code, 'TEMPORARY_LIMIT');
  assert.match(refused[0].body.message, /temporary limit, not a decision about you/);
  assert.doesNotMatch(JSON.stringify(refused[0].body), /already|reject|example\.test|Test \d/i);
  const held = db.candidates.filter((c) => c.analysis_status === 'rejected');
  assert.deepEqual([held.length, held.every((c) => c.status === 'Applied')], [45, true]);
  assert.equal(await CandidateRepo.countNeedsReview(), 60 - db.candidates.filter((c) => c.analysis_status === 'pending' && !c.contact_hold).length);
  assert.equal(await aiCalls(), 15);
  assert.equal((await apply({ name: 'Someone', email: 'other@example.test' })).code, 201); // others are unaffected
});

test('limits: exactly the 15th is analysed, the 16th waits, the 60th is saved and the 61st is asked to come back', async () => {
  const at = async (used) => { db.usage = Object.fromEntries(Object.keys(db.usage).map((k) => [k, used])); const r = await apply({ name: `After ${used}` }); return [r.code, db.candidates.at(-1).analysis_status]; };
  await apply();
  assert.deepEqual(await at(14), [201, 'pending']);
  assert.deepEqual(await at(15), [201, 'rejected']);
  assert.deepEqual(await at(59), [201, 'rejected']);
  const before60 = db.candidates.length;
  assert.equal((await at(60))[0], 429);
  assert.equal(db.candidates.length, before60);
});

test('limits: email case does not matter, a repeat of the same form or an incomplete one costs nothing, and only a hash is stored', async () => {
  const body = form();
  await call('POST', '/apply', { body });
  await call('POST', '/apply', { body });
  await apply({ manualDetails: undefined });
  await apply({ email: ' ONE@example.test '.trim() });
  assert.deepEqual(Object.values(db.usage), [2]);
  assert.match(Object.keys(db.usage)[0], /^[0-9a-f]{64}$/);
});

test('limits: if the count is unavailable, the application is saved for a person and no AI runs', async () => {
  fail = (fn) => fn === 'take_daily_slot';
  assert.equal((await apply()).code, 201);
  assert.deepEqual([db.candidates[0].analysis_status, await aiCalls()], ['rejected', 0]);
});

// ---- the ceiling on all AI requests ----
const axios = require('axios');
const reply = { data: { choices: [{ message: { content: '{"overallScore": 70, "answers": [{"index": 0, "points": [{"point": "p", "met": "yes", "quote": "greet every customer"}], "marks": {"relevance": 80, "evidence": 80, "knowledge": 80, "clarity": 80}}, {"index": 1, "points": [{"point": "p", "met": "yes", "quote": "greet every customer"}], "marks": {"relevance": 60, "evidence": 60, "knowledge": 60, "clarity": 60}}]}' } }], data: [{ embedding: [1] }], text: 'I greet every customer politely' } };
const withAi = (limit, answer = async () => reply) => {
  if (limit === undefined) delete process.env.AI_DAILY_REQUEST_LIMIT; else process.env.AI_DAILY_REQUEST_LIMIT = limit;
  mock.method(SettingsRepo, 'get', async () => ({ aiApiKey: 'sk-fake', aiProvider: 'openai' }));
  return mock.method(axios, 'post', answer).mock;
};
afterEach(() => { delete process.env.AI_DAILY_REQUEST_LIMIT; });
const FULL_JOB = { ...JOB, requiredSkills: [], preferredSkills: [], interviewConfig: {} };
const queue = (count) => { mock.method(JobRepo, 'findById', async () => FULL_JOB); for (let i = 0; i < count; i += 1) add({ analysis_status: 'pending', skills: ['sales'], experience: [{ title: 'Seller' }], email: `p${i}@example.test`, phone: `+9100000001${10 + i}` }); };

test('AI ceiling: different emails cannot exceed it; the rest are held for review, never rejected', async () => {
  const ai = withAi('4');
  queue(6);
  await Worker.drainOnce();
  assert.equal(ai.callCount(), 4); // two applications: an analysis and a matching request each
  assert.deepEqual(db.candidates.map((c) => c.analysis_status), ['completed', 'completed', 'rejected', 'rejected', 'rejected', 'rejected']);
  assert.ok(db.candidates.every((c) => c.status === 'Applied'));
  assert.match(db.candidates[5].analysis_error, /daily AI limit has been reached/);
  assert.equal(await CandidateRepo.countNeedsReview(), 4);
});

test('AI ceiling: nothing is sent, and CVs are held, when it is 0, invalid or cannot be read', async () => {
  for (const value of ['0', '-5', 'lots', '1e3']) {
    db.candidates = []; queue(1);
    const ai = withAi(value);
    await Worker.drainOnce();
    assert.deepEqual([ai.callCount(), db.candidates[0].analysis_status], [0, 'rejected'], value);
  }
  db.candidates = []; queue(1);
  const ai = withAi(undefined);
  fail = (fn) => fn === 'take_daily_slot';
  await Worker.drainOnce();
  assert.deepEqual([ai.callCount(), db.candidates[0].analysis_status], [0, 'rejected']);
  assert.match(db.candidates[0].analysis_error, /could not be checked/);
});

test('AI ceiling: a counter answer that is not a positive whole number sends nothing', async () => {
  const ai = withAi('500');
  for (const value of [null, undefined, NaN, '', '1', 'x', true, false, [], [1], {}, 1.5, 0, -1, Infinity]) {
    oddCount = { value };
    await assert.rejects(AI.analyzeResume('cv', FULL_JOB, { apiKey: 'sk-fake' }), { code: 'AI_BUDGET' }, String(value));
    db.candidates = [];
    assert.equal((await apply()).code, 201); // the form: saved, and waiting for a person
    assert.equal(db.candidates[0].analysis_status, 'rejected', String(value));
  }
  // Even if the lookup itself were bypassed, the comparison must not let these through.
  for (const value of [undefined, NaN, 'x', {}, 501]) {
    mock.method(CandidateRepo, 'takeDailySlot', async () => value);
    await assert.rejects(AI.analyzeResume('cv', FULL_JOB, { apiKey: 'sk-fake' }), { code: 'AI_BUDGET' });
    CandidateRepo.takeDailySlot.mock.restore();
  }
  assert.equal(ai.callCount(), 0);
});

test('AI ceiling: a held CV is never shown or counted as a hiring rejection', async () => {
  withAi('0');
  queue(1);
  await Worker.drainOnce();
  db.applicants.push({ _id: 'a1', email: 'p0@example.test' });
  db.candidates[0].applicant_id = 'a1';
  const portal = await call('GET', '/portal/applications', { as: 'a1' });
  assert.match(JSON.stringify(portal.body), /Application Received/);
  assert.doesNotMatch(JSON.stringify(portal.body), /reject|not selected|AI limit|needs_review/i);
  const staff = await call('GET', '/candidates?needsReview=1', { as: 'Recruiter' });
  assert.deepEqual(staff.body.data.map((r) => [r.analysisStatus, r.status]), [['needs_review', 'Applied']]);
  assert.doesNotMatch(JSON.stringify(staff.body), /rejected/i);
  assert.deepEqual(await CandidateRepo.stageCountsForJob('j1', ['Applied', 'Rejected']), { Applied: 1, Rejected: 0 });
  const totals = computeAnalytics(await CandidateRepo.allForAnalytics(), []);
  assert.equal(totals.totals.totalCandidates, 1);
  const { candidatesCsv } = await import('../../frontend/src/utils/candidatesCsv.js');
  assert.doesNotMatch(candidatesCsv(staff.body.data), /rejected/i);
  assert.equal(audits.length + sent.length + invites.length, 0); // no message, no recorded decision
});

test('AI ceiling: every retry is counted', async () => {
  const ai = withAi('2', async () => { throw Object.assign(new Error('busy'), { response: { status: 500 } }); });
  await assert.rejects(AI.analyzeResume('cv', FULL_JOB, { apiKey: 'sk-fake' }), { code: 'AI_BUDGET' });
  assert.equal(ai.callCount(), 2); // the third try was refused
});

test('AI ceiling: running out keeps an earlier analysis, the entered details and the pipeline stage', async () => {
  withAi('0');
  queue(1);
  Object.assign(db.candidates[0], { ai_analysis: { overallScore: 64 }, status: 'Shortlisted', notes: [{ note: 'x' }] });
  const before = { ...db.candidates[0] };
  await Worker.drainOnce();
  const { analysis_status, analysis_error, updated_at, ...rest } = db.candidates[0];
  const { analysis_status: a, analysis_error: b, updated_at: c, ...same } = before;
  assert.deepEqual(rest, same);
  assert.equal(analysis_status, 'rejected'); // shown to staff as "needs review"
});

test('AI ceiling: running out between two answers keeps the finished transcript and waits, using no attempt', async () => {
  const InterviewStorage = require('../services/interviewStorage');
  const ai = withAi('1');
  const answers = [0, 1].map((i) => ({ question_index: i, video_path: `v${i}`, transcript: null, completed_at: STAMP }));
  const updates = [];
  mock.method(InterviewRepo, 'listAnswers', async () => answers.map((x) => ({ ...x })));
  mock.method(InterviewRepo, 'listEvents', async () => []);
  mock.method(InterviewRepo, 'updateAnswer', async (_, i, patch) => Object.assign(answers[i], patch));
  mock.method(InterviewRepo, 'update', async (id, patch) => { updates.push(patch); return { id, ...patch }; });
  mock.method(InterviewStorage, 'download', async () => ({ buffer: Buffer.alloc(2000), mime: 'video/webm' }));
  const row = { id: 'i1', job_id: 'j1', attempts: 4, questions: ['Q1', 'Q2'], config: {}, score: 70 };
  await Interviews.handleEvaluation(row); // even on the last attempt
  assert.deepEqual(answers.map((x) => x.transcript), ['I greet every customer politely', null]);
  const patch = updates.at(-1);
  assert.deepEqual([patch.status, patch.score, patch.evaluation, patch.attempts, patch.locked_at], [undefined, undefined, undefined, 3, null]);
  assert.match(patch.last_error, /Waiting to be scored.*daily AI limit/);
  assert.match(patch.next_attempt_at, /T00:05:00/);
  fail = (fn) => fn === 'take_daily_slot';
  await Interviews.handleEvaluation(row);
  assert.match(updates.at(-1).last_error, /could not be checked/);
  assert.ok(Date.parse(updates.at(-1).next_attempt_at) - Date.now() < 31 * 60000);
  fail = null; process.env.AI_DAILY_REQUEST_LIMIT = '10'; // available again: only the missing answer is transcribed
  const sentBefore = ai.callCount();
  await Interviews.handleEvaluation(row);
  assert.equal(ai.callCount() - sentBefore, 3); // answer 2, then two markings
  assert.deepEqual([updates.at(-1).status, updates.at(-1).score], ['completed', 70]);
  assert.equal(JSON.stringify(updates).match(/reject/i), null);
});

test('AI ceiling: an interview offered while it is reached uses the recruiter\'s or standard questions', async () => {
  const ai = withAi('0');
  const settings = { aiApiKey: 'sk-fake', aiProvider: 'openai' };
  const config = { questions: ['Mine?'], aiQuestions: 2, answerSeconds: 60 };
  assert.deepEqual(await realBuildQuestions(settings, FULL_JOB, {}, config).then((r) => r.questions.map((q) => q.text)), ['Mine?']);
  assert.ok((await realBuildQuestions(settings, FULL_JOB, {}, { ...config, questions: [] })).questions.length);
  assert.equal(ai.callCount(), 0);
});

test('AI ceiling: interviews, job posters and matching stop at it too', async () => {
  const ai = withAi('0');
  const settings = { aiApiKey: 'sk-fake', aiProvider: 'openai' };
  await assert.rejects(Ai.transcribe(settings, { buffer: Buffer.alloc(2000), mime: 'video/webm' }), { code: 'AI_BUDGET' });
  await assert.rejects(Ai.evaluate(settings, JOB, ['Q'], ['A']), { code: 'AI_BUDGET' });
  await assert.rejects(AI.extractJobFromText('We are hiring', { apiKey: 'sk-fake' }), { code: 'AI_BUDGET' });
  assert.equal(await require('../services/embeddingService').embedJob(JOB), null);
  assert.equal(ai.callCount(), 0);
});

test('AI ceiling: no service sends a paid request around it', () => {
  const dir = path.join(__dirname, '../services');
  const hosts = /api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|integrate\.api\.nvidia\.com/;
  for (const f of require('node:fs').readdirSync(dir)) {
    const code = require('node:fs').readFileSync(path.join(dir, f), 'utf8');
    if (hosts.test(code)) assert.doesNotMatch(code, /axios\.post\(|fetch\(/, f);
  }
});

// ======================= job deletion, wipe, retention =======================
test('job: deletes its applications, keeps a file another record uses, and says so', async () => {
  db.jobs.push({ id: 'j2', title: 'Other' });
  const other = add({ job_id: 'j2', resume_url: FILE('shared') });
  add({ resume_url: FILE('shared') }); add({ resume_url: FILE('own') }); add({ resume_url: 'https://example.test/cv.pdf', deleted_at: STAMP });
  const r = await erase('/jobs/j1');
  assert.deepEqual([r.code, r.left, r.files], [200, [other.id], ['own.pdf']]);
  assert.match(r.body.message, /Deleted the job and 3 application\(s\)\. NOT COMPLETE: 1 résumé file\(s\) were kept.*1 résumé link\(s\) point to files kept outside/);
  assert.equal(r.body.data.complete, false);
  assert.match(audits.at(-1)[1], /NOT COMPLETE/);
});

test('job: a file that cannot be deleted is named', async () => {
  add({ resume_url: FILE('own') });
  const r = await erase('/jobs/j1', { deleteFile: () => false });
  assert.match(r.body.message, /NOT COMPLETE.*could not be confirmed as removed from storage: own\.pdf/);
});

test('job: refused when files cannot be checked; a lost connection is reported as unknown', async () => {
  const c = add({ resume_url: FILE('own') });
  fail = (fn) => fn === 'release_resume_file';
  let r = await erase('/jobs/j1');
  assert.deepEqual([r.code, r.left, r.files], [500, [c.id], []]);
  assert.match(r.body.message, /Nothing was deleted/);
  fail = (fn) => fn === 'delete_job';
  r = await erase('/jobs/j1');
  assert.deepEqual([r.code, r.files], [500, []]);
  assert.match(r.body.message, /unknown whether this job was deleted/);
});

const wipe = require('../services/databaseWipe');
const runWipe = async ({ deleteFile = () => true } = {}) => {
  const files = [];
  mock.method(Storage, 'deleteResume', async (f) => { const ok = deleteFile(f); if (ok) files.push(Storage.storedName(f)); return ok; });
  db.users = [{ id: 'u1', role: 'Admin', email: 'admin@example.test' }, { id: 'u2', role: 'Recruiter' }];
  db.audit_log = [{ id: 'x' }]; db.notifications = [{ id: 'y' }];
  const lines = [];
  const error = await wipe(supabase.getClient(), (l) => lines.push(l)).then(() => null, (e) => e.message);
  return { files, error, lines: lines.join('\n') };
};

test('wipe: a file shared across jobs and an account is removed once, after its last use', async () => {
  db.jobs.push({ id: 'j2' });
  add({ resume_url: FILE('shared') }); add({ job_id: 'j2', resume_url: FILE('shared') }); add({ resume_url: FILE('own') });
  account({ resume_url: FILE('shared') });
  const r = await runWipe();
  assert.deepEqual([r.error, r.files.sort()], [null, ['own.pdf', 'shared.pdf']]);
  assert.deepEqual([db.candidates.length, db.jobs.length, db.applicants.length, db.users.length], [0, 0, 0, 1]);
  assert.doesNotMatch(r.lines, /example\.test/);
});

test('wipe: deletes nothing if shared files cannot be checked or there is no Admin', async () => {
  add({ resume_url: FILE('own') });
  fail = (fn) => fn === 'release_resume_file';
  let r = await runWipe();
  assert.match(r.error, /Nothing was deleted/);
  assert.deepEqual([db.candidates.length, db.jobs.length, r.files], [1, 1, []]);
  fail = (table) => table === 'users';
  r = await runWipe();
  assert.match(r.error, /admin check/);
  assert.equal(db.candidates.length, 1);
});

test('wipe: stops at a file it cannot delete, names it, and keeps the activity log', async () => {
  add({ resume_url: FILE('own') });
  const r = await runWipe({ deleteFile: () => false });
  assert.match(r.error, /Stopped.*own\.pdf/);
  assert.equal(db.audit_log.length, 1);
  assert.doesNotMatch(r.lines, /complete/i);
});

test('wipe: the script refuses to run without --yes', () => {
  const env = { PATH: process.env.PATH, SUPABASE_URL: 'http://127.0.0.1:9', SUPABASE_SERVICE_ROLE_KEY: 'fake' };
  const r = spawnSync(process.execPath, [path.join(__dirname, '../scripts/flushDb.js')], { cwd: os.tmpdir(), env, encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Refusing to run/);
});

const Retention = require('../services/retention');
const OLD = { createdBefore: '2020-01-01' };
const keep = (files = []) => mock.method(Storage, 'deleteResume', async (f) => { files.push(Storage.storedName(f)); return true; }) && files;

test('retention: held files and unclear contacts are kept and listed for review; clear ones go', async () => {
  const files = keep();
  const clear = add({ email: 'solo@example.test', resume_url: FILE('clear') });
  const held = [add({ ...HELD }), add({ contact_hold: 'unchecked' }), add({ email: 'two@example.test' }), add({ email: 'two@example.test', name: 'Other' }), add({ source: 'Lead', name: '' })];
  const hired = add({ status: 'Hired' });
  const r = await Retention.purge(OLD);
  assert.deepEqual([r.deleted, r.held, r.unknown, files], [1, 5, 0, ['clear.pdf']]);
  assert.deepEqual(db.candidates.map((c) => c.id), [...held, hired].map((c) => c.id));
  assert.ok(!db.candidates.includes(clear));
  assert.equal(await CandidateRepo.countNeedsReview(), 5);
});

test('retention: once a recruiter has checked a contact, it follows the normal rules', async () => {
  keep();
  add({ email: 'two@example.test', contact_checked_at: STAMP });
  add({ email: 'two@example.test', contact_checked_at: STAMP, ...HELD }); // the file itself is still unchecked
  const r = await Retention.purge(OLD);
  assert.deepEqual([r.deleted, r.held, db.candidates.length], [1, 1, 1]);
});

test('retention: held records in Trash are kept too', async () => {
  keep();
  add({ ...HELD, deleted_at: '2019-01-01' }); add({ deleted_at: '2019-01-01' });
  const r = await Retention.purge({ trashedBefore: '2020-01-01' });
  assert.deepEqual([r.deleted, r.held, db.candidates.length], [1, 1, 1]);
});

test('retention: a record held after the list was read is not deleted', async () => {
  keep();
  const c = add({});
  const real = CandidateRepo.purge.bind(CandidateRepo);
  mock.method(CandidateRepo, 'purge', async (...a) => { db.candidates[0].contact_hold = 'unchecked'; return real(...a); });
  assert.equal((await Retention.purge(OLD)).deleted, 0);
  assert.equal(db.candidates[0].id, c.id);
});

test('retention: deletes nothing when records cannot be compared, and reports a lost delete as unknown', async () => {
  const files = keep();
  add({ email: 'solo@example.test', resume_url: FILE('one') });
  fail = (fn) => fn === 'contact_matches';
  await assert.rejects(Retention.purge(OLD), /offline/);
  fail = (table, op) => op === 'delete';
  const r = await Retention.purge(OLD);
  assert.deepEqual([r.deleted, r.unknown, files, db.candidates.length], [0, 1, [], 1]);
});

test('delete person: the number kept is unknown if records change meanwhile or cannot be recounted', async () => {
  const target = add({ ...contact });
  add({ ...contact, name: 'Other' });
  const real = CandidateRepo.hardDeleteByIds.bind(CandidateRepo);
  mock.method(CandidateRepo, 'hardDeleteByIds', async (ids) => { const out = await real(ids); add({ ...contact, name: 'Late' }); return out; });
  const r = await erase(person(target));
  assert.deepEqual([r.body.data.recordsKept, r.body.data.complete], [null, false]);
  assert.match(r.body.message, /how many remain is unknown/);
});

test('delete person: a lost connection is reported as unknown, not as deleted or kept', async () => {
  const target = add({ ...contact, resume_url: FILE('one') });
  fail = (table, op) => op === 'delete';
  const r = await erase(person(target));
  assert.deepEqual([r.body.data.applicationsDeleted, r.body.data.complete, r.files], [null, false, []]);
  assert.match(r.body.message, /unknown whether the application\(s\) were deleted/);
});

// ======================= signing secret =======================
const { weakness } = require('../utils/signingSecret');
const WEAK = { missing: '', short: 'k3J9x', example: 'change-me-to-a-long-random-string', words: 'synthetic_jwt_secret_for_this_product_2026_key', repeated: 'ab'.repeat(20) };

test('signing secret: missing, short and example values are refused; a random one passes', () => {
  for (const [name, v] of Object.entries(WEAK)) {
    assert.ok(weakness(v), name);
    if (v) assert.ok(!weakness(v).includes(v), 'the value is never repeated');
  }
  assert.equal(weakness(STRONG), '');
  for (let i = 0; i < 2000; i += 1) assert.equal(weakness(require('node:crypto').randomBytes(48).toString('base64')), '');
});

test('signing secret: with a weak value, nothing is signed, accepted or encrypted', async () => {
  const Rules = require('../utils/interviewRules');
  const Quiz = require('../utils/quizTicket');
  const Crypto = require('../utils/secretCrypto');
  const savedKey = process.env.SETTINGS_ENC_KEY;
  add({});
  try {
    delete process.env.SETTINGS_ENC_KEY;
    for (const v of Object.values(WEAK)) {
      process.env.JWT_SECRET = v;
      Crypto._resetKeyCache();
      assert.throws(() => Rules.createToken(randomUUID(), 1), /JWT_SECRET/);
      assert.throws(() => Rules.isCurrentToken('x.y', randomUUID(), 1), /JWT_SECRET/);
      assert.throws(() => Quiz.issueQuizTicket('j1'), /JWT_SECRET/);
      assert.throws(() => Crypto.encrypt('synthetic'), /encryption key/);
      if (v) {
        mock.method(UserRepo, 'findById', async () => ({ _id: 'Recruiter', role: 'Recruiter' }));
        const forged = jwt.sign({ id: 'Recruiter' }, v);
        assert.equal((await fetch(`${base}/candidates`, { headers: { authorization: `Bearer ${forged}` } })).status, 401);
      }
    }
  } finally {
    process.env.JWT_SECRET = STRONG;
    if (savedKey !== undefined) process.env.SETTINGS_ENC_KEY = savedKey;
    Crypto._resetKeyCache();
  }
});

test('signing secret: the server will not start with a weak value, and does not print it', () => {
  for (const v of Object.values(WEAK)) {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'server.js')], { cwd: os.tmpdir(), encoding: 'utf8', timeout: 20000, env: { PATH: process.env.PATH, NODE_ENV: 'production', JWT_SECRET: v } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /FATAL: JWT_SECRET/);
    if (v) assert.ok(!(r.stdout + r.stderr).includes(v));
  }
});

const chatFile = (extra = {}) => {
  const f = { id: randomUUID(), message_id: randomUUID(), status: 'waiting', from_phone: '919800000000', file_name: 'cv.pdf', resume_url: FILE(`chat-${randomUUID()}`), received_at: STAMP, ...extra };
  (db.chat_files ||= []).push(f);
  return f;
};

test('chat file: only an Admin or Recruiter can see, open, place or delete one', async () => {
  const f = chatFile();
  const c = add({ id: randomUUID(), phone: '919800000000' });
  db.applicants.push({ _id: 'a1', email: 'one@example.test' });
  for (const [method, url, body] of [['GET', '/chat-files'], ['GET', `/chat-files/${f.id}/url`], ['POST', `/chat-files/${f.id}/attach`, { candidateId: c.id, confirmed: true }], ['DELETE', `/chat-files/${f.id}`]]) {
    assert.deepEqual([(await call(method, url, { body })).code, (await call(method, url, { as: 'a1', body })).code, (await call(method, url, { as: 'Hiring Manager', body })).code], [401, 401, 403]);
  }
  assert.deepEqual([f.status, c.resume_url ?? null], ['waiting', null]);
});

test('chat file: placed only after a recruiter confirms, on the chosen record and not others with that phone', async () => {
  const f = chatFile();
  const [a, b] = [1, 2].map(() => add({ id: randomUUID(), phone: '919800000000' }));
  const url = `/chat-files/${f.id}/attach`;
  for (const confirmed of [undefined, 'true', 1]) {
    const r = await call('POST', url, { as: 'Recruiter', body: { candidateId: b.id, confirmed } });
    assert.deepEqual([r.code, r.body.needsConfirmation], [409, true]);
  }
  assert.equal((await call('POST', url, { as: 'Recruiter', body: { confirmed: true } })).code, 400);
  assert.equal((await call('POST', url, { as: 'Recruiter', body: { candidateId: b.id, confirmed: true } })).code, 200);
  assert.deepEqual([a.resume_url ?? null, b.analysis_status], [null, 'pending']);
  assert.equal(audits.at(-1)[0], 'chat_file.attach');
  assert.equal((await call('POST', url, { as: 'Recruiter', body: { candidateId: a.id, confirmed: true } })).code, 404); // once only
});

test('chat file: never replaces a résumé', async () => {
  const f = chatFile();
  const c = add({ id: randomUUID(), resume_url: FILE('own') });
  const r = await call('POST', `/chat-files/${f.id}/attach`, { as: 'Recruiter', body: { candidateId: c.id, confirmed: true } });
  assert.deepEqual([r.code, c.resume_url, f.status], [409, FILE('own'), 'waiting']);
});

test('chat file: deleting removes the stored file, and is refused when its use cannot be checked', async () => {
  const files = keep();
  const f = chatFile({ resume_url: FILE('chat') });
  fail = (fn) => fn === 'release_resume_file';
  assert.equal((await call('DELETE', `/chat-files/${f.id}`, { as: 'Recruiter' })).code, 500);
  assert.deepEqual([f.status, files], ['waiting', []]);
  fail = null;
  assert.equal((await call('DELETE', `/chat-files/${f.id}`, { as: 'Recruiter' })).code, 200);
  assert.deepEqual([f.status, f.from_phone, f.file_name, files], ['closed', '', '', ['chat.pdf']]);
});

test('upload link: the server refuses a résumé without consent, or with contents that do not match', async () => {
  const c = add({ resume_upload_token: 'made-up-token', created_at: new Date().toISOString() });
  const stored = mock.method(Storage, 'uploadResume', async () => ({ url: FILE('sent') }));
  const send = async (consent, bytes = '%PDF-1.7 made-up') => {
    const form = new FormData();
    if (consent !== undefined) form.append('consent', consent);
    form.append('resume', new Blob([bytes], { type: 'application/pdf' }), 'cv.pdf');
    return (await fetch(`${base}/public/lead/made-up-token/resume`, { method: 'POST', body: form })).status;
  };
  for (const consent of [undefined, 'false', '1']) assert.equal(await send(consent), 400);
  assert.equal(await send('true', 'MZ program'), 400);
  assert.deepEqual([stored.mock.callCount(), c.resume_url ?? null], [0, null]);
  assert.equal(await send('true'), 200);
  assert.deepEqual([c.resume_url, c.analysis_status, Boolean(c.consent_at)], [FILE('sent'), 'pending', true]);
});

// ======================= must-have checks =======================
const { checkMustHaves, normalizeMustHaves } = require('../utils/mustHaves');
const MUST = normalizeMustHaves([{ question: 'Can you work in Kochi?', type: 'yes' }, { question: 'Monthly salary?', type: 'max', value: '25,000' }]);
const mustAnswer = (city, salary) => [{ question: 'Can you work in Kochi?', answer: city }, { question: 'Monthly salary?', answer: salary }];

test('must-have: answers are checked on the server, and missing or unreadable ones are sent back', () => {
  const met = (raw) => checkMustHaves(MUST, raw)?.map((a) => a.met);
  assert.deepEqual(met(mustAnswer('Yes', '₹ 25,000')), [true, true]);
  assert.deepEqual(met(JSON.stringify(mustAnswer('No', '40000'))), [false, false]);
  for (const bad of [undefined, 'nonsense', [], mustAnswer('Yes', ''), mustAnswer('Maybe', '1'), mustAnswer('Yes', 'twenty'), mustAnswer('Yes', '-5'), [null]]) assert.equal(checkMustHaves(MUST, bad), null);
  assert.deepEqual(checkMustHaves([], undefined), []);
  assert.deepEqual(checkMustHaves(MUST, [...mustAnswer('Yes', '1'), { question: 'Extra', answer: 'x', met: true }]).length, 2);
});

test('must-have: someone who does not match, or was never asked, is kept and not invited automatically', async () => {
  const job = { ...JOB, interviewConfig: { ...JOB.interviewConfig, mustHaves: MUST } };
  const create = mock.method(InterviewRepo, 'create', async () => null);
  mock.method(Ai, 'buildQuestions', async () => ({ questions: [], spares: [] }));
  const ai = { ai_analysis: { overallScore: 90 }, phone: P1 };
  const people = [checkMustHaves(MUST, mustAnswer('Yes', '20000')), checkMustHaves(MUST, mustAnswer('No', '20000')), []].map((screening_answers) => add({ ...ai, screening_answers }));
  const asked = async (c) => { const before = create.mock.callCount(); await Interviews.autoInvite(c.id, job); return create.mock.callCount() > before; };
  assert.deepEqual([await asked(people[0]), await asked(people[1]), await asked(people[2])], [true, false, false]);
  assert.deepEqual(people.map((c) => c.status), ['Applied', 'Applied', 'Applied']);
});

test('must-have: the upload link shows the questions without the wanted answers, and needs them answered', async () => {
  const job = { ...JOB, interviewConfig: { ...JOB.interviewConfig, mustHaves: MUST } };
  mock.method(JobRepo, 'findById', async () => job);
  mock.method(Storage, 'uploadResume', async () => ({ url: FILE('sent') }));
  const c = add({ resume_upload_token: 'made-up-token', created_at: new Date().toISOString() });
  const shown = (await call('GET', '/public/lead/made-up-token')).body.data;
  assert.deepEqual(shown.mustHaves, [{ question: 'Can you work in Kochi?', type: 'yes' }, { question: 'Monthly salary?', type: 'number' }]);
  const send = async (answers) => {
    const body = new FormData();
    body.append('consent', 'true');
    if (answers) body.append('mustHaves', JSON.stringify(answers));
    body.append('resume', new Blob(['%PDF-1.7 made-up'], { type: 'application/pdf' }), 'cv.pdf');
    return (await fetch(`${base}/public/lead/made-up-token/resume`, { method: 'POST', body })).status;
  };
  assert.equal(await send(), 400);
  assert.equal(c.resume_url, null);
  assert.equal(await send(mustAnswer('No', '90000')), 200); // kept for a recruiter, not refused
  assert.deepEqual([c.status, c.screening_answers.map((a) => a.met)], ['Applied', [false, false]]);
});

// ======================= reminders =======================
const { remindOnce, isDaytime } = require('../services/reminders');
const NOON = Date.UTC(2027, 0, 10, 6, 30); // 12:00 in India
const ago = (hours) => new Date(NOON - hours * 3600000).toISOString();
const remind = (settings) => { mock.method(SettingsRepo, 'get', async () => ({ remindersEnabledAt: ago(100), reminderHours: 24, ...settings })); return remindOnce({ now: NOON }); };

test('reminders: off by default, and never at night', async () => {
  add({ phone: P1, resume_requested_at: ago(30) });
  assert.deepEqual(await remind({ remindersEnabledAt: null }), { cv: 0, interviews: 0 });
  mock.method(SettingsRepo, 'get', async () => ({ remindersEnabledAt: ago(100), reminderHours: 1 }));
  await remindOnce({ now: NOON + 10 * 3600000 });
  assert.deepEqual(sent, []);
  assert.deepEqual([2.5, 3.5, 14, 14.5].map((h) => isDaytime(Date.UTC(2027, 0, 10) + h * 3600000)), [false, true, true, false]);
});

test('reminders: one each, only to people first messaged after they were switched on', async () => {
  const person = (i, row) => add({ name: `Test ${i}`, phone: `+91000000010${i}`, email: '', resume_requested_at: ago(30), ...row });
  person(1);
  person(2, { resume_requested_at: ago(120) }); // before it was switched on
  person(3, { resume_requested_at: ago(5) }); // too soon
  person(4, { resume_url: 'x' });
  person(5, { status: 'Rejected' });
  person(6, { withdrawn_at: ago(1) });
  person(7, { contact_hold: 'shared_phone' });
  person(8, { deleted_at: ago(1) });
  assert.deepEqual(await remind(), { cv: 1, interviews: 0 });
  await remind();
  assert.deepEqual(sent, ['+910000000101']);
});

test('reminders: a shared number, or a failed check, sends nothing', async () => {
  add({ name: 'Test One', phone: P1, resume_requested_at: ago(30) });
  add({ name: 'Test Two', phone: P1 });
  await remind();
  assert.deepEqual(sent, []);
  db.candidates = [];
  add({ name: 'Test Three', phone: P2, resume_requested_at: ago(30) });
  fail = (fn) => fn === 'contact_matches';
  await remind().catch(() => {});
  assert.deepEqual(sent, []);
});

test('reminders: an interview not started yet gets the same link once; a started or expired one does not', async () => {
  const c = add({ phone: P1 });
  const row = (status, expires, extra) => ({ id: randomUUID(), candidate_id: c.id, job_id: 'j1', status, link_version: 1, invited_at: ago(30), expires_at: new Date(NOON + expires * 3600000).toISOString(), ...extra });
  db.video_interviews = [row('invited', 48), row('in_progress', 48), row('invited', -1)];
  assert.deepEqual(await remind(), { cv: 0, interviews: 1 });
  await remind();
  assert.deepEqual(invites, [`whatsapp ${P1}`]);
  assert.equal(db.video_interviews[0].status, 'invited');
});

// ======================= thank-you after an interview =======================
const { thankOnce } = require('../services/reminders');
const thanks = (settings, now = NOON) => { mock.method(SettingsRepo, 'get', async () => ({ whatsappThanksTemplateName: 'interview_completed', ...settings })); return thankOnce({ now }); };
const thanked = [];
const finished = (c, row) => ({ id: randomUUID(), candidate_id: c.id, job_id: 'j1', status: 'submitted', questions: ['a', 'b'], current_question: 2, submitted_at: ago(0.1), ...row });
const catchThanks = () => { thanked.length = 0; mock.method(WhatsApp, 'sendInterviewThanks', async (_, m) => { thanked.push(m.toPhone); return { sent: true }; }); };

test('thank-you: once, only to someone who just answered every question, and off until it is named', async () => {
  catchThanks();
  const person = (i, row) => add({ name: `Test ${i}`, phone: `+91000000020${i}`, email: '', ...row });
  db.video_interviews = [
    finished(person(1)),
    finished(person(2), { status: 'completed' }), // scored before the message went out
    finished(person(3), { current_question: 1 }), // ran out of time
    finished(person(4), { submitted_at: ago(3) }), // finished before it was switched on
    finished(person(5), { status: 'in_progress', submitted_at: null }),
    finished(person(6, { status: 'Rejected' })),
    finished(person(7, { withdrawn_at: ago(1) })),
    finished(person(8, { contact_hold: 'shared_phone' })),
    finished(person(9, { deleted_at: ago(1) })),
  ];
  assert.deepEqual(await thanks({ whatsappThanksTemplateName: '' }), { thanked: 0 });
  assert.deepEqual(thanked, []);
  assert.deepEqual(await thanks(), { thanked: 2 });
  assert.deepEqual(await thanks(), { thanked: 0 });
  assert.deepEqual(thanked, ['+910000000201', '+910000000202']);
  assert.deepEqual(db.video_interviews.slice(0, 2).map((v) => v.status), ['submitted', 'completed']);
});

test('thank-you: a shared number, or a failed check, sends nothing', async () => {
  catchThanks();
  db.video_interviews = [finished(add({ name: 'Test One', phone: P1 }))];
  add({ name: 'Test Two', phone: P1 });
  await thanks();
  db.candidates = [];
  db.video_interviews = [finished(add({ name: 'Test Three', phone: P2 }))];
  fail = (fn) => fn === 'contact_matches';
  await thanks().catch(() => {});
  assert.deepEqual(thanked, []);
});

test('thank-you: the message carries only a neutral greeting and the job', async () => {
  const post = mock.method(axios, 'post', async () => ({ data: { messages: [{ id: 'm1' }] } })).mock;
  const settings = { whatsappAccessToken: 'made-up', whatsappPhoneNumberId: '1', whatsappThanksTemplateName: 'interview_completed' };
  assert.equal((await WhatsApp.sendInterviewThanks(settings, { toPhone: P1, jobTitle: 'Sales Executive' })).sent, true);
  const { template } = post.calls[0].arguments[1];
  assert.equal(template.name, 'interview_completed');
  assert.deepEqual(template.components[0].parameters.map((p) => p.text), ['there', 'Sales Executive']);
  assert.equal((await WhatsApp.sendInterviewThanks({ ...settings, whatsappThanksTemplateName: '' }, { toPhone: P1 })).skipped, 'not_configured');
});

// ======================= meeting times and offers =======================
const SLOT = (days) => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + days, 5)).toISOString();
const makeLink = (c, body, as = 'Recruiter') => call('POST', '/candidate-links', { as, body: { candidateId: c.id, ...body } });
const tokenOf = (r) => r.body.data.url.split('/').pop();

test('links: only recruiters can create, see or cancel one', async () => {
  const c = add({});
  const body = { kind: 'meeting', slots: [SLOT(2)] };
  for (const [as, code] of [[null, 401], ['Hiring Manager', 403]]) {
    assert.equal((await makeLink(c, body, as)).code, code);
    assert.equal((await call('GET', `/candidate-links?candidateId=${randomUUID()}`, { as })).code, code);
    assert.equal((await call('DELETE', `/candidate-links/${randomUUID()}`, { as })).code, code);
  }
  assert.equal((await makeLink(c, { kind: 'meeting', slots: [SLOT(-2), 'nonsense'] })).code, 400);
  assert.equal((await makeLink(c, { kind: 'offer', letter: 'short' })).code, 400);
  assert.equal(db.candidate_links?.length || 0, 0);
});

test('meeting: the candidate picks one offered time, once; staff are told and the stage does not change', async () => {
  const c = add({});
  const token = tokenOf(await makeLink(c, { kind: 'meeting', slots: [SLOT(2), SLOT(3)], place: 'Synthetic office' }));
  const url = `/public/reply/${token}`;
  const shown = (await call('GET', url)).body.data;
  assert.deepEqual([shown.slots, shown.place, JSON.stringify(shown).includes('Test Person')], [[SLOT(2), SLOT(3)], '', false]);
  assert.equal((await call('POST', url, { body: { slot: SLOT(9) } })).code, 400);
  assert.equal((await call('POST', url, { body: { slot: SLOT(3) } })).code, 200);
  assert.equal((await call('POST', url, { body: { slot: SLOT(2) } })).code, 409);
  assert.deepEqual([c.status, c.interviews.map((i) => i.scheduledAt), db.notifications.length], ['Applied', [SLOT(3)], 2]);
  const second = tokenOf(await makeLink(add({}), { kind: 'meeting', slots: [SLOT(2), SLOT(3)] }));
  assert.deepEqual((await call('GET', `/public/reply/${second}`)).body.data.slots, [SLOT(2)]); // the other time is taken
});

test('offer: accepting needs a typed name, can happen once, and does not mark anyone as hired', async () => {
  const c = add({});
  const letter = 'We are pleased to offer you this synthetic position at a made-up company.';
  const url = `/public/reply/${tokenOf(await makeLink(c, { kind: 'offer', letter }))}`;
  assert.equal((await call('GET', url)).body.data.letter, letter);
  for (const body of [{}, { accept: 'true', name: 'Test' }, { accept: true }, { accept: true, name: ' ' }]) assert.equal((await call('POST', url, { body })).code, 400);
  assert.equal((await call('POST', url, { body: { accept: true, name: 'Test Person' } })).code, 200);
  assert.equal((await call('POST', url, { body: { accept: false } })).code, 409);
  assert.deepEqual([c.status, db.candidate_links[0].status, db.candidate_links[0].details], ['Applied', 'accepted', { letter, signedName: 'Test Person' }]);
});

test('links: cancelled, expired, unknown and deleted-person links show nothing', async () => {
  const c = add({});
  const letter = 'We are pleased to offer you this synthetic position at a made-up company.';
  const made = await makeLink(c, { kind: 'offer', letter });
  const url = `/public/reply/${tokenOf(made)}`;
  const row = db.candidate_links[0];
  const code = async () => (await call('GET', url)).code;
  row.expires_at = '2020-01-01T00:00:00Z'; assert.equal(await code(), 410);
  row.expires_at = SLOT(5); c.deleted_at = SLOT(0); assert.equal(await code(), 404);
  c.deleted_at = null; assert.equal(await code(), 200);
  assert.equal((await call('DELETE', `/candidate-links/${row.id}`, { as: 'Recruiter' })).code, 200);
  assert.equal(await code(), 404);
  assert.equal((await call('POST', url, { body: { accept: true, name: 'Test Person' } })).code, 404);
  assert.equal((await call('GET', `/public/reply/${'0'.repeat(48)}`)).code, 404);
});

// ======================= hiring steps =======================
test('steps: signed-in staff only, and a hiring manager does not see people waiting to send a CV', async () => {
  const job = randomUUID();
  db.jobs = [{ id: job, title: 'Sales', status: 'Active' }];
  db.workflow = [{ job_id: job, step: 'waiting', todo: 'ask_cv', people: '2' }, { job_id: job, step: 'cv', todo: 'invite', people: '3' }, { job_id: job, step: 'cv', todo: null, people: '1' }];
  db.chat_files = [{ id: 'f', status: 'waiting' }];
  db.candidate_steps = [{ id: 'p1', job_id: job, step: 'waiting', name: 'Test One', resume_score: null, interview_score: null }];
  for (const url of ['/workflow', `/workflow/${job}`]) assert.equal((await call('GET', url)).code, 401);
  const seen = async (as) => { const { jobs: [j], chatFiles } = (await call('GET', '/workflow', { as })).body.data; return [j.steps, j.todos, chatFiles]; };
  assert.deepEqual(await seen('Recruiter'), [{ waiting: 2, cv: 4 }, { ask_cv: 2, invite: 3 }, 1]);
  assert.deepEqual(await seen('Hiring Manager'), [{ cv: 4 }, { invite: 3 }, 0]);
  assert.equal((await call('GET', `/workflow/${job}?step=waiting`, { as: 'Hiring Manager' })).code, 403);
  assert.deepEqual((await call('GET', `/workflow/${job}?step=waiting`, { as: 'Recruiter' })).body.data.people.map((p) => p.name), ['Test One']);
  assert.equal((await call('GET', '/workflow/nonsense', { as: 'Recruiter' })).code, 404);
  fail = (fn) => fn === 'workflow_counts';
  assert.equal((await call('GET', '/workflow', { as: 'Recruiter' })).code, 500); // never shown as zero
});
