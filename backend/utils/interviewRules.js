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

const { normalizeMustHaves } = require('./mustHaves');

const MAX_QUESTIONS = 20;

// A question everyone for the job is asked. `points` says what a good answer
// includes; `seconds` is its own answer time, 0 for the job's usual one.
// Jobs saved earlier hold plain text.
function normalizeQuestion(raw) {
  const q = raw && typeof raw === 'object' ? raw : { text: raw };
  return {
    text: String(q.text ?? '').trim().slice(0, 500),
    points: String(q.points ?? '').trim().slice(0, 600),
    seconds: parseInt(q.seconds, 10) > 0 ? clampInt(q.seconds, 30, 180, 0) : 0,
  };
}

// Coerce a job's interview settings into a complete, bounded shape.
function normalizeConfig(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const questions = (Array.isArray(c.questions) ? c.questions : [])
    .map(normalizeQuestion).filter((q) => q.text).slice(0, MAX_QUESTIONS);
  return {
    enabled: c.enabled === true, // invite automatically once the résumé passes
    minScore: clampInt(c.minScore, 0, 100, 60),
    questions,
    // Written for each applicant from their CV, on top of the shared ones.
    aiQuestions: Math.min(clampInt(c.aiQuestions, 0, MAX_QUESTIONS, 3), MAX_QUESTIONS - questions.length),
    brief: String(c.brief || '').trim().slice(0, 5000), // the recruiter's own words; never public
    prepSeconds: clampInt(c.prepSeconds, 0, 60, 15),
    answerSeconds: clampInt(c.answerSeconds, 30, 180, 90),
    expiryDays: clampInt(c.expiryDays, 1, 30, 5),
    scoring: normalizeScoring(c.scoring),
    mustHaves: normalizeMustHaves(c.mustHaves), // asked before the interview
    language: ['en', 'ml', 'choice'].includes(c.language) ? c.language : 'choice',
    // On unless a recruiter switches them off for the job.
    interviewer: c.interviewer !== false,       // a drawn AI interviewer reads the questions
    shuffle: c.shuffle !== false,               // shared questions in a different order for each person
    followUp: c.followUp !== false,             // one last question about something they said
    checkRecording: c.checkRecording !== false, // AI listens for other voices, phones and reading aloud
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
  'multiple_faces', 'camera_lost', 'mic_lost', 'tracking_unavailable', 'new_link', 'replaced',
  'left_fullscreen', 'other_voice', 'device_seen', 'reading',
]);
const SERVER_EVENTS = new Set(['new_link', 'replaced', 'other_voice', 'device_seen', 'reading']); // never accepted from a browser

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
  // `technical`: a device problem. Shown, but it says nothing about the person.
  const flag = (severity, text, technical = false) => reasons.push({ severity, text, ...(technical ? { technical } : {}) });
  if (n('multiple_faces')) flag('high', `More than one face seen (${n('multiple_faces')}×)`);
  if (n('new_link')) flag('review', `Continued with a new link (${n('new_link')}×)`);
  if (n('replaced')) flag('review', `A new question was given after an interruption (${n('replaced')}×)`);
  const left = n('tab_hidden') + n('window_blur');
  if (left) flag(left >= 3 ? 'high' : 'review', `Left the interview window (${left}×)`);
  if (awayPercent >= 40) flag(awayPercent >= 70 ? 'high' : 'review', `Looked away for about ${awayPercent}% of the recording`);
  if (n('left_fullscreen')) flag('review', `Left full screen (${n('left_fullscreen')}×)`);
  if (n('other_voice')) flag('review', `Another voice may be heard (${n('other_voice')}×)`);
  if (n('device_seen')) flag('review', `A phone or notes may be in view (${n('device_seen')}×)`);
  if (n('reading')) flag('review', `May be reading an answer aloud (${n('reading')}×). A hint only.`);
  if ((durations.no_face || 0) >= 5000) flag('review', `No face visible for ${Math.round(durations.no_face / 1000)}s`);
  if (n('camera_lost')) flag('review', 'The camera was interrupted', true);
  if (n('mic_lost')) flag('review', 'The microphone was interrupted', true);
  if (lateAnswers) flag('review', `${lateAnswers} answer(s) recorded past the time limit`);
  if (n('tracking_unavailable')) flag('review', 'Eye tracking could not run on this device', true);

  const level = reasons.some((r) => r.severity === 'high') ? 'high' : reasons.length ? 'review' : 'clear';
  // A quick guide to how closely to look. It never changes the interview score.
  const trust = Math.max(0, 100 - reasons.reduce((sum, r) => sum + (r.technical ? 0 : r.severity === 'high' ? 35 : 12), 0));
  return { level, reasons, awayPercent, counts, trust };
}

