// AI video interview workflow.
//
//   queued -> invited -> in_progress -> submitted -> completed
//                 \___________\______-> expired       (failed: scoring gave up)
//
// Web requests only change rows. The slow steps (sending invites, transcribing,
// scoring) run in the worker, which leases rows from the same table.
const CandidateRepo = require('../models/candidateRepo');
const JobRepo = require('../models/jobRepo');
const SettingsRepo = require('../models/settingsRepo');
const AuditRepo = require('../models/auditRepo');
const Repo = require('../models/videoInterviewRepo');
const Storage = require('./interviewStorage');
const InterviewAi = require('./interviewAi');
const WhatsApp = require('./whatsappService');
const ContactGuard = require('./contactGuard');
const EmailService = require('./emailService');
const { _appBaseUrl: appBaseUrl } = require('./leadIngestion');
const { missesMustHave, meetsAll } = require('../utils/mustHaves');
const { MAX_QUESTIONS, normalizeConfig, createToken, summarizeIntegrity, lostAnswers } = require('../utils/interviewRules');

const withTimeout = require('../utils/withTimeout');

// Asked as it is when no follow-up can be written in time.
const FOLLOW_UP = { text: 'Please tell us more about one thing you said today.', translation: 'ഇന്ന് നിങ്ങൾ പറഞ്ഞ ഒരു കാര്യത്തെക്കുറിച്ച് കുറച്ചുകൂടി പറയാമോ?' };
const FOLLOW_UP_WAIT_MS = 40000;

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 4;
const CLOSED_STATUSES = ['Rejected', 'Hired'];

const linkFor = (row) => `${appBaseUrl()}/interview/${createToken(row.id, row.link_version)}`;
const jobIdOf = (candidate) => candidate.jobId?._id || candidate.jobId;

// Hand a leased row back to the queue after a failure, with growing delays.
const retryLater = (row, message) => Repo.update(row.id, {
  locked_at: null,
  last_error: String(message).slice(0, 500),
  next_attempt_at: new Date(Date.now() + 2 ** row.attempts * 60000).toISOString(),
}, { status: row.status });

const requeue = (id, status, extra = {}, where = {}) => Repo.update(id, {
  status, attempts: 0, locked_at: null, last_error: null, next_attempt_at: new Date().toISOString(), ...extra,
}, where);

// --- Inviting ----------------------------------------------------------------

async function invite(candidate, actor) {
  const row = await Repo.create({ candidateId: candidate._id, jobId: jobIdOf(candidate), createdBy: actor?.id });
  if (row) {
    AuditRepo.log(actor || null, 'interview.invite', {
      entityType: 'candidate', entityId: candidate._id,
      summary: `${actor ? 'Invited' : 'Automatically invited'} ${candidate.name} to a video interview`,
    });
  }
  return row;
}

// Called once a résumé has been scored. Invites only when the job has this
// switched on and the score reaches the job's threshold.
async function autoInvite(candidateId, job) {
  const config = normalizeConfig(job.interviewConfig);
  if (!config.enabled || job.status !== 'Active') return null;
  const candidate = await CandidateRepo.findByIdApi(candidateId);
  if (!candidate || candidate.analysisStatus !== 'completed' || candidate.withdrawnAt) return null;
  if (missesMustHave(candidate.screeningAnswers) || !meetsAll(config.mustHaves, candidate.screeningAnswers)) return null; // a recruiter decides, and can still invite
  if (CLOSED_STATUSES.includes(candidate.status)) return null;
  if ((candidate.aiAnalysis?.overallScore || 0) < config.minScore) return null;
  return invite(candidate, null);
}

// Invite the best-ranked applicants of a job who have not been invited yet.
async function inviteTop(job, count, actor) {
  let invited = 0;
  const pageSize = 100;
  for (let page = 1; invited < count; page++) {
    const { rows: data } = await CandidateRepo.listApiPaged({ jobId: job._id, minScore: 1, page, pageSize });
    const already = await Repo.candidateIdsWithInterview(job._id, data.map((c) => c._id));
    for (const c of data) {
      if (invited >= count) break;
      if (already.has(c._id) || c.analysisStatus === 'needs_review' || c.withdrawnAt || missesMustHave(c.screeningAnswers) || CLOSED_STATUSES.includes(c.status)) continue;
      if (await invite(c, actor)) invited += 1;
    }
    if (data.length < pageSize) break;
  }
  return invited;
}

