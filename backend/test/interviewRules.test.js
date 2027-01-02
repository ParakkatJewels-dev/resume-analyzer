const { test } = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = 'unit-only-7Qm2Vx9Lr4Tz8Kb1Nc6Wd3Hf5Jg0';
const { normalizeConfig, createToken, tokenId, isCurrentToken, summarizeIntegrity, normalizeEvaluation, combineEvaluations, normalizeScoring, lostAnswers } = require('../utils/interviewRules');

const SAID = 'I greet the customer and show a ring'; // every quote must come from the answer
const POINTS = [{ point: 'Greets', met: 'yes', quote: 'greet the customer' }];
const all = (n) => ({ relevance: n, evidence: n, knowledge: n, clarity: n });
const ID = '11111111-2222-4333-8444-555555555555';

test('normalizeConfig fills defaults and clamps out-of-range values', () => {
  assert.deepEqual(normalizeConfig(null), {
    enabled: false, minScore: 60, questions: [], aiQuestions: 3, prepSeconds: 15, answerSeconds: 90, expiryDays: 5, brief: '', mustHaves: [],
    scoring: { relevance: 5, evidence: 5, knowledge: 5, clarity: 5, notes: '' },
    language: 'choice', interviewer: true, shuffle: true, followUp: true, checkRecording: true,
  });
  const off = normalizeConfig({ language: 'xx', interviewer: false, shuffle: false, followUp: false, checkRecording: false });
  assert.deepEqual([off.language, off.interviewer, off.shuffle, off.followUp, off.checkRecording], ['choice', false, false, false, false]);
  const c = normalizeConfig({ enabled: 'true', minScore: 500, answerSeconds: 1, prepSeconds: 0, questions: [' a ', '', ...Array(30).fill('q')] });
  assert.equal(c.enabled, false); // only a real boolean switches messaging on
  assert.equal(c.minScore, 100);
  assert.equal(c.answerSeconds, 30);
  assert.equal(c.prepSeconds, 0);
  assert.equal(c.questions.length, 20);
  assert.deepEqual(c.questions[0], { text: 'a', points: '', seconds: 0 }); // older jobs hold plain text
  assert.equal(c.aiQuestions, 0); // 20 in all
  const own = normalizeConfig({ questions: [{ text: 'b', points: ' p ', seconds: '5' }, { text: ' ' }], aiQuestions: 20 });
  assert.deepEqual([own.questions, own.aiQuestions], [[{ text: 'b', points: 'p', seconds: 30 }], 19]);
});

test('only the current, unaltered link is accepted', () => {
  const token = createToken(ID, 1);
  assert.equal(tokenId(token), ID);
  assert.equal(tokenId('nope'), null);
  assert.equal(isCurrentToken(token, ID, 1), true);
  assert.equal(isCurrentToken(token, ID, 2), false); // replaced by a new link
  for (const bad of [`${token}x`, `${token}.x`, ID, '', null, `${ID}.`]) assert.equal(isCurrentToken(bad, ID, 1), false);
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
  const away = (ms) => summarizeIntegrity([{ type: 'looking_away', duration_ms: ms }], answers);
  assert.equal(away(20000).level, 'clear'); // a third of the time: people look around while they talk
  assert.deepEqual([away(30000).level, away(30000).awayPercent], ['review', 50]);
  assert.equal(away(45000).level, 'high');
  assert.equal(summarizeIntegrity([], [{ duration_ms: 1000, late: true }]).level, 'review');
});

test('scoring averages every question and gives unanswered ones zero', () => {
  const raw = { answers: [{ index: 0, marks: all(90), points: POINTS, feedback: 'Good' }, { index: 1, marks: all(95) }], summary: 'ok', strengths: ['x'] };
  const { score, evaluation } = normalizeEvaluation(raw, ['a', 'b', 'c'], [SAID, '', 'spoke'].slice(0, 2));
  assert.equal(score, 30); // 90 + 0 + 0: the model cannot award marks for silence
  assert.equal(evaluation.answers[1].score, 0);
  assert.throws(() => normalizeEvaluation({ answers: [] }, ['a'], ['spoke']), /did not score question 1/);
});

test('an answer lost to a microphone fault is not counted, and never becomes a zero', () => {
  const events = [{ type: 'mic_lost', question_index: 1 }, { type: 'mic_lost', question_index: 0 }, { type: 'looking_away', question_index: 2 }];
  assert.deepEqual(lostAnswers(events, ['spoke', '', '']), [1]); // heard anyway; lost; silent without a fault
  const raw = { answers: [{ index: 0, marks: all(80), points: POINTS }] };
  const { score, evaluation } = normalizeEvaluation(raw, ['a', 'b', 'c'], [SAID, '', ''], [1]);
  assert.equal(score, 40); // 80 and 0: silence without a fault still counts
  assert.deepEqual(evaluation.answers.map((a) => a.score), [80, null, 0]);
  assert.equal(normalizeEvaluation({}, ['a', 'b'], ['', ''], [0, 1]).score, null);
  assert.equal(normalizeEvaluation({}, ['a'], ['']).score, 0);
  assert.equal(summarizeIntegrity(events, []).level, 'review');
});

