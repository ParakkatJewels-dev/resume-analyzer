// Pure rules for AI video interviews: config limits, link tokens, integrity
// summary and scoring. No I/O, so all of it is unit-tested directly.
const crypto = require('crypto');

const clampInt = (value, min, max, fallback) => {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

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
  };
}

// --- Link tokens -------------------------------------------------------------
// `<id>.<hmac of id + link version>`: nothing secret is stored, so a database leak
// exposes no working links, and the current link can be rebuilt for a retry or for
// a recruiter to copy. Raising the version replaces the link.
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const sign = (id, version) => crypto.createHmac('sha256', String(process.env.JWT_SECRET || ''))
  .update(`video-interview:${id}:${version}`).digest('base64url').slice(0, 32);

const createToken = (id, version) => `${id}.${sign(id, version)}`;

// The id a token claims to be for. Not proof of anything until isCurrentToken().
function tokenId(token) {
  const id = String(token || '').split('.')[0];
  return UUID.test(id) ? id : null;
}

function isCurrentToken(token, id, version) {
  if (!process.env.JWT_SECRET) return false;
  const a = Buffer.from(createToken(id, version));
  const b = Buffer.from(String(token || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// --- Integrity ---------------------------------------------------------------
// Signals come from the candidate's browser. They are hints for a human, never
// proof: they do not change the score and nobody is rejected because of them.
const EVENT_TYPES = new Set([
  'tab_hidden', 'window_blur', 'looking_away', 'no_face',
  'multiple_faces', 'camera_lost', 'tracking_unavailable', 'new_link',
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
  if (awayPercent >= 20) flag(awayPercent >= 40 ? 'high' : 'review', `Looked away for about ${awayPercent}% of the recording`);
  if ((durations.no_face || 0) >= 5000) flag('review', `No face visible for ${Math.round(durations.no_face / 1000)}s`);
  if (n('camera_lost')) flag('review', 'The camera was interrupted');
  if (lateAnswers) flag('review', `${lateAnswers} answer(s) recorded past the time limit`);
  if (n('tracking_unavailable')) flag('review', 'Eye tracking could not run on this device');

  const level = reasons.some((r) => r.severity === 'high') ? 'high' : reasons.length ? 'review' : 'clear';
  return { level, reasons, awayPercent, counts };
}

// --- Scoring -----------------------------------------------------------------
// The overall score is the plain average over ALL questions (an unanswered one
// scores 0), computed here so the model cannot pick a total that disagrees with
// its own per-question marks.
function normalizeEvaluation(raw, questions, transcripts) {
  const given = Array.isArray(raw?.answers) ? raw.answers : [];
  const list = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean).slice(0, 6) : []);
  const answers = questions.map((_, index) => {
    if (!transcripts[index]) return { index, score: 0, feedback: 'No spoken answer was recorded.' };
    const found = given.find((a) => Number(a?.index) === index);
    if (!found || !Number.isFinite(Number(found.score))) throw new Error(`The AI did not score question ${index + 1}.`);
    return { index, score: clampInt(found.score, 0, 100, 0), feedback: String(found.feedback || '') };
  });
  return {
    score: answers.length ? Math.round(answers.reduce((sum, a) => sum + a.score, 0) / answers.length) : 0,
    evaluation: {
      answers,
      summary: String(raw?.summary || ''),
      strengths: list(raw?.strengths),
      concerns: list(raw?.concerns),
    },
  };
}

module.exports = { normalizeConfig, createToken, tokenId, isCurrentToken, EVENT_TYPES, summarizeIntegrity, normalizeEvaluation };
