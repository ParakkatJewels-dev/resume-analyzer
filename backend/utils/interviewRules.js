// Pure rules for AI video interviews: config limits, link tokens, integrity
// summary and scoring. No I/O, so all of it is unit-tested directly.
const crypto = require('crypto');
const { signingSecret } = require('./signingSecret');

const clampInt = (value, min, max, fallback) => {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

// What each spoken answer is marked on. A job sets how much each one counts.
const SCORING_AREAS = ['relevance', 'evidence', 'knowledge', 'clarity'];

// Importance 0-10 per area. All zero would leave nothing to score, so it means equal.
function normalizeScoring(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const weights = Object.fromEntries(SCORING_AREAS.map((area) => [area, clampInt(s[area], 0, 10, 5)]));
  if (!SCORING_AREAS.some((area) => weights[area])) SCORING_AREAS.forEach((area) => { weights[area] = 5; });
  return { ...weights, notes: String(s.notes || '').trim().slice(0, 1000) };
}

// Coerce a job's interview settings into a complete, bounded shape.
function normalizeConfig(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const questions = (Array.isArray(c.questions) ? c.questions : [])
    .map((q) => String(q).trim().slice(0, 500)).filter(Boolean).slice(0, 10);
  return {
    enabled: c.enabled === true, // invite automatically once the résumé passes
    minScore: clampInt(c.minScore, 0, 100, 60),
    questions,
    aiQuestions: clampInt(c.aiQuestions, 0, 5, 3),
    prepSeconds: clampInt(c.prepSeconds, 0, 60, 15),
    answerSeconds: clampInt(c.answerSeconds, 30, 180, 90),
    expiryDays: clampInt(c.expiryDays, 1, 30, 5),
    scoring: normalizeScoring(c.scoring),
  };
}

// --- Link tokens -------------------------------------------------------------
// `<id>.<hmac of id + link version>`: nothing secret is stored, so a database leak
// exposes no working links, and the current link can be rebuilt for a retry or for
// a recruiter to copy. Raising the version replaces the link.
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const sign = (id, version) => crypto.createHmac('sha256', signingSecret())
  .update(`video-interview:${id}:${version}`).digest('base64url').slice(0, 32);

const createToken = (id, version) => `${id}.${sign(id, version)}`;

// The id a token claims to be for. Not proof of anything until isCurrentToken().
function tokenId(token) {
  const id = String(token || '').split('.')[0];
  return UUID.test(id) ? id : null;
}

function isCurrentToken(token, id, version) {
  const a = Buffer.from(createToken(id, version));
  const b = Buffer.from(String(token || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// --- Integrity ---------------------------------------------------------------
// Signals come from the candidate's browser. They are hints for a human, never
// proof: they do not change the score and nobody is rejected because of them.
const EVENT_TYPES = new Set([
  'tab_hidden', 'window_blur', 'looking_away', 'no_face',
  'multiple_faces', 'camera_lost', 'mic_lost', 'tracking_unavailable', 'new_link',
]);

function summarizeIntegrity(events, answers = []) {
  const counts = {};
  const durations = {};
  for (const e of events) {
    counts[e.type] = (counts[e.type] || 0) + 1;
    durations[e.type] = (durations[e.type] || 0) + (e.duration_ms || 0);
  }
  const n = (type) => counts[type] || 0;
  const recordedMs = answers.reduce((sum, a) => sum + (a.duration_ms || 0), 0);
  const awayPercent = recordedMs
    ? Math.min(100, Math.round(((durations.looking_away || 0) / recordedMs) * 100)) : 0;
  const lateAnswers = answers.filter((a) => a.late).length;

  const reasons = [];
  const flag = (severity, text) => reasons.push({ severity, text });
  if (n('multiple_faces')) flag('high', `More than one face seen (${n('multiple_faces')}×)`);
  if (n('new_link')) flag('review', `Continued with a new link (${n('new_link')}×)`);
  const left = n('tab_hidden') + n('window_blur');
  if (left) flag(left >= 3 ? 'high' : 'review', `Left the interview window (${left}×)`);
  if (awayPercent >= 40) flag(awayPercent >= 70 ? 'high' : 'review', `Looked away for about ${awayPercent}% of the recording`);
  if ((durations.no_face || 0) >= 5000) flag('review', `No face visible for ${Math.round(durations.no_face / 1000)}s`);
  if (n('camera_lost')) flag('review', 'The camera was interrupted');
  if (n('mic_lost')) flag('review', 'The microphone was interrupted');
  if (lateAnswers) flag('review', `${lateAnswers} answer(s) recorded past the time limit`);
  if (n('tracking_unavailable')) flag('review', 'Eye tracking could not run on this device');

  const level = reasons.some((r) => r.severity === 'high') ? 'high' : reasons.length ? 'review' : 'clear';
  return { level, reasons, awayPercent, counts };
}

// --- Scoring -----------------------------------------------------------------
// The AI marks each area of an answer. The totals are computed here from the job's
// own weights, so the model cannot pick a total that disagrees with its marks. The
// overall score is the plain average over ALL questions (an unanswered one scores 0). An answer lost to a camera or microphone fault is
// left out: a technical problem says nothing about the person.
function normalizeEvaluation(raw, questions, transcripts, lost = [], scoring = normalizeScoring()) {
  const total = SCORING_AREAS.reduce((sum, area) => sum + scoring[area], 0);
  const given = Array.isArray(raw?.answers) ? raw.answers : [];
  const list = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean).slice(0, 6) : []);
  const answers = questions.map((_, index) => {
    if (lost.includes(index)) return { index, score: null, feedback: 'Not recorded because of a camera or microphone problem. Not counted in the score.' };
    if (!transcripts[index]) return { index, score: 0, feedback: 'No spoken answer was recorded.' };
    const found = given.find((a) => Number(a?.index) === index);
    const marks = {};
    for (const area of SCORING_AREAS) {
      const mark = found?.marks?.[area];
      if (typeof mark !== 'number' || !Number.isFinite(mark)) throw new Error(`The AI did not score question ${index + 1}.`);
      marks[area] = clampInt(mark, 0, 100, 0);
    }
    const score = Math.round(SCORING_AREAS.reduce((sum, area) => sum + marks[area] * scoring[area], 0) / total);
    return { index, score, marks, feedback: String(found.feedback || '') };
  });
  const scored = answers.filter((a) => a.score !== null);
  return {
    score: scored.length ? Math.round(scored.reduce((sum, a) => sum + a.score, 0) / scored.length) : lost.length ? null : 0,
    evaluation: {
      answers,
      summary: String(raw?.summary || ''),
      strengths: list(raw?.strengths),
      concerns: list(raw?.concerns),
      // Kept with the result: the job's settings may change later.
      weights: Object.fromEntries(SCORING_AREAS.map((area) => [area, scoring[area]])),
    },
  };
}

// Questions with nothing to assess because the device failed, not the person.
function lostAnswers(events, transcripts) {
  return transcripts.flatMap((text, index) => (
    !text && events.some((e) => e.question_index === index && ['camera_lost', 'mic_lost'].includes(e.type)) ? [index] : []));
}

module.exports = { SCORING_AREAS, normalizeScoring, lostAnswers, normalizeConfig, createToken, tokenId, isCurrentToken, EVENT_TYPES, summarizeIntegrity, normalizeEvaluation };
