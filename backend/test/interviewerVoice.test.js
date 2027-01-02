const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');

const AiBudget = require('../services/aiBudget');
const Repo = require('../models/videoInterviewRepo');
const SettingsRepo = require('../models/settingsRepo');
const Interviews = require('../services/videoInterviewService');
const Voice = require('../services/interviewerVoice');
const controller = require('../controllers/videoInterviewController');

const settings = { aiApiKey: 'AIza-made-up', transcriptionApiKey: '' };
const reply = (inlineData) => ({ data: { candidates: [{ content: { parts: [{ inlineData }] } }] } });
const WAV = { mimeType: 'audio/wav', data: 'UklGRg==' };
const SESSION = 'made-up-session-0001';
const crypto = require('crypto');
const row = (config = {}) => ({
  id: 'i1', job_id: 'j1', status: 'in_progress', current_question: 0, expires_at: new Date(Date.now() + 1e7).toISOString(), consent_at: 'x',
  session_id: crypto.createHash('sha256').update(SESSION).digest('hex').slice(0, 32),
  questions: ['First?', 'Second?', 'Third?'],
  config: { interviewer: true, prepSeconds: 15, answerSeconds: 90, translations: ['ഒന്ന്?', '', ''], ...config },
});
const start = async (interview, body = {}) => {
  let sent; let code = 200;
  const res = { status(c) { code = c; return this; }, json(b) { sent = b; } };
  await controller.startQuestion({ interview, params: { index: '0' }, body: { sessionId: SESSION, ...body } }, res);
  return { code, data: sent.data };
};

let post;
beforeEach(() => {
  post = mock.method(AiBudget, 'post', async () => reply(WAV));
  mock.method(SettingsRepo, 'get', async () => settings);
  mock.method(Interviews, 'prepareFollowUp', async (r) => r);
  mock.method(Repo, 'findAnswer', async () => null);
  mock.method(Repo, 'startAnswer', async () => ({ started_at: new Date().toISOString() }));
  mock.method(console, 'error', () => {});
});
afterEach(() => mock.restoreAll());

test('a question comes with its voice, in the language the applicant chose', async () => {
  const en = await start(row());
  assert.deepEqual(en.data.voice, { mime: 'audio/wav', data: WAV.data });
  assert.match(post.mock.calls[0].arguments[1].contents[0].parts[0].text, /^Hello, and welcome\. .*First\?$/);
  await start(row(), { language: 'ml' });
  assert.match(post.mock.calls[1].arguments[1].contents[0].parts[0].text, /^നമസ്കാരം.*ഒന്ന്\?$/);
  await start(row({ translations: [] }), { language: 'ml' }); // never an English question in a Malayalam lead-in
  assert.match(post.mock.calls[2].arguments[1].contents[0].parts[0].text, /^Hello/);
});

test('the voice is made before the clock starts', async () => {
  const order = [];
  post.mock.mockImplementation(async () => { order.push('voice'); return reply(WAV); });
  Repo.startAnswer.mock.mockImplementation(async () => { order.push('clock'); return { started_at: new Date().toISOString() }; });
  await start(row());
  assert.deepEqual(order, ['voice', 'clock']);
});

test('asking for the same question again, or having no interviewer, makes no paid request', async () => {
  Repo.findAnswer.mock.mockImplementation(async () => ({ started_at: 'x' }));
  assert.equal((await start(row())).data.voice, null);
  Repo.findAnswer.mock.mockImplementation(async () => null);
  assert.equal((await start(row({ interviewer: false }))).data.voice, null);
  assert.equal((await start(row({ prepSeconds: 0 }))).data.voice, null);
  assert.equal(post.mock.callCount(), 0);
});

test('without a usable voice the question is still asked', async () => {
  const failures = [
    async () => { throw new Error('down'); },
    async () => { throw Object.assign(new Error('full'), { code: 'AI_BUDGET' }); },
    async () => ({ data: {} }),
    async () => reply({ mimeType: 'text/html', data: 'x' }),
    async () => reply({ mimeType: 'audio/wav', data: 'x'.repeat(3000001) }),
  ];
  for (const fail of failures) {
    post.mock.mockImplementation(fail);
    const { code, data } = await start(row());
    assert.deepEqual([code, data.voice, data.question], [200, null, 'First?']);
  }
  settings.aiApiKey = 'sk-made-up';
  assert.equal((await start(row())).data.voice, null);
  settings.aiApiKey = 'AIza-made-up';
});

