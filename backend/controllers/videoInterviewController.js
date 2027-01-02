const crypto = require('crypto');
const Repo = require('../models/videoInterviewRepo');
const JobRepo = require('../models/jobRepo');
const CandidateRepo = require('../models/candidateRepo');
const AuditRepo = require('../models/auditRepo');
const Storage = require('../services/interviewStorage');
const Interviews = require('../services/videoInterviewService');
const Voice = require('../services/interviewerVoice');
const SettingsRepo = require('../models/settingsRepo');
const NotificationRepo = require('../models/notificationRepo');
const { tokenId, isCurrentToken, summarizeIntegrity, EVENT_TYPES, SERVER_EVENTS } = require('../utils/interviewRules');

const LATE_GRACE_MS = 15000;             // network delay between the clock and the request
const UPLOAD_WINDOW_MS = 60 * 60 * 1000; // a slow phone may need a while to upload
const MAX_EVENTS = 1000;                 // per interview

const httpError = (status, message) => Object.assign(new Error(message), { status });
const handler = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.status) console.error('Video interview error:', err);
    res.status(err.status || 500).json({ success: false, message: err.status ? err.message : 'Something went wrong. Please try again.' });
  }
};
const ok = (res, data, message) => res.json({ success: true, data, ...(message ? { message } : {}) });
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex').slice(0, 32);

// ============================ Candidate (public link) ============================
// The signed token in the link is the credential. Question text is only sent when
// a question is started, and the server keeps the clock.

const isOver = (row) => !['invited', 'in_progress'].includes(row.status) || new Date(row.expires_at) < new Date();

exports.loadInterview = async (req, res, next) => {
  try {
    const id = tokenId(req.params.token);
    const row = id && await Repo.findById(id);
    if (!row || !isCurrentToken(req.params.token, id, row.link_version) || row.status === 'queued' || await CandidateRepo.isDeleted(row.candidate_id)) {
      return res.status(404).json({ success: false, message: 'This interview link is not valid.' });
    }
    req.interview = row;
    return next();
  } catch (err) {
    console.error('Interview lookup error:', err.message);
    return res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
  }
};

// A link is started once: only the page that started it may carry on.
const isOwnSession = (req) => Boolean(req.interview.session_id) && req.interview.session_id === sha(String(req.body.sessionId || ''));
const requireActive = (req) => {
  const row = req.interview;
  if (row.status !== 'in_progress') throw httpError(409, 'This interview is not in progress.');
  if (isOver(row)) throw httpError(410, 'This interview has expired.');
  if (!isOwnSession(req)) throw httpError(409, 'This interview was started on another page.');
  if (!row.consent_at) throw httpError(403, 'Please agree to the recording first.');
};

const secondsFor = (row, index) => Number(row.config.seconds?.[index]) || row.config.answerSeconds;

const questionIndex = (req) => {
  const index = Number(req.params.index);
  if (!Number.isInteger(index) || index !== req.interview.current_question || index >= req.interview.questions.length) {
    throw httpError(409, 'This question is not available. Please refresh the page.');
  }
  return index;
};

// GET /api/public/interview/:token
exports.getPublic = handler(async (req, res) => {
  const row = req.interview;
  const job = await JobRepo.findById(row.job_id);
  const done = ['submitted', 'completed', 'failed'].includes(row.status);
  ok(res, {
    jobTitle: job?.title || 'the role',
    // Opening a link that was already started never resumes it.
    state: done ? 'done' : isOver(row) ? 'expired' : row.status === 'in_progress' ? 'used' : row.status,
    linkRequest: row.link_request,
    questionCount: row.questions.length,
    currentQuestion: row.current_question,
    prepSeconds: row.config.prepSeconds,
    language: row.config.language || 'en',
    interviewer: row.config.interviewer === true,
    checksRecording: row.config.checkRecording === true,
    answerSeconds: Math.max(0, ...row.questions.map((_, i) => secondsFor(row, i))),
    totalSeconds: row.questions.reduce((sum, _, i) => sum + row.config.prepSeconds + secondsFor(row, i), 0),
    expiresAt: row.expires_at,
  });
});

