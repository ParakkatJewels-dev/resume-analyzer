const { test, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const AIService = require('../services/aiService');
const { evaluate } = require('../services/interviewAi');

afterEach(() => mock.restoreAll());
const full = { answers: [{ index: 0, points: [{ point: 'p', met: 'yes', quote: 'I called ten shops' }], marks: { relevance: 60, evidence: 60, knowledge: 60, clarity: 60 }, feedback: 'f' }] };
const score = () => evaluate({}, { title: 'Made-up job' }, ['Q?'], ['I called ten shops every day last month']);

test('a reply that leaves a question out is asked for again, once', async () => {
  let calls = 0;
  mock.method(AIService, 'completeJson', async () => { calls += 1; return calls === 1 ? { answers: [] } : full; });
  assert.equal((await score()).score, 60);
  assert.equal(calls, 3); // two markings, one of them repeated
});

test('a question that is never scored is an error, not a low score', async () => {
  const json = mock.method(AIService, 'completeJson', async () => ({ answers: [] }));
  await assert.rejects(score(), /did not score question 1/);
  assert.ok(json.mock.callCount() <= 4);
});

test('other failures, such as the daily AI limit, are not tried again', async () => {
  const json = mock.method(AIService, 'completeJson', async () => { throw Object.assign(new Error('limit'), { code: 'AI_BUDGET' }); });
  await assert.rejects(score(), /limit/);
  assert.equal(json.mock.callCount(), 2);
});

test('an off-topic answer with low marks and no points is scored low, not held up', async () => {
  const reply = (mark) => ({ answers: [{ index: 0, points: [], marks: { relevance: mark, evidence: mark, knowledge: mark, clarity: mark }, feedback: 'Talked about something else.' }] });
  const json = mock.method(AIService, 'completeJson', async () => reply(25));
  assert.equal((await score()).score, 20); // never above 20 without proof
  json.mock.mockImplementation(async () => reply(70));
  await assert.rejects(score(), /did not score question 1/); // high marks without proof are not trusted
});