// --- Scoring -----------------------------------------------------------------
// The AI marks each area of an answer. The totals are computed here from the job's
// own weights, so the model cannot pick a total that disagrees with its marks. It
// must also list what a good answer needs and quote the words that show it: a
// point without words that were really said earns nothing, and the share of points
// covered limits the score, so a pleasant but empty answer stays low. The
// overall score is the plain average over ALL questions (an unanswered one scores 0). An answer lost to a camera or microphone fault is
// left out: a technical problem says nothing about the person.
const MIN_WORDS = 5;
const WEAK = 30;
const CREDIT = { yes: 1, partly: 0.5 };
const wordsOf = (text) => String(text || '').normalize('NFC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];

// Was this really said? Small differences in copying are allowed, invention is not.
function wasSaid(quote, transcript) {
  const quoted = wordsOf(quote);
  const said = new Set(wordsOf(transcript));
  return quoted.length >= 2 && quoted.filter((w) => said.has(w)).length / quoted.length >= 0.8;
}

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
    const points = (Array.isArray(found.points) ? found.points : []).slice(0, 8).map((p) => {
      const met = CREDIT[p?.met] && wasSaid(p.quote, transcripts[index]) ? p.met : 'no';
      return { point: String(p?.point || ''), met, quote: met === 'no' ? '' : String(p.quote) };
    }).filter((p) => p.point);
    const marked = Math.round(SCORING_AREAS.reduce((sum, area) => sum + marks[area] * scoring[area], 0) / total);
    // An answer about something else can come back with low marks and no points at
    // all. Anything better has to show its proof.
    if (!points.length && marked > WEAK) throw new Error(`The AI did not score question ${index + 1}.`);
    const covered = points.length ? points.reduce((sum, p) => sum + (CREDIT[p.met] || 0), 0) / points.length : 0;
    const limit = wordsOf(transcripts[index]).length < MIN_WORDS ? 20 : Math.round(20 + 80 * covered);
    return { index, score: Math.min(marked, limit), marks, points, feedback: String(found.feedback || '') };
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

// Every interview is marked twice. The average counts, and staff are told when the
// two disagree, because then the score is a guess.
const DISAGREE = 15;
function combineEvaluations(a, b) {
  const mean = (x, y) => Math.round((x + y) / 2);
  const unsure = [];
  const answers = a.evaluation.answers.map((first, i) => {
    const second = b.evaluation.answers[i];
    if (!first.marks) return first;
    if (Math.abs(first.score - second.score) > DISAGREE) unsure.push(first.index + 1);
    return {
      ...first, score: mean(first.score, second.score),
      marks: Object.fromEntries(SCORING_AREAS.map((area) => [area, mean(first.marks[area], second.marks[area])])),
    };
  });
  const concerns = unsure.length
    ? [`The two AI markings of question ${unsure.join(', ')} do not agree. Please watch the answer yourself.`, ...a.evaluation.concerns] : a.evaluation.concerns;
  return { score: a.score === null ? null : mean(a.score, b.score), evaluation: { ...a.evaluation, answers, concerns } };
}

// Questions with nothing to assess because the device failed, not the person.
function lostAnswers(events, transcripts) {
  return transcripts.flatMap((text, index) => {
    const own = events.filter((e) => e.question_index === index);
    // Trouble before the question was replaced belongs to the old question.
    const current = own.slice(own.findLastIndex((e) => e.type === 'replaced') + 1);
    return !text && current.some((e) => ['camera_lost', 'mic_lost'].includes(e.type)) ? [index] : [];
  });
}

module.exports = { MAX_QUESTIONS, SERVER_EVENTS, combineEvaluations, SCORING_AREAS, normalizeScoring, lostAnswers, normalizeConfig, createToken, tokenId, isCurrentToken, EVENT_TYPES, summarizeIntegrity, normalizeEvaluation };