test('each question gets a fitting lead-in, and text cannot carry commands to the voice', async () => {
  const r = row({ replaced: [{ index: 2 }] });
  assert.match(Voice.questionLine(r, 1, 'en'), /next question\. Second\?$/);
  assert.match(Voice.questionLine(row(), 2, 'en'), /last question\. Third\?$/);
  assert.match(Voice.questionLine(r, 2, 'en'), /different question\. Third\?$/);
  await Voice.speak(settings, 'Hi <scream> |there|');
  assert.doesNotMatch(post.mock.calls[0].arguments[1].contents[0].parts[0].text, /[<>|]/);
});

test('staff hear a sample, and are told plainly when there is none', async () => {
  const call = async () => { let out; let code = 200; await controller.voiceSample({ body: { language: 'ml' } }, { status(c) { code = c; return this; }, json(b) { out = b; } }); return [code, out]; };
  assert.equal((await call())[1].data.mime, 'audio/wav');
  post.mock.mockImplementation(async () => { throw new Error('secret detail'); });
  const [code, out] = await call();
  assert.equal(code, 502);
  assert.doesNotMatch(out.message, /secret detail/);
});

const CandidateRepo = require('../models/candidateRepo');
const prepare = async (interview, index, body = {}) => {
  let sent; let code = 200;
  await controller.prepareQuestion({ interview, params: { index: String(index) }, body: { sessionId: SESSION, ...body } }, { status(c) { code = c; return this; }, json(b) { sent = b; } });
  return { code, sent };
};
const open = (voice, key) => {
  const body = Buffer.from(voice.locked, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64'), body.subarray(0, 12));
  d.setAuthTag(body.subarray(-16));
  return Buffer.concat([d.update(body.subarray(12, -16)), d.final()]).toString('base64');
};
const withSecret = (fn) => async () => {
  const before = process.env.JWT_SECRET;
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
  try { await fn(); } finally { if (before === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = before; }
};

test('a voice made ahead is locked, and opens only when its question starts', withSecret(async () => {
  mock.method(CandidateRepo, 'takeDailySlot', async () => 1);
  const { sent } = await prepare(row(), 0);
  const { voice } = sent.data;
  assert.doesNotMatch(JSON.stringify(sent), /First|key/i);
  assert.ok(!voice.locked.includes(WAV.data));
  const { data } = await start(row(), { voiceTag: voice.tag });
  assert.equal(data.voice, null);
  assert.equal(open(voice, data.voiceKey), WAV.data);
  assert.equal(post.mock.callCount(), 1); // not made twice
}));

test('a swapped question does not open the old recording, and a forged tag gets no key', withSecret(async () => {
  mock.method(CandidateRepo, 'takeDailySlot', async () => 1);
  const { voice } = (await prepare(row(), 0)).sent.data;
  const swapped = await start({ ...row(), questions: ['Other?', 'Second?', 'Third?'] }, { voiceTag: voice.tag });
  assert.equal(swapped.data.voiceKey, null);
  assert.ok(swapped.data.voice);
  assert.throws(() => open(voice, Voice.keyOf({ id: 'i2' }, Voice.questionLine(row(), 0, 'en'))));
  for (const voiceTag of ['x', 7, null, { a: 1 }]) assert.equal((await start(row(), { voiceTag })).data.voiceKey, null);
}));

test('making voices ahead is limited, and never goes past the next question', withSecret(async () => {
  let taken = 0;
  mock.method(CandidateRepo, 'takeDailySlot', async () => { taken += 1; return taken; });
  for (const index of [-1, 2, 3, 'x']) assert.equal((await prepare(row(), index)).code, 409);
  assert.equal((await prepare(row(), 0, { sessionId: 'someone-else-000000' })).code >= 400, true);
  for (let i = 0; i < 7; i++) await prepare(row(), 1);
  assert.equal(post.mock.callCount(), 4);
  CandidateRepo.takeDailySlot.mock.mockImplementation(async () => { throw new Error('count unavailable'); });
  assert.equal((await prepare(row(), 1)).sent.data.voice, null);
  assert.equal(post.mock.callCount(), 4);
}));

test('the follow-up is not prepared early, and after a failure nothing is tried again', withSecret(async () => {
  mock.method(CandidateRepo, 'takeDailySlot', async () => 1);
  assert.equal((await prepare(row({ followUpIndex: 1 }), 1)).sent.data.voice, null);
  assert.equal(post.mock.callCount(), 0);
  const { data } = await start(row(), { voiceTag: 'none' });
  assert.deepEqual([data.voice, data.voiceKey, data.question], [null, null, 'First?']);
  assert.equal(post.mock.callCount(), 0);
}));