// POST /api/public/interview/:token/start   { consent: true, sessionId }
exports.start = handler(async (req, res) => {
  const row = req.interview;
  if (isOver(row)) throw httpError(410, 'This interview has expired or is already complete.');
  // The same page may repeat the call, for example after a lost response.
  if (row.status === 'in_progress' && isOwnSession(req)) return ok(res, { currentQuestion: row.current_question });
  if (row.status !== 'invited') throw httpError(409, 'This link has already been used.');
  if (!/^[\w-]{16,64}$/.test(String(req.body.sessionId || ''))) throw httpError(400, 'Please refresh the page and try again.');
  if (req.body.consent !== true) throw httpError(400, 'Please agree to the recording first.');
  const at = new Date().toISOString();
  // Someone who starts just before the deadline still gets time to finish.
  const expiresAt = new Date(Math.max(new Date(row.expires_at), Date.now() + 2 * 60 * 60 * 1000)).toISOString();
  // Guarded on the status, so of two people opening the link only one can start.
  const started = await Repo.update(row.id, {
    status: 'in_progress', consent_at: at, started_at: row.started_at || at, session_id: sha(req.body.sessionId), expires_at: expiresAt,
  }, { status: 'invited', link_version: row.link_version });
  if (!started) throw httpError(409, 'This link has already been used.');
  return ok(res, { currentQuestion: row.current_question });
});

// POST /api/public/interview/:token/request-link   { reason }
// For someone whose link was already started or has expired. A recruiter decides.
exports.requestLink = handler(async (req, res) => {
  const row = req.interview;
  const usable = ['in_progress', 'expired'].includes(row.status) || (row.status === 'invited' && isOver(row));
  if (!usable) throw httpError(409, 'A new link cannot be requested for this interview.');
  if (row.link_request) throw httpError(409, 'You have already asked for a new link.');
  const reason = String(req.body.reason || '').trim().slice(0, 500);
  if (!reason) throw httpError(400, 'Please tell us what happened.');
  const updated = await Repo.update(row.id, {
    link_request: 'pending', link_request_reason: reason, link_requested_at: new Date().toISOString(),
  }, { status: row.status, link_request: '' });
  if (!updated) throw httpError(409, 'You have already asked for a new link.');
  try {
    const candidate = await CandidateRepo.findByIdApi(row.candidate_id);
    await Promise.all(['Admin', 'Recruiter'].map((targetRole) => NotificationRepo.create({
      title: 'New interview link requested', senderName: 'Video interviews', targetType: 'role', targetRole,
      message: `${candidate?.name || 'A candidate'} asked for a new video interview link. Approve or decline it under Video Interviews.`,
    })));
  } catch (err) { console.error('[interview] link request notification failed:', err.message); }
  ok(res, { linkRequest: 'pending' });
});

// The question read aloud, made only the first time it is shown, so repeating the
// request costs nothing. Null whenever there is no voice: the text is enough.
const voiceFor = async (row, index, line) => {
  if (row.config.interviewer !== true || !row.config.prepSeconds || await Repo.findAnswer(row.id, index)) return null;
  try {
    return await Voice.speak(await SettingsRepo.get(), line);
  } catch (err) {
    console.error('[interview] no voice for a question:', err.message);
    return null;
  }
};

const spokenLine = (row, index, language) => Voice.questionLine(row, index, language === 'ml' && row.config.translations?.[index] ? 'ml' : 'en');

// POST /api/public/interview/:token/questions/:index/prepare   { language }
// Makes the voice for this question or the next one ahead of time, so there is no
// wait later. It is locked until the question is started, and no text is sent.
const VOICES_PER_QUESTION = 4; // a reload of this call costs money, so it is limited
exports.prepareQuestion = handler(async (req, res) => {
  requireActive(req);
  const index = Number(req.params.index);
  const { current_question: current, questions } = req.interview;
  if (!Number.isInteger(index) || index < current || index > current + 1 || index >= questions.length) throw httpError(409, 'This question is not available.');
  const none = () => ok(res, { voice: null });
  const { config } = req.interview;
  if (config.interviewer !== true || !config.prepSeconds || await Repo.findAnswer(req.interview.id, index)) return none();
  // The follow-up depends on the answers, so it is not known one question ahead.
  if (index === config.followUpIndex && index !== current) return none();
  try {
    if (await CandidateRepo.takeDailySlot(`voice:${req.interview.id}:${index}`, VOICES_PER_QUESTION) > VOICES_PER_QUESTION) return none();
    const row = await Interviews.prepareFollowUp(req.interview);
    const line = spokenLine(row, index, req.body.language);
    return ok(res, { voice: Voice.lock(row, line, await Voice.speak(await SettingsRepo.get(), line)) });
  } catch (err) {
    console.error('[interview] no voice made ahead:', err.message);
    return none();
  }
});

