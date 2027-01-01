const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = 'unit-only-7Qm2Vx9Lr4Tz8Kb1Nc6Wd3Hf5Jg0';
process.env.APP_URL = 'https://careers.example.test';

const Repo = require('../models/videoInterviewRepo');
const CandidateRepo = require('../models/candidateRepo');
const JobRepo = require('../models/jobRepo');
const SettingsRepo = require('../models/settingsRepo');
const AuditRepo = require('../models/auditRepo');
const Ai = require('../services/interviewAi');
const Storage = require('../services/interviewStorage');
const WhatsApp = require('../services/whatsappService');
const Email = require('../services/emailService');
const Interviews = require('../services/videoInterviewService');

const candidate = { _id: 'c1', jobId: 'j1', name: 'Meera', phone: '+919800000000', email: 'm@example.test', status: 'Applied', analysisStatus: 'completed', aiAnalysis: { overallScore: 80 } };
const job = { _id: 'j1', title: 'Sales', status: 'Active', interviewConfig: { enabled: true, minScore: 70 } };
const queued = { id: '11111111-2222-4333-8444-555555555555', job_id: 'j1', candidate_id: 'c1', status: 'queued', attempts: 1, questions: [], config: {} };
let updates;

beforeEach(() => {
  updates = [];
  mock.method(Repo, 'update', async (id, patch) => { updates.push(patch); return { id, ...patch }; });
  mock.method(Repo, 'create', async (row) => ({ id: 'i1', ...row }));
  mock.method(AuditRepo, 'log', async () => {});
  mock.method(SettingsRepo, 'get', async () => ({}));
  mock.method(JobRepo, 'findById', async () => job);
  mock.method(CandidateRepo, 'findByIdApi', async () => candidate);
  mock.method(CandidateRepo, 'listByContact', async () => []);
  mock.method(Ai, 'buildQuestions', async () => ['Q1', 'Q2']);
  mock.method(console, 'error', () => {});
});
afterEach(() => mock.restoreAll());

test('autoInvite only invites eligible candidates of an active, enabled job', async () => {
  assert.ok(await Interviews.autoInvite('c1', job));
  assert.equal(await Interviews.autoInvite('c1', { ...job, status: 'Closed' }), null);
  assert.equal(await Interviews.autoInvite('c1', { ...job, interviewConfig: { enabled: false } }), null);
  for (const change of [{ aiAnalysis: { overallScore: 69 } }, { status: 'Rejected' }, { withdrawnAt: 'x' }, { analysisStatus: 'failed' }]) {
    CandidateRepo.findByIdApi.mock.mockImplementation(async () => ({ ...candidate, ...change }));
    assert.equal(await Interviews.autoInvite('c1', job), null, JSON.stringify(change));
  }
});

test('an invite counts as sent when either channel works', async () => {
  mock.method(WhatsApp, 'sendInterviewInvite', async () => ({ sent: false, error: 'no template' }));
  mock.method(Email, 'sendVideoInterviewInvite', async () => ({ sent: true }));
  await Interviews.handleInvite(queued);
  assert.equal(updates.at(-1).status, 'invited');
  assert.deepEqual(updates.at(-1).invite_channels, ['email']);
  assert.equal(updates.at(-1).last_error, null);
});

test('an invite is retried, then left for the recruiter to share by hand', async () => {
  mock.method(WhatsApp, 'sendInterviewInvite', async () => ({ sent: false, error: 'down' }));
  mock.method(Email, 'sendVideoInterviewInvite', async () => ({ sent: false }));
  await Interviews.handleInvite(queued);
  assert.equal(updates.at(-1).status, undefined);
  assert.ok(new Date(updates.at(-1).next_attempt_at) > new Date());
  await Interviews.handleInvite({ ...queued, attempts: 4 });
  assert.equal(updates.at(-1).status, 'invited');
  assert.match(updates.at(-1).last_error, /Not delivered\. WhatsApp: down/);
});

