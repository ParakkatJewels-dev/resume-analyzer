// People decide, not the checks: nothing here may reject, drop or merge an
// applicant, or treat missing consent as given. All data is made up.
const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
process.env.SUPABASE_URL = 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
process.env.JWT_SECRET = 'unit-only-7Qm2Vx9Lr4Tz8Kb1Nc6Wd3Hf5Jg0';

// Record database writes instead of making them.
const supabase = require('../config/supabase');
const writes = [];
const table = { update: (v) => { writes.push(v); return table; }, eq: () => table, is: async () => ({ error: null }) };
supabase.getClient = () => ({ from: () => table });

const CandidateRepo = require('../models/candidateRepo');
const JobRepo = require('../models/jobRepo');
const AuditRepo = require('../models/auditRepo');
const SettingsRepo = require('../models/settingsRepo');
const Repo = require('../models/videoInterviewRepo');
const Storage = require('../services/storageService');
const Videos = require('../services/interviewStorage');
const Parser = require('../services/parserService');
const AI = require('../services/aiService');
const Embedding = require('../services/embeddingService');
const Interviews = require('../services/videoInterviewService');
const worker = require('../services/analysisWorker');
const controller = require('../controllers/videoInterviewController');

const job = { _id: 'j1', title: 'Sales' };
const ID_CARD = 'Government of India specimen card number 0000 name Test Person address one two three four five six';
beforeEach(() => {
  writes.length = 0;
  mock.method(console, 'log', () => {});
  mock.method(AuditRepo, 'log', async () => {});
  mock.method(JobRepo, 'findById', async () => job);
});
afterEach(() => mock.restoreAll());

// ---- files that may not be a résumé ----
const analyse = async (row, text) => {
  const queue = [{ id: 'c1', job_id: 'j1', resume_url: 'x', email: 'a@example.test', phone: '', source: 'Application', ...row }];
  mock.method(CandidateRepo, 'resetStaleProcessing', async () => 0);
  mock.method(CandidateRepo, 'claimNextPending', async () => queue.shift() || null);
  mock.method(CandidateRepo, 'isDeleted', async () => false);
  mock.method(CandidateRepo, 'completeAnalysis', async () => true);
  mock.method(CandidateRepo, 'findByIdApi', async () => null);
  mock.method(SettingsRepo, 'get', async () => ({}));
  mock.method(Storage, 'downloadResume', async () => ({ buffer: Buffer.from(''), mimeType: '', originalName: '' }));
  mock.method(Parser, 'extractText', async () => text);
  mock.method(Embedding, 'embedCandidate', async () => null);
  const invite = mock.method(Interviews, 'autoInvite', async () => null);
  const ai = mock.method(AI, 'analyzeResume', async () => ({}));
  await worker.drainOnce();
  return { ai: ai.mock.callCount(), invites: invite.mock.callCount() };
};

test('a file that does not look like a résumé is held for review, never rejected', async () => {
  const r = await analyse({}, ID_CARD);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].analysis_status, 'rejected'); // the stored name for "needs review"
  assert.match(writes[0].analysis_error, /identity or official/);
  assert.equal('status' in writes[0], false); // the application itself stays open
  assert.deepEqual([r.ai, r.invites], [0, 0]);
});

test('a résumé without contact details is held for review too', async () => {
  const r = await analyse({ email: '', phone: '' }, 'Experience and education and skills listed here');
  assert.match(writes[0].analysis_error, /No contact details/);
  assert.equal('status' in writes[0], false);
  assert.equal(r.ai, 0);
});

test('a recruiter can have a held file analysed anyway', async () => {
  const r = await analyse({ analysis_error: CandidateRepo.REVIEWED }, ID_CARD);
  assert.equal(writes.length, 0);
  assert.equal(r.ai, 1);
});

// ---- consent ----
const call = async (fn, interview, body, params = {}) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await fn({ interview, body, params }, res, (e) => { throw e; });
  return res;
};
const SESSION = 'synthetic-session-0001';
const active = (extra) => ({
  id: 'i1', status: 'in_progress', expires_at: new Date(Date.now() + 3600000).toISOString(), current_question: 0,
  session_id: require('crypto').createHash('sha256').update(SESSION).digest('hex').slice(0, 32),
  questions: ['q'], config: { prepSeconds: 0, answerSeconds: 60 }, ...extra,
});

test('an interview cannot start without an explicit yes to recording', async () => {
  const update = mock.method(Repo, 'update', async () => ({}));
  const row = active({ status: 'invited', session_id: null });
  for (const consent of [undefined, false, 'true', 1]) {
    assert.equal((await call(controller.start, row, { consent, sessionId: SESSION })).code, 400);
  }
  assert.equal(update.mock.callCount(), 0);
  assert.equal((await call(controller.start, row, { consent: true, sessionId: SESSION })).code, 200);
  assert.ok(update.mock.calls[0].arguments[1].consent_at);
});

test('no upload link is given for an interview without recorded consent', async () => {
  const create = mock.method(Videos, 'createUpload', async () => ({ path: 'p', uploadUrl: 'u' }));
  mock.method(Repo, 'findAnswer', async () => ({ started_at: new Date().toISOString() }));
  mock.method(Repo, 'updateAnswer', async () => ({}));
  const body = { sessionId: SESSION, mimeType: 'video/webm' };
  assert.equal((await call(controller.createUpload, active({ consent_at: null }), body, { index: '0' })).code, 403);
  assert.equal(create.mock.callCount(), 0);
  assert.equal((await call(controller.createUpload, active({ consent_at: new Date().toISOString() }), body, { index: '0' })).code, 200);
});