// POST /api/public/interview/:token/questions/:index/start   { language, voiceTag }
// `voiceTag`: the recording the page already holds, or "none" when making one failed.
exports.startQuestion = handler(async (req, res) => {
  requireActive(req);
  const index = questionIndex(req);
  // The follow-up is written before the clock starts, so the wait costs no time.
  const row = await Interviews.prepareFollowUp(req.interview);
  const translation = row.config.translations?.[index] || '';
  const line = spokenLine(row, index, req.body.language);
  const { voiceTag } = req.body;
  const held = row.config.interviewer === true && typeof voiceTag === 'string' && voiceTag.length === 32 && voiceTag === Voice.tagOf(row, line);
  const voice = held || voiceTag === 'none' ? null : await voiceFor(row, index, line);
  const answer = await Repo.startAnswer(row.id, index);
  ok(res, { question: row.questions[index], translation, voice, voiceKey: held ? Voice.keyOf(row, line) : null, elapsedMs: Math.max(0, Date.now() - new Date(answer.started_at)), answerSeconds: secondsFor(row, index) });
});

// POST /api/public/interview/:token/questions/:index/replace   { seen }
// The answer was cut off by a call or another app: ask something else instead.
exports.replaceQuestion = handler(async (req, res) => {
  requireActive(req);
  const index = questionIndex(req);
  const answer = await Repo.findAnswer(req.interview.id, index);
  if (answer?.recorded_at) throw httpError(409, 'This answer has already been recorded.');
  const row = await Interviews.replaceQuestion(req.interview, index, Number(req.body.seen));
  if (!row) throw httpError(409, 'No other question is available.');
  ok(res, { replaced: row.config.replaced.length });
});

// POST /api/public/interview/:token/questions/:index/upload   { mimeType, durationMs }
// Called when recording stops. Returns a one-off URL to upload the video to.
exports.createUpload = handler(async (req, res) => {
  const row = req.interview;
  requireActive(req);
  const index = questionIndex(req);
  const mime = String(req.body.mimeType || '').split(';')[0];
  if (!Storage.isSupportedType(mime)) throw httpError(400, 'This video format is not supported.');
  const answer = await Repo.findAnswer(row.id, index);
  if (!answer) throw httpError(409, 'Start the question first.');

  const limitMs = (row.config.prepSeconds + secondsFor(row, index)) * 1000;
  const elapsed = Date.now() - new Date(answer.started_at);
  // A retried upload keeps the time of the first attempt.
  const recordedAt = answer.recorded_at || new Date().toISOString();
  if (Date.now() - new Date(recordedAt) > UPLOAD_WINDOW_MS) throw httpError(410, 'The time to upload this answer has passed.');
  const { path, uploadUrl } = await Storage.createUpload(row.id, index, mime);
  await Repo.updateAnswer(row.id, index, {
    video_path: path,
    recorded_at: recordedAt,
    duration_ms: Math.min(Math.max(0, parseInt(req.body.durationMs, 10) || 0), limitMs + LATE_GRACE_MS),
    late: answer.recorded_at ? answer.late : elapsed > limitMs + LATE_GRACE_MS,
  });
  ok(res, { uploadUrl });
});

// POST /api/public/interview/:token/questions/:index/complete   { skipped? }
exports.completeQuestion = handler(async (req, res) => {
  const row = req.interview;
  requireActive(req);
  const index = questionIndex(req);
  const answer = await Repo.findAnswer(row.id, index);
  if (!answer) throw httpError(409, 'Start the question first.');
  if (req.body.skipped === true) {
    await Repo.updateAnswer(row.id, index, { video_path: null, duration_ms: 0, completed_at: new Date().toISOString() });
  } else {
    if (!answer.video_path || !(await Storage.exists(answer.video_path))) throw httpError(409, 'The video has not finished uploading.');
    await Repo.updateAnswer(row.id, index, { completed_at: new Date().toISOString() });
  }
  const next = index + 1;
  const finished = next >= row.questions.length;
  // Guarded on the current question, so a double click can't skip one.
  const guard = { status: 'in_progress', current_question: index };
  if (finished) await Interviews.requeue(row.id, 'submitted', { current_question: next, submitted_at: new Date().toISOString() }, guard);
  else await Repo.update(row.id, { current_question: next }, guard);
  ok(res, { finished, currentQuestion: next });
});

