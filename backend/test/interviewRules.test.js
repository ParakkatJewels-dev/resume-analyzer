const { test } = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = 'interview-test-secret';
const { normalizeConfig, createToken, readToken, summarizeIntegrity, normalizeEvaluation } = require('../utils/interviewRules');

const ID = '11111111-2222-4333-8444-555555555555';

test('normalizeConfig fills defaults and clamps out-of-range values', () => {
  assert.deepEqual(normalizeConfig(null), {
    enabled: false, minScore: 60, questions: [], aiQuestions: 3, prepSeconds: 15, answerSeconds: 90, expiryDays: 5,
  });
  const c = normalizeConfig({ enabled: 'true', minScore: 500, answerSeconds: 1, prepSeconds: 0, questions: [' a ', '', ...Array(20).fill('q')] });
  assert.equal(c.enabled, false); // only a real boolean switches messaging on
  assert.equal(c.minScore, 100);
  assert.equal(c.answerSeconds, 30);
  assert.equal(c.prepSeconds, 0);
  assert.equal(c.questions.length, 10);
  assert.equal(c.questions[0], 'a');
});

test('link tokens round-trip and reject anything altered', () => {
  const token = createToken(ID);
  assert.equal(readToken(token), ID);
  assert.equal(readToken(token.replace('11111111', '21111111')), null);
  assert.equal(readToken(`${token}x`), null);
  assert.equal(readToken(`${token}.x`), null);
  for (const bad of [ID, '', null, `${ID}.`]) assert.equal(readToken(bad), null);
});

test('integrity: clean recordings stay clear, brief glances are ignored', () => {
  const answers = [{ duration_ms: 60000 }];
  assert.equal(summarizeIntegrity([], answers).level, 'clear');
  assert.equal(summarizeIntegrity([{ type: 'looking_away', duration_ms: 6000 }], answers).level, 'clear');
});

test('integrity: severity follows the strongest signal', () => {
  const answers = [{ duration_ms: 60000 }];
  assert.equal(summarizeIntegrity([{ type: 'tab_hidden', duration_ms: 4000 }], answers).level, 'review');
  assert.equal(summarizeIntegrity([{ type: 'multiple_faces', duration_ms: 2000 }], answers).level, 'high');
  const away = summarizeIntegrity([{ type: 'looking_away', duration_ms: 30000 }], answers);
  assert.equal(away.level, 'high');
  assert.equal(away.awayPercent, 50);
  assert.equal(summarizeIntegrity([], [{ duration_ms: 1000, late: true }]).level, 'review');
});

test('scoring averages every question and gives unanswered ones zero', () => {
  const raw = { answers: [{ index: 0, score: 90, feedback: 'Good' }, { index: 1, score: 95 }], summary: 'ok', strengths: ['x'] };
  const { score, evaluation } = normalizeEvaluation(raw, ['a', 'b', 'c'], ['spoke', '', 'spoke'].slice(0, 2));
  assert.equal(score, 30); // 90 + 0 + 0: the model cannot award marks for silence
  assert.equal(evaluation.answers[1].score, 0);
  assert.throws(() => normalizeEvaluation({ answers: [] }, ['a'], ['spoke']), /did not score question 1/);
});
