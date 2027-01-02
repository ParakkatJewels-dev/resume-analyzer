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