// Replace the link and send the new one; the old link stops working. Finished
// answers are kept, and the interview continues at the question that was cut off.
// Returns null when the interview changed in the meantime.
async function sendNewLink(row) {
  const updated = await requeue(row.id, 'queued', {
    link_version: row.link_version + 1, session_id: null,
    link_request: '', link_request_reason: null, link_requested_at: null,
  }, { status: row.status, link_version: row.link_version, current_question: row.current_question });
  if (updated && row.started_at) {
    await Repo.removeUnfinishedAnswer(row.id, row.current_question);
    await Repo.addEvents([{ interview_id: row.id, question_index: row.current_question, type: 'new_link', duration_ms: 0 }]);
  }
  return updated;
}

// A call or another app cut off the answer. The question has been seen, so it is
// dropped and the next spare takes its place, with its own full time. The old
// question is kept for staff. Returns null when no spare is left, or when the
// interview changed in the meantime. `seen` is how many replacements the page
// knows of, so a repeated request after a lost reply does not use up a spare.
async function replaceQuestion(row, index, seen) {
  const config = { ...row.config };
  const replaced = config.replaced || [];
  if (seen === replaced.length - 1 && replaced.at(-1).index === index) {
    await Repo.removeUnfinishedAnswer(row.id, index); // in case only this step failed
    return row;
  }
  const [next, ...spares] = config.spares || [];
  if (!next || seen !== replaced.length) return null;
  const put = (list, value) => row.questions.map((_, i) => (i === index ? value : list?.[i] ?? ''));
  const updated = await Repo.update(row.id, {
    questions: put(row.questions, next.text),
    config: {
      ...config, spares, guides: put(config.guides, next.points), translations: put(config.translations, next.translation || ''), seconds: put(config.seconds, next.seconds || 0),
      replaced: [...replaced, { index, question: row.questions[index] }],
    },
  }, { status: 'in_progress', current_question: index, updated_at: row.updated_at });
  if (!updated) return null;
  await Repo.removeUnfinishedAnswer(row.id, index);
  await Repo.addEvents([{ interview_id: row.id, question_index: index, type: 'replaced', duration_ms: 0 }]);
  return updated;
}

async function sendInvite(row) {
  const [settings, job, candidate] = await Promise.all([
    SettingsRepo.get(), JobRepo.findById(row.job_id), CandidateRepo.findByIdApi(row.candidate_id),
  ]);
  if (!job || !candidate) return retryLater(row, 'The job or candidate is unavailable.');

  // Freeze questions and timing on the first attempt, so a retry or a later
  // edit to the job never changes an interview that has already been offered.
  let { questions, config } = row;
  if (!questions.length) {
    config = normalizeConfig(job.interviewConfig);
    const built = await InterviewAi.buildQuestions(settings, job, candidate, config);
    const asked = [...built.questions];
    const followUpIndex = config.followUp && asked.length > 1 && asked.length < MAX_QUESTIONS ? asked.length : null;
    if (followUpIndex !== null) asked.push({ text: FOLLOW_UP.text, points: '', seconds: 0 });
    let translations = [];
    if (config.language !== 'en') {
      const all = [...asked, ...built.spares].map((q) => q.text);
      // Once more before giving up: without it the applicant cannot choose Malayalam.
      const translate = () => InterviewAi.translateQuestions(settings, all);
      const done = await translate().catch(() => null).then((list) => list || translate()).catch((err) => {
        console.error('[interview] translation unavailable, asking in English:', err.message);
        return null;
      });
      if (done) {
        translations = done.slice(0, asked.length);
        if (followUpIndex !== null) translations[followUpIndex] = FOLLOW_UP.translation;
        built.spares.forEach((q, i) => { q.translation = done[asked.length + i]; });
      } else config.language = 'en';
    }
    questions = asked.map((q) => q.text);
    // Per question, in the same order as `questions`.
    config = { ...config, translations, followUpIndex, guides: asked.map((q) => q.points), seconds: asked.map((q) => q.seconds), spares: built.spares, replaced: [] };
    await Repo.update(row.id, { questions, config });
  }

  const link = linkFor(row);
  // The link lets its holder take the interview, so it never goes to a contact
  // that is also on someone else's record. The recruiter can share it by hand.
  const [reason] = await ContactGuard.review([candidate]);
  const held = { sent: false, error: `${ContactGuard.REASONS[reason]} Check who it belongs to, then copy the link.` };
  const [whatsapp, email] = await Promise.all([
    reason ? held
      : WhatsApp.sendInterviewInvite(settings, { toPhone: candidate.phone, name: candidate.name, jobTitle: job.title, link }),
    ['shared_email', 'repeated_id', 'repeat_account', 'unchecked'].includes(reason) ? held
      : EmailService.sendVideoInterviewInvite(candidate, { jobTitle: job.title, link, questionCount: questions.length, expiryDays: config.expiryDays }),
  ]);
  const channels = [whatsapp.sent && 'whatsapp', email.sent && 'email'].filter(Boolean);
  const errors = [whatsapp.error && `WhatsApp: ${whatsapp.error}`, email.error && `Email: ${email.error}`].filter(Boolean);
  if (!channels.length && errors.length && !reason && row.attempts < MAX_ATTEMPTS) return retryLater(row, errors.join(' · '));

  // With no working channel the link is still valid; the recruiter is told to
  // copy and share it by hand.
  return requeue(row.id, 'invited', {
    invite_channels: channels,
    invited_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + config.expiryDays * DAY_MS).toISOString(),
    last_error: channels.length ? null : `Not delivered. ${errors.join(' · ') || 'No WhatsApp interview template or email service is set up for this person.'}`,
  }, { status: 'queued' });
}