test('without a speech-to-text key the interview completes unscored', async () => {
  mock.method(Repo, 'listAnswers', async () => []);
  mock.method(Repo, 'listEvents', async () => []);
  mock.method(Ai, 'transcriptionTarget', () => null);
  await Interviews.handleEvaluation({ ...queued, status: 'submitted', questions: ['Q1'] });
  assert.equal(updates.at(-1).status, 'completed');
  assert.equal(updates.at(-1).score, null);
});

test('scoring reuses saved transcripts and gives up after the last attempt', async () => {
  mock.method(Repo, 'listAnswers', async () => [{ question_index: 0, transcript: 'saved', video_path: 'a' }, { question_index: 1, transcript: null, video_path: 'b' }]);
  mock.method(Repo, 'listEvents', async () => []);
  mock.method(Repo, 'updateAnswer', async () => {});
  mock.method(Storage, 'download', async () => ({ buffer: Buffer.alloc(2000), mime: 'video/webm' }));
  mock.method(Ai, 'transcriptionTarget', () => ({}));
  const transcribe = mock.method(Ai, 'transcribe', async () => 'fresh');
  const evaluate = mock.method(Ai, 'evaluate', async () => ({ score: 75, evaluation: {} }));
  const row = { ...queued, status: 'submitted', questions: ['Q1', 'Q2'] };
  await Interviews.handleEvaluation(row);
  assert.equal(transcribe.mock.callCount(), 1);
  assert.deepEqual(evaluate.mock.calls[0].arguments[3], ['saved', 'fresh']);
  assert.equal(updates.at(-1).score, 75);

  evaluate.mock.mockImplementation(async () => { throw new Error('bad json'); });
  await Interviews.handleEvaluation(row);
  assert.equal(updates.at(-1).status, undefined);
  await Interviews.handleEvaluation({ ...row, attempts: 4 });
  assert.equal(updates.at(-1).status, 'failed');
});

test('a new link replaces the old one and repeats only the interrupted question', async () => {
  const removed = mock.method(Repo, 'removeUnfinishedAnswer', async () => {});
  const events = mock.method(Repo, 'addEvents', async () => {});
  const row = { ...queued, status: 'in_progress', link_version: 1, current_question: 1, started_at: 'x' };
  await Interviews.sendNewLink(row);
  assert.equal(updates.at(-1).status, 'queued');
  assert.equal(updates.at(-1).link_version, 2);
  assert.equal(updates.at(-1).session_id, null);
  assert.deepEqual(removed.mock.calls[0].arguments, [row.id, 1]);
  assert.equal(events.mock.calls[0].arguments[0][0].type, 'new_link');
  assert.notEqual(Interviews.linkFor(row), Interviews.linkFor({ ...row, link_version: 2 }));

  // Changed in the meantime: nothing is discarded.
  Repo.update.mock.mockImplementation(async () => null);
  assert.equal(await Interviews.sendNewLink(row), null);
  assert.equal(removed.mock.callCount(), 1);
});

test('scoring pauses between answers and keeps what is finished', async () => {
  mock.method(Repo, 'listAnswers', async () => [0, 1].map((i) => ({ question_index: i, transcript: null, video_path: `p${i}` })));
  mock.method(Repo, 'listEvents', async () => []);
  const saved = mock.method(Repo, 'updateAnswer', async () => {});
  mock.method(Storage, 'download', async () => ({ buffer: Buffer.alloc(2000), mime: 'video/webm' }));
  mock.method(Ai, 'transcriptionTarget', () => ({}));
  mock.method(Ai, 'transcribe', async () => 'text');
  const evaluate = mock.method(Ai, 'evaluate', async () => ({ score: 1, evaluation: {} }));
  await Interviews.handleEvaluation(
    { ...queued, status: 'submitted', questions: ['Q1', 'Q2'] },
    { shouldStop: () => saved.mock.callCount() === 1 });
  assert.equal(saved.mock.callCount(), 1);
  assert.equal(evaluate.mock.callCount(), 0);
  assert.deepEqual(updates, [{ locked_at: null, attempts: 0 }]);
});