// POST /api/public/interview/:token/events   { events: [{ type, question, durationMs }] }
exports.recordEvents = handler(async (req, res) => {
  const row = req.interview;
  if (row.status !== 'in_progress' || !isOwnSession(req)) return ok(res, { stored: 0 });
  const events = (Array.isArray(req.body.events) ? req.body.events : []).slice(0, 50)
    .filter((e) => EVENT_TYPES.has(e?.type) && !SERVER_EVENTS.has(e.type))
    .map((e) => ({
      interview_id: row.id,
      question_index: Math.min(Math.max(0, parseInt(e.question, 10) || 0), row.questions.length - 1),
      type: e.type,
      duration_ms: Math.min(Math.max(0, parseInt(e.durationMs, 10) || 0), 10 * 60 * 1000),
      at_ms: Number.isInteger(e.atMs) && e.atMs >= 0 ? Math.min(e.atMs, 10 * 60 * 1000) : null,
    }));
  if (events.length && (await Repo.countEvents(row.id)) < MAX_EVENTS) await Repo.addEvents(events);
  return ok(res, { stored: events.length });
});

// ================================= Recruiter =================================

const toListItem = (r) => ({
  _id: r.id, candidateId: r.candidate_id, jobId: r.job_id,
  candidateName: r.candidate_name, candidateEmail: r.candidate_email, candidatePhone: r.candidate_phone,
  jobTitle: r.job_title, status: r.status, score: r.score, resumeScore: Number(r.resume_score) || 0,
  integrity: r.integrity, summary: r.evaluation?.summary || '', inviteChannels: r.invite_channels,
  invitedAt: r.invited_at, expiresAt: r.expires_at, submittedAt: r.submitted_at, lastError: r.last_error,
  linkRequest: r.link_request,
});

const findOr404 = async (id) => {
  const row = /^[0-9a-f-]{36}$/i.test(id) && await Repo.findById(id);
  if (!row) throw httpError(404, 'Interview not found.');
  return row;
};

const audit = (req, action, row, summary) => AuditRepo.log(req.user, action, { entityType: 'candidate', entityId: row.candidate_id, summary });

// GET /api/interviews?jobId&candidateId&status&page
exports.list = handler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = 25;
  const { rows, total } = await Repo.list({
    jobId: req.query.jobId, candidateId: req.query.candidateId, status: req.query.status, page, pageSize,
  });
  res.json({ success: true, data: rows.map(toListItem), total, page, pageSize });
});

// GET /api/interviews/:id
exports.get = handler(async (req, res) => {
  const row = await findOr404(req.params.id);
  const [candidate, job, answers, events] = await Promise.all([
    CandidateRepo.findByIdApi(row.candidate_id), JobRepo.findById(row.job_id), Repo.listAnswers(row.id), Repo.listEvents(row.id),
  ]);
  if (!candidate || candidate.deletedAt) throw httpError(404, 'Interview not found.');
  const byIndex = new Map(answers.map((a) => [a.question_index, a]));
  const videos = await Promise.all(row.questions.map((_, i) => {
    const answer = byIndex.get(i);
    return answer?.completed_at && answer.video_path ? Storage.viewUrl(answer.video_path) : null;
  }));
  ok(res, {
    _id: row.id, status: row.status, score: row.score, lastError: row.last_error,
    linkRequest: row.link_request, linkRequestReason: row.link_request_reason, linkRequestedAt: row.link_requested_at,
    candidate: { _id: candidate._id, name: candidate.name, resumeScore: candidate.aiAnalysis?.overallScore || 0 },
    jobTitle: job?.title || '',
    inviteChannels: row.invite_channels, invitedAt: row.invited_at, expiresAt: row.expires_at,
    startedAt: row.started_at, submittedAt: row.submitted_at, evaluatedAt: row.evaluated_at,
    evaluation: row.evaluation,
    integrity: summarizeIntegrity(events, answers),
    answers: row.questions.map((question, index) => {
      const a = byIndex.get(index);
      const mark = row.evaluation?.answers?.find((m) => m.index === index);
      return {
        index, question, videoUrl: videos[index], transcript: a?.transcript || '',
        durationMs: a?.duration_ms || 0, late: Boolean(a?.late), score: mark?.score ?? null, marks: mark?.marks || null, points: mark?.points || [],
        replaced: (row.config.replaced || []).filter((r) => r.index === index).map((r) => r.question), feedback: mark?.feedback || '',
        events: events.filter((e) => e.question_index === index).map((e) => ({ type: e.type, durationMs: e.duration_ms, at: e.occurred_at, atMs: e.at_ms ?? null })),
      };
    }),
  });
});