// --- Scoring -----------------------------------------------------------------

// Returns 'paused' when told to stop; finished transcripts are already saved, so
// the next run carries on from there.
const MIN_RECORDING_BYTES = 1000;

// People say well over one word a second. Far fewer in a long answer means that
// the AI probably missed part of it (or that the person was mostly silent).
const spokenWords = (text) => text.replace(/\[[^\]]*\]/g, ' ').split(/\s+/).filter(Boolean).length;
const looksIncomplete = (text, ms) => ms >= 20000 && spokenWords(text) < (ms / 1000) * 0.6;

// Write down one recorded answer, and note anything a reviewer should look at.
// Saved straight away, so a retry never pays for the same answer twice.
// `quick`: someone is waiting for the next question, so there is no second try.
async function readAnswer(settings, row, answer, { quick = false } = {}) {
  const recording = await Storage.download(answer.video_path);
  // A broken recorder can leave a few bytes: nothing to send to the AI.
  if (recording.buffer.length < MIN_RECORDING_BYTES) {
    await Repo.updateAnswer(row.id, answer.question_index, { transcript: '' });
    return { transcript: '', noticed: [] };
  }
  const signs = row.config?.checkRecording ? [] : undefined;
  let transcript = await InterviewAi.transcribe(settings, { ...recording, signs });
  if (looksIncomplete(transcript, answer.duration_ms)) {
    if (quick) return { transcript: '', noticed: [] }; // too little to ask about; scoring listens again
    const second = await InterviewAi.transcribe(settings, { ...recording, again: true }).catch((err) => {
      console.error('[interview] second transcription failed:', err.message);
      return '';
    });
    if (spokenWords(second) > spokenWords(transcript)) transcript = second;
  }
  await Repo.updateAnswer(row.id, answer.question_index, { transcript });
  const noticed = (signs || []).map(({ type, atMs }) => ({ interview_id: row.id, question_index: answer.question_index, type, duration_ms: 0, at_ms: atMs }));
  if (noticed.length) await Repo.addEvents(noticed);
  return { transcript, noticed };
}

// Just before the last question is shown, write it from what the person said in
// their longest answer. Whatever goes wrong, the standard question is asked.
async function prepareFollowUp(row) {
  const index = row.config?.followUpIndex;
  if (!Number.isInteger(index) || row.current_question !== index || row.config.followUpDone) return row;
  if ((row.config.replaced || []).some((r) => r.index === index) || await Repo.findAnswer(row.id, index)) return row;
  try {
    return await withTimeout((async () => {
      const [settings, job, answers] = await Promise.all([SettingsRepo.get(), JobRepo.findById(row.job_id), Repo.listAnswers(row.id)]);
      const [answer] = answers.filter((a) => a.video_path && a.completed_at).sort((a, b) => (b.duration_ms || 0) - (a.duration_ms || 0));
      if (!answer || !job || !InterviewAi.transcriptionTarget(settings)) return row;
      const transcript = answer.transcript ?? (await readAnswer(settings, row, answer, { quick: true })).transcript;
      if (!transcript) return row;
      const next = await InterviewAi.writeFollowUp(settings, job, { question: row.questions[answer.question_index], transcript, language: row.config.language });
      if (!next) return row;
      const put = (list, value) => row.questions.map((_, i) => (i === index ? value : list?.[i] ?? ''));
      const updated = await Repo.update(row.id, {
        questions: put(row.questions, next.text),
        config: { ...row.config, followUpDone: true, guides: put(row.config.guides, next.points), translations: put(row.config.translations, next.translation) },
      }, { status: 'in_progress', current_question: index, updated_at: row.updated_at });
      return updated || row;
    })(), FOLLOW_UP_WAIT_MS, 'The follow-up took too long.');
  } catch (err) {
    console.error('[interview] follow-up unavailable, asking the standard one:', err.message);
    return row;
  }
}

