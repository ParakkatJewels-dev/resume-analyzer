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
  mock.method(Ai, 'buildQuestions', async () => ({ questions: [{ text: 'Q1', points: 'p1', seconds: 60 }, { text: 'Q2', points: '', seconds: 0 }], spares: [{ text: 'S1', points: 'sp', seconds: 0 }] }));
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
  const frozen = updates.find((u) => u.questions);
  assert.deepEqual([frozen.questions, frozen.config.guides, frozen.config.seconds, frozen.config.spares.length], [['Q1', 'Q2', 'Please tell us more about one thing you said today.'], ['p1', '', ''], [60, 0, 0], 1]);
  assert.equal(frozen.config.followUpIndex, 2);
});

test('an interrupted question is dropped and the next spare asked, once per spare', async () => {
  const removed = mock.method(Repo, 'removeUnfinishedAnswer', async () => {});
  const events = mock.method(Repo, 'addEvents', async () => {});
  const row = { ...queued, status: 'in_progress', current_question: 1, updated_at: 'v1', questions: ['Q1', 'Q2'], config: { guides: ['a', 'b'], seconds: [60, 60], spares: [{ text: 'S1', points: 'sp', seconds: 0 }], replaced: [] } };
  const update = mock.method(Repo, 'update', async (id, patch) => ({ ...row, ...patch }));
  const after = await Interviews.replaceQuestion(row, 1, 0);
  assert.deepEqual([after.questions, after.config.guides, after.config.seconds, after.config.spares], [['Q1', 'S1'], ['a', 'sp'], [60, 0], []]);
  assert.deepEqual(after.config.replaced, [{ index: 1, question: 'Q2' }]); // staff can still see it
  assert.deepEqual(update.mock.calls[0].arguments[2], { status: 'in_progress', current_question: 1, updated_at: 'v1' });
  assert.deepEqual([removed.mock.callCount(), events.mock.calls[0].arguments[0][0].type], [1, 'replaced']);

  assert.equal(await Interviews.replaceQuestion(after, 1, 0), after); // the reply was lost: same answer, no spare used
  assert.equal(update.mock.callCount(), 1);
  assert.equal(await Interviews.replaceQuestion(after, 1, 1), null); // none left
  assert.equal(await Interviews.replaceQuestion({ ...row, config: {} }, 1, 0), null); // offered before this existed
  assert.equal(await Interviews.replaceQuestion(row, 1, NaN), null);
  update.mock.mockImplementation(async () => null); // changed meanwhile
  const before = removed.mock.callCount();
  assert.equal(await Interviews.replaceQuestion(row, 1, 0), null);
  assert.equal(removed.mock.callCount(), before);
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

test('a long answer written down in a few words is read again, and flagged if that does not help', async () => {
  const full = 'I connect the shop with a webhook and then '.repeat(5).trim();
  const saved = [];
  mock.method(Repo, 'listAnswers', async () => [{ question_index: 0, transcript: null, video_path: 'a', duration_ms: 48000 }]);
  mock.method(Repo, 'listEvents', async () => []);
  mock.method(Repo, 'updateAnswer', async (_, i, patch) => { saved.push(patch.transcript); });
  mock.method(Storage, 'download', async () => ({ buffer: Buffer.alloc(2000), mime: 'video/webm' }));
  mock.method(Ai, 'transcriptionTarget', () => ({}));
  mock.method(Ai, 'evaluate', async () => ({ score: 50, evaluation: { concerns: ['Own concern'] } }));
  const row = { ...queued, status: 'submitted', questions: ['Q1'] };
  for (const [second, kept, concerns] of [
    [async () => full, full, ['Own concern']],
    [async () => 'webhook', 'shopify webhook [unclear] payment', null],
    [async () => { throw new Error('down'); }, 'shopify webhook [unclear] payment', null],
  ]) {
    const transcribe = mock.method(Ai, 'transcribe', async (_, { again }) => (again ? second() : 'shopify webhook [unclear] payment'));
    await Interviews.handleEvaluation(row);
    assert.equal(transcribe.mock.callCount(), 2);
    assert.equal(saved.at(-1), kept);
    assert.equal(updates.at(-1).score, 50);
    if (concerns) assert.deepEqual(updates.at(-1).evaluation.concerns, concerns);
    else assert.match(updates.at(-1).evaluation.concerns[0], /question 1 could be written down.*watch/);
  }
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
  mock.method(Repo, 'listAnswers', async () => [{ question_index: 0, transcript: 'I greet every customer politely', video_path: 'a' }, { question_index: 1, transcript: null, video_path: null }]);
  mock.method(Repo, 'listEvents', async () => [{ type: 'mic_lost', question_index: 1, duration_ms: 0 }]);
  mock.method(Ai, 'transcriptionTarget', () => ({}));
  const ai = mock.method(AIService, 'completeJson', async () => ({ answers: [{ index: 0, points: [{ point: 'Greets', met: 'yes', quote: 'greet every customer' }], marks: { relevance: 90, evidence: 50, knowledge: 50, clarity: 50 } }], summary: 's' }));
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

const ML = 'ഒരു ചോദ്യം';
const inviteWith = async (interviewConfig, translate) => {
  mock.restoreAll();
  const saved = [];
  mock.method(console, 'error', () => {});
  mock.method(Repo, 'update', async (_, patch) => { saved.push(patch); return patch; });
  mock.method(require('../models/settingsRepo'), 'get', async () => ({}));
  mock.method(require('../models/jobRepo'), 'findById', async () => ({ title: 'Synthetic', interviewConfig }));
  mock.method(require('../models/candidateRepo'), 'findByIdApi', async () => ({ _id: 'c', name: 'Synthetic' }));
  mock.method(require('../services/contactGuard'), 'review', async () => ['unchecked']); // nothing can be sent
  mock.method(Ai, 'buildQuestions', async () => ({ questions: ['A?', 'B?'].map((text) => ({ text, points: '', seconds: 0 })), spares: [{ text: 'S?', points: '', seconds: 0 }] }));
  mock.method(Ai, 'translateQuestions', translate);
  await Interviews.handleInvite({ ...queued, questions: [], config: {} });
  return saved.find((u) => u.questions);
};

test('questions are translated with their spares, and stay in English when that fails', async () => {
  const done = await inviteWith({ language: 'choice' }, async (_, texts) => texts.map((t) => `${ML} ${t}`));
  assert.deepEqual(done.config.translations.slice(0, 2), [`${ML} A?`, `${ML} B?`]);
  assert.equal(done.config.spares[0].translation, `${ML} S?`);
  assert.equal(done.config.translations.length, done.questions.length);
  for (const broken of [async () => null, async () => { throw new Error('down'); }]) {
    const plain = await inviteWith({ language: 'ml' }, broken);
    assert.deepEqual([plain.config.language, plain.config.translations, plain.questions.length], ['en', [], 3]);
  }
  // The applicant chooses unless a job says otherwise, and one failed try is not the end.
  let tries = 0;
  const second = await inviteWith({}, async (_, texts) => { tries += 1; return tries === 1 ? null : texts.map((t) => `${ML} ${t}`); });
  assert.deepEqual([second.config.language, second.config.translations[0], tries], ['choice', `${ML} A?`, 2]);
  const off = await inviteWith({ language: 'en', followUp: false }, async () => assert.fail('English needs no translation'));
  assert.deepEqual([off.questions, off.config.followUpIndex], [['A?', 'B?'], null]);
});

const followUpRow = { ...queued, status: 'in_progress', current_question: 2, updated_at: 'v1', questions: ['A?', 'B?', 'Standard?'], config: { followUpIndex: 2, language: 'choice', guides: ['a', 'b', ''], translations: ['1', '2', '3'], checkRecording: true } };
const followUpWorld = ({ written, existing = null } = {}) => {
  mock.restoreAll();
  mock.method(console, 'error', () => {});
  const world = { events: [], transcripts: [] };
  mock.method(require('../models/settingsRepo'), 'get', async () => ({}));
  mock.method(require('../models/jobRepo'), 'findById', async () => ({ title: 'Synthetic' }));
  mock.method(Repo, 'findAnswer', async () => existing);
  mock.method(Repo, 'listAnswers', async () => [[0, 4000], [1, 9000]].map(([i, ms]) => ({ question_index: i, duration_ms: ms, video_path: `v${i}`, completed_at: 'x', transcript: null })));
  mock.method(Repo, 'updateAnswer', async (_, i, patch) => { world.transcripts.push([i, patch.transcript]); });
  mock.method(Repo, 'addEvents', async (rows) => { world.events.push(...rows); });
  mock.method(Repo, 'update', async (_, patch, where) => { world.where = where; return { ...followUpRow, ...patch }; });
  mock.method(Storage, 'download', async () => ({ buffer: Buffer.alloc(2000), mime: 'video/webm' }));
  mock.method(Ai, 'transcriptionTarget', () => ({}));
  mock.method(Ai, 'transcribe', async (_, { signs }) => { signs.push({ type: 'other_voice', atMs: 4000 }); return 'I sold rings'; });
  world.write = mock.method(Ai, 'writeFollowUp', written || (async () => ({ text: 'Which ring sold best?', translation: ML, points: 'names one' })));
  return world;
};

test('the last question is written from the longest answer, and what was noticed is kept', async () => {
  const world = followUpWorld();
  const row = await Interviews.prepareFollowUp(followUpRow);
  assert.deepEqual([row.questions[2], row.config.translations[2], row.config.guides], ['Which ring sold best?', ML, ['a', 'b', 'names one']]);
  assert.deepEqual(world.transcripts, [[1, 'I sold rings']]); // saved, so scoring does not pay for it again
  assert.deepEqual([world.events[0].type, world.events[0].at_ms, world.events[0].question_index], ['other_voice', 4000, 1]);
  assert.deepEqual(world.where, { status: 'in_progress', current_question: 2, updated_at: 'v1' });
});

test('without a follow-up the standard question is asked; one that was shown never changes', async () => {
  for (const written of [async () => null, async () => { throw new Error('down'); }]) {
    followUpWorld({ written });
    assert.equal((await Interviews.prepareFollowUp(followUpRow)).questions[2], 'Standard?');
  }
  const thin = followUpWorld(); // half a minute, three words: too little to ask about, and not kept for scoring
  mock.method(Repo, 'listAnswers', async () => [{ question_index: 1, duration_ms: 30000, video_path: 'v1', completed_at: 'x', transcript: null }]);
  assert.equal((await Interviews.prepareFollowUp(followUpRow)).questions[2], 'Standard?');
  assert.deepEqual([thin.transcripts, thin.events, thin.write.mock.callCount()], [[], [], 0]);
  const world = followUpWorld({ existing: { started_at: 'x' } });
  assert.equal(await Interviews.prepareFollowUp(followUpRow), followUpRow);
  const dropped = { ...followUpRow, config: { ...followUpRow.config, replaced: [{ index: 2 }] } };
  assert.equal(await Interviews.prepareFollowUp(dropped), dropped);
  assert.equal(await Interviews.prepareFollowUp({ ...followUpRow, current_question: 1 }).then((r) => r.questions[2]), 'Standard?');
  assert.equal(world.write.mock.callCount(), 0);
});
