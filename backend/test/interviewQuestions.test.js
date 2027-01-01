const test = require('node:test');
const assert = require('node:assert/strict');
const AIService = require('../services/aiService');
const { buildQuestions, mediaType, FALLBACK_QUESTIONS } = require('../services/interviewAi');

const job = { title: 'Synthetic job', experience: '1 year', requiredSkills: ['sales'], description: 'Sell things.' };
const config = { questions: [], aiQuestions: 3, answerSeconds: 90 };
const LONG = 'How do you typically approach a potential client who is hesitant to buy, and what steps do you take to build their trust?';
const build = (t, reply, over = {}) => {
  const ai = t.mock.method(AIService, 'completeJson', async () => { if (reply instanceof Error) throw reply; return reply; });
  return buildQuestions({}, job, {}, { ...config, ...over }).then((questions) => ({ questions, ai }));
};

test('short AI questions are used as written', async (t) => {
  const mine = ['How do you greet a customer?', 'A customer says the price is too high. What do you say?', 'Why do you like sales?'];
  const { questions, ai } = await build(t, { questions: mine });
  assert.deepEqual(questions, mine);
  assert.match(ai.mock.calls[0].arguments[0], /never more than 16/);
});

test('a long AI question is replaced by a simple standard one', async (t) => {
  const { questions } = await build(t, { questions: [LONG, 'Why do you like sales?', LONG] });
  assert.deepEqual(questions, ['Why do you like sales?', FALLBACK_QUESTIONS[0], FALLBACK_QUESTIONS[1]]);
});

test("the recruiter's own questions are kept as written, without repeats", async (t) => {
  const { questions } = await build(t, { questions: [LONG] }, { questions: [LONG, FALLBACK_QUESTIONS[0]], aiQuestions: 1 });
  assert.deepEqual(questions, [LONG, FALLBACK_QUESTIONS[0], FALLBACK_QUESTIONS[1]]);
});

test('every standard question is short, and three are used when the AI is unavailable', async (t) => {
  assert.ok(FALLBACK_QUESTIONS.every((q) => q.split(/\s+/).length <= 12));
  t.mock.method(console, 'error', () => {});
  const { questions } = await build(t, new Error('down'));
  assert.deepEqual(questions, FALLBACK_QUESTIONS.slice(0, 3));
});

test('a recording with sound only is sent to the AI as sound', () => {
  const b = (text) => Buffer.from(text, 'latin1');
  assert.equal(mediaType(b('..A_OPUS..'), 'video/webm'), 'audio/webm');
  assert.equal(mediaType(b('..A_OPUS..V_VP8..'), 'video/webm'), 'video/webm');
  assert.equal(mediaType(b('unknown'), 'video/webm'), 'video/webm');
  assert.equal(mediaType(b('moov smhd'), 'video/mp4'), 'audio/mp4');
  assert.equal(mediaType(b('moov smhd vmhd'), 'video/mp4'), 'video/mp4');
  assert.equal(mediaType(b('fragment'), 'video/mp4'), 'video/mp4');
});