async function evaluateInterview(row, { shouldStop = () => false } = {}) {
  const [settings, job, answers, events] = await Promise.all([
    SettingsRepo.get(), JobRepo.findById(row.job_id), Repo.listAnswers(row.id), Repo.listEvents(row.id),
  ]);
  const finish = (patch) => requeue(row.id, 'completed', { integrity: summarizeIntegrity(events, answers), evaluated_at: new Date().toISOString(), ...patch }, { status: 'submitted' });

  if (!InterviewAi.transcriptionTarget(settings)) {
    return finish({ score: null, evaluation: {}, last_error: 'Not scored: add an OpenAI or Gemini key for transcription in Settings, then choose Score again. The recordings can be watched now.' });
  }

  const transcripts = row.questions.map(() => '');
  for (const answer of answers) {
    let transcript = answer.transcript;
    if (transcript === null && answer.video_path) {
      if (shouldStop()) return 'paused';
      const read = await readAnswer(settings, row, answer);
      transcript = read.transcript;
      events.push(...read.noticed);
    }
    transcripts[answer.question_index] = transcript || '';
  }
  if (shouldStop()) return 'paused';
  const lost = lostAnswers(events, transcripts);
  const result = await InterviewAi.evaluate(settings, job, row.questions, transcripts, lost, row.config?.guides);
  const incomplete = answers.filter((a) => a.video_path && !lost.includes(a.question_index) && looksIncomplete(transcripts[a.question_index], a.duration_ms)).map((a) => a.question_index + 1);
  if (incomplete.length) {
    result.evaluation = { ...result.evaluation, concerns: [`Only a few words of question ${incomplete.join(', ')} could be written down, so its score may be too low. Please watch the answer yourself.`, ...(result.evaluation?.concerns || [])] };
  }
  if (lost.length) {
    result.last_error = `Question ${lost.map((i) => i + 1).join(', ')} could not be recorded because of a camera or microphone problem, so it is not counted in the score. Ask the candidate again before you decide.`;
  }
  return finish(result);
}

// `hardStopAt` turns a stuck provider call into an ordinary failed attempt before
// the host kills the process, so it counts towards MAX_ATTEMPTS. It must stay
// inside the 20-minute lease. A late result is harmless: it is only saved while
// the row is still waiting to be scored.
async function handleEvaluation(row, { shouldStop, hardStopAt = Date.now() + 15 * 60000 } = {}) {
  try {
    const outcome = await withTimeout(evaluateInterview(row, { shouldStop }), hardStopAt - Date.now(), 'Scoring took too long.');
    if (outcome === 'paused') await Repo.update(row.id, { locked_at: null, attempts: 0 }, { status: 'submitted' });
  } catch (err) {
    if (err.code === 'AI_BUDGET') {
      // Nothing is wrong with the interview: everything is kept, and scoring
      // carries on later without using up an attempt.
      await Repo.update(row.id, {
        locked_at: null, attempts: Math.max(row.attempts - 1, 0), next_attempt_at: err.retryAt,
        last_error: `Waiting to be scored. ${err.message} The recordings can be watched now.`,
      }, { status: 'submitted' });
      return;
    }
    console.error('[interview] scoring failed for', row.id, '-', err.message);
    if (row.attempts < MAX_ATTEMPTS) await retryLater(row, err.message);
    else await Repo.update(row.id, { status: 'failed', locked_at: null, last_error: String(err.message).slice(0, 500) }, { status: 'submitted' });
  }
}

async function handleInvite(row) {
  try {
    await sendInvite(row);
  } catch (err) {
    console.error('[interview] invite failed for', row.id, '-', err.message);
    await retryLater(row, err.message);
  }
}

// --- Housekeeping ------------------------------------------------------------

async function sweep() {
  for (const { id } of await Repo.listOverdue('invited')) {
    await Repo.update(id, { status: 'expired' }, { status: 'invited' });
  }
  // Someone who answered part of the interview still gets scored on it.
  for (const { id } of await Repo.listOverdue('in_progress')) {
    const answered = (await Repo.listAnswers(id)).some((a) => a.video_path && a.completed_at);
    await requeue(id, answered ? 'submitted' : 'expired', answered ? { submitted_at: new Date().toISOString() } : {}, { status: 'in_progress' });
  }
  const files = await Repo.listStorageDeletions();
  if (files.length) {
    await Storage.remove(files.map((f) => f.path));
    await Repo.clearStorageDeletions(files.map((f) => f.id));
  }
}

module.exports = {
  linkFor, sendNewLink, replaceQuestion, prepareFollowUp, invite, autoInvite, inviteTop, requeue, sweep,
  handleInvite, handleEvaluation, sendInvite, evaluateInterview,
};