// POST /api/interviews   { candidateId }
exports.create = handler(async (req, res) => {
  const candidate = await CandidateRepo.findByIdApi(req.body.candidateId);
  if (!candidate || candidate.deletedAt) throw httpError(404, 'Candidate not found.');
  const row = await Interviews.invite(candidate, req.user);
  if (!row) throw httpError(409, 'This candidate already has an interview for this job.');
  res.status(201).json({ success: true, data: { _id: row.id }, message: 'Interview invite queued.' });
});

// POST /api/interviews/invite-top   { jobId, count }
exports.createTop = handler(async (req, res) => {
  const count = parseInt(req.body.count, 10);
  if (!(count >= 1 && count <= 200)) throw httpError(400, 'Choose between 1 and 200 candidates.');
  const job = await JobRepo.findById(req.body.jobId);
  if (!job) throw httpError(404, 'Job not found.');
  const invited = await Interviews.inviteTop(job, count, req.user);
  ok(res, { invited }, invited ? `${invited} interview invite(s) queued for "${job.title}".` : 'Everyone with a résumé score has already been invited.');
});

// POST /api/interviews/:id/new-link: send a fresh link, also to approve a request.
exports.newLink = handler(async (req, res) => {
  const row = await findOr404(req.params.id);
  if (!['invited', 'in_progress', 'expired'].includes(row.status)) throw httpError(409, 'A new link can only be sent for an unfinished interview.');
  if (!(await Interviews.sendNewLink(row))) throw httpError(409, 'This interview has just changed. Please refresh and try again.');
  const approved = row.link_request === 'pending';
  audit(req, 'interview.new_link', row, approved ? 'Approved a request for a new video interview link' : 'Sent a new video interview link');
  ok(res, null, 'A new link will be sent shortly. The old one no longer works.');
});

// POST /api/interviews/:id/decline-link
exports.declineLink = handler(async (req, res) => {
  const row = await findOr404(req.params.id);
  if (!(await Repo.update(row.id, { link_request: 'rejected' }, { link_request: 'pending' }))) throw httpError(409, 'There is no request waiting.');
  audit(req, 'interview.decline_link', row, 'Declined a request for a new video interview link');
  ok(res, null, 'Request declined.');
});

// POST /api/interviews/:id/rescore
exports.rescore = handler(async (req, res) => {
  const row = await findOr404(req.params.id);
  if (!['completed', 'failed'].includes(row.status)) throw httpError(409, 'This interview is not ready to be scored.');
  await Interviews.requeue(row.id, 'submitted', {}, { status: row.status });
  audit(req, 'interview.rescore', row, 'Video interview queued for scoring again');
  ok(res, null, 'Queued for scoring.');
});

// GET /api/interviews/:id/link: for sharing by hand.
exports.getLink = handler(async (req, res) => {
  const row = await findOr404(req.params.id);
  if (row.status !== 'invited') throw httpError(409, 'This interview has no active link.');
  audit(req, 'interview.link', row, 'Copied a video interview link');
  ok(res, { url: Interviews.linkFor(row) });
});

// DELETE /api/interviews/:id: removes the recordings and lets the person be invited again.
// POST /api/interviews/voice-sample   { language }
// Lets staff hear the interviewer before applicants do.
exports.voiceSample = handler(async (req, res) => {
  try {
    ok(res, await Voice.sample(await SettingsRepo.get(), req.body.language === 'ml' ? 'ml' : 'en'));
  } catch (err) {
    console.error('[interview] voice sample failed:', err.message);
    throw httpError(err.status || 502, err.status ? err.message : 'The voice could not be made. Please try again.');
  }
});

exports.remove = handler(async (req, res) => {
  const row = await findOr404(req.params.id);
  await Repo.remove(row.id);
  audit(req, 'interview.delete', row, 'Deleted a video interview and its recordings');
  ok(res, null, 'Interview deleted.');
});