test('a stuck provider call becomes a failed attempt and finally gives up', async () => {
  mock.method(Repo, 'listAnswers', async () => []);
  mock.method(Repo, 'listEvents', async () => []);
  mock.method(Ai, 'transcriptionTarget', () => ({}));
  mock.method(Ai, 'evaluate', () => new Promise(() => {}));
  const row = { ...queued, status: 'submitted', questions: ['Q1'] };
  await Interviews.handleEvaluation(row, { hardStopAt: Date.now() + 20 });
  assert.match(updates.at(-1).last_error, /too long/);
  assert.ok(new Date(updates.at(-1).next_attempt_at) > new Date());
  await Interviews.handleEvaluation({ ...row, attempts: 4 }, { hardStopAt: Date.now() + 20 });
  assert.equal(updates.at(-1).status, 'failed');
});

test('a lost answer is explained to staff and kept away from the AI', async () => {
  const AIService = require('../services/aiService');
  mock.restoreAll();
  const saved = [];
  mock.method(Repo, 'update', async (_, patch) => { saved.push(patch); return patch; });
  mock.method(require('../models/settingsRepo'), 'get', async () => ({}));
  mock.method(require('../models/jobRepo'), 'findById', async () => ({ title: 'Synthetic', requiredSkills: [], interviewConfig: { scoring: { relevance: 5, evidence: 5, knowledge: 0, clarity: 0, notes: 'Mentions a refund' } } }));
  mock.method(Repo, 'listAnswers', async () => [{ question_index: 0, transcript: 'spoke', video_path: 'a' }, { question_index: 1, transcript: null, video_path: null }]);
  mock.method(Repo, 'listEvents', async () => [{ type: 'mic_lost', question_index: 1, duration_ms: 0 }]);
  mock.method(Ai, 'transcriptionTarget', () => ({}));
  const ai = mock.method(AIService, 'completeJson', async () => ({ answers: [{ index: 0, marks: { relevance: 90, evidence: 50, knowledge: 50, clarity: 50 } }], summary: 's' }));
  await Interviews.handleEvaluation({ ...queued, status: 'submitted', questions: ['First one?', 'Second one?'] });
  const done = saved.at(-1);
  assert.deepEqual([done.status, done.score, done.evaluation.answers[1].score], ['completed', 70, null]);
  assert.match(done.last_error, /Question 2 could not be recorded/);
  assert.doesNotMatch(ai.mock.calls[0].arguments[1], /Second one/);
  assert.match(ai.mock.calls[0].arguments[1], /Mentions a refund/); // the job's own guidance and weights were used
  assert.doesNotMatch(JSON.stringify(done), /reject/i);
});

test('a recording of a few bytes is a lost answer: never sent to the AI, never a zero', async () => {
  mock.restoreAll();
  const saved = [];
  mock.method(Repo, 'update', async (_, patch) => { saved.push(patch); return patch; });
  mock.method(Repo, 'updateAnswer', async () => ({}));
  mock.method(require('../models/settingsRepo'), 'get', async () => ({}));
  mock.method(require('../models/jobRepo'), 'findById', async () => ({ title: 'Synthetic', requiredSkills: [] }));
  mock.method(Repo, 'listAnswers', async () => [{ question_index: 0, transcript: null, video_path: 'tiny' }]);
  mock.method(Repo, 'listEvents', async () => [{ type: 'mic_lost', question_index: 0, duration_ms: 0 }]);
  mock.method(Ai, 'transcriptionTarget', () => ({}));
  mock.method(require('../services/interviewStorage'), 'download', async () => ({ buffer: Buffer.alloc(5), mime: 'video/webm' }));
  const transcribe = mock.method(Ai, 'transcribe', async () => 'invented');
  await Interviews.handleEvaluation({ ...queued, status: 'submitted', questions: ['Only one?'] });
  assert.equal(transcribe.mock.callCount(), 0);
  assert.deepEqual([saved.at(-1).status, saved.at(-1).score], ['completed', null]);
  assert.match(saved.at(-1).last_error, /Question 1 could not be recorded/);
});