test('a job decides how much each part of an answer counts', () => {
  const raw = { answers: [{ index: 0, score: 100, points: POINTS, marks: { relevance: 100, evidence: 0, knowledge: 50, clarity: 50 } }] };
  const scoreWith = (scoring) => normalizeEvaluation(raw, ['a'], [SAID], [], normalizeScoring(scoring)).score;
  assert.equal(scoreWith(undefined), 50); // the model's own total of 100 is ignored
  assert.equal(scoreWith({ relevance: 10, evidence: 0, knowledge: 0, clarity: 0 }), 100);
  assert.equal(scoreWith({ relevance: 0, evidence: 10, knowledge: 0, clarity: 0 }), 0);
  assert.equal(scoreWith({ relevance: 3, evidence: 1, knowledge: 0, clarity: 0 }), 75);
  assert.equal(scoreWith({ relevance: 0, evidence: 0, knowledge: 0, clarity: 0 }), 50); // nothing chosen means equal
  for (const marks of [undefined, {}, { ...all(50), clarity: null }, { ...all(50), clarity: '50' }]) {
    assert.throws(() => normalizeEvaluation({ answers: [{ index: 0, score: 90, points: POINTS, marks }] }, ['a'], [SAID]), /did not score question 1/);
  }
});

test('scoring settings are bounded', () => {
  const s = normalizeScoring({ relevance: 99, evidence: -4, knowledge: 'x', clarity: '7', notes: ` ${'n'.repeat(2000)}`, extra: 1 });
  assert.deepEqual({ ...s, notes: s.notes.length }, { relevance: 10, evidence: 0, knowledge: 5, clarity: 7, notes: 1000 });
});

const score = (points, transcript = SAID, marks = all(90)) => normalizeEvaluation({ answers: [{ index: 0, marks, points }] }, ['a'], [transcript]);

test('no proof, no marks: a point counts only when its words were really said', () => {
  const point = (met, quote) => ({ point: 'p', met, quote });
  assert.equal(score([point('yes', 'greet the customer')]).score, 90);
  assert.equal(score([point('yes', 'offered a full refund')]).score, 20); // invented by the AI
  assert.equal(score([point('yes', '')]).score, 20);
  assert.equal(score([point('yes', 'greet the customer'), point('no', '')]).score, 60); // half covered
  assert.equal(score([point('partly', 'show a ring'), point('no', '')]).score, 40);
  assert.equal(score([point('yes', 'greet the customer')], SAID, all(35)).score, 35); // never raises a low mark
  assert.deepEqual(score([point('yes', 'offered a full refund')]).evaluation.answers[0].points, [{ point: 'p', met: 'no', quote: '' }]);
  assert.throws(() => score([]), /did not score question 1/);
});

test('a very short answer cannot score well, and Malayalam quotes are recognised', () => {
  assert.equal(score([{ point: 'p', met: 'yes', quote: 'yes sir' }], 'yes sir').score, 20);
  const answer = 'കസ്റ്റമറുടെ  അടുത്ത് സ്വർണ്ണത്തിന്റെ ഗുണം പറഞ്ഞു മനസ്സിലാക്കും, പിന്നെ വില പറയും';
  assert.equal(score([{ point: 'p', met: 'yes', quote: 'ഗുണം പറഞ്ഞു മനസ്സിലാക്കും' }], answer).score, 90);
});

test('two markings are averaged, and staff are told when they disagree', () => {
  const close = combineEvaluations(score(POINTS, SAID, all(60)), score(POINTS, SAID, all(50)));
  assert.deepEqual([close.score, close.evaluation.answers[0].marks.clarity, close.evaluation.concerns], [55, 55, []]);
  const apart = combineEvaluations(score(POINTS, SAID, all(80)), score(POINTS, SAID, all(40)));
  assert.equal(apart.score, 60);
  assert.match(apart.evaluation.concerns[0], /question 1 do not agree/);
  const lost = normalizeEvaluation({}, ['a'], [''], [0]);
  assert.equal(combineEvaluations(lost, lost).score, null);
});

test('trouble with a question that was replaced is not blamed on the new one', () => {
  const at = (type) => ({ type, question_index: 0 });
  assert.deepEqual(lostAnswers([at('mic_lost'), at('replaced')], ['']), []);
  assert.deepEqual(lostAnswers([at('mic_lost'), at('replaced'), at('mic_lost')], ['']), [0]);
  assert.equal(summarizeIntegrity([at('replaced')], []).level, 'review');
});

test('the trust rating falls with each warning, but not because of a device problem', () => {
  const trust = (...types) => summarizeIntegrity(types.map((type) => ({ type, duration_ms: 0 })), []).trust;
  assert.equal(trust(), 100);
  assert.equal(trust('mic_lost', 'camera_lost', 'tracking_unavailable'), 100);
  assert.equal(trust('reading'), 88);
  assert.equal(trust('multiple_faces', 'reading'), 53);
  assert.ok(trust('multiple_faces', 'tab_hidden', 'tab_hidden', 'tab_hidden', 'other_voice', 'device_seen', 'reading', 'left_fullscreen') >= 0);
});
