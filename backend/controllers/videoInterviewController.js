const crypto = require('crypto');
const Repo = require('../models/videoInterviewRepo');
const JobRepo = require('../models/jobRepo');
const CandidateRepo = require('../models/candidateRepo');
const AuditRepo = require('../models/auditRepo');
const Storage = require('../services/interviewStorage');
const Interviews = require('../services/videoInterviewService');
const { readToken, summarizeIntegrity, EVENT_TYPES } = require('../utils/interviewRules');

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
    const id = readToken(req.params.token);
    const row = id && await Repo.findById(id);
    if (!row || row.status === 'queued' || await CandidateRepo.isDeleted(row.candidate_id)) {
      return res.status(404).json({ success: false, message: 'This interview link is not valid.' });
    }
    req.interview = row;
    return next();
  } catch (err) {
    console.error('Interview lookup error:', err.message);
    return res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
  }
};

const requireActive = (row) => {
  if (row.status !== 'in_progress') throw httpError(409, 'This interview is not in progress.');
  if (isOver(row)) throw httpError(410, 'This interview has expired.');
};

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
  const [job, candidate] = await Promise.all([JobRepo.findById(row.job_id), CandidateRepo.findByIdApi(row.candidate_id)]);
  const done = ['submitted', 'completed', 'failed'].includes(row.status);
  ok(res, {
    name: candidate?.name || '',
    jobTitle: job?.title || 'the role',
    state: done ? 'done' : isOver(row) ? 'expired' : row.status,
    questionCount: row.questions.length,
    currentQuestion: row.current_question,
    prepSeconds: row.config.prepSeconds,
    answerSeconds: row.config.answerSeconds,
    expiresAt: row.expires_at,
  });
});

// POST /api/public/interview/:token/start   { consent: true, deviceId }
exports.start = handler(async (req, res) => {
  const row = req.interview;
  if (isOver(row)) throw httpError(410, 'This interview has expired or is already complete.');
  const device = sha(String(req.body.deviceId || ''));
  if (row.status === 'in_progress') {
    if (row.device_id !== device) {
      await Repo.addEvents([{ interview_id: row.id, question_index: row.current_question, type: 'device_changed', duration_ms: 0 }]);
      await Repo.update(row.id, { device_id: device });
    }
    return ok(res, { currentQuestion: row.current_question });
  }
  if (req.body.consent !== true) throw httpError(400, 'Please agree to the recording first.');
  const at = new Date().toISOString();
  // Someone who starts just before the deadline still gets time to finish.
  const expiresAt = new Date(Math.max(new Date(row.expires_at), Date.now() + 2 * 60 * 60 * 1000)).toISOString();
  await Repo.update(row.id, { status: 'in_progress', consent_at: at, started_at: at, device_id: device, expires_at: expiresAt }, { status: 'invited' });
  return ok(res, { currentQuestion: 0 });
});

// POST /api/public/interview/:token/questions/:index/start
exports.startQuestion = handler(async (req, res) => {
  requireActive(req.interview);
  const index = questionIndex(req);
  const answer = await Repo.startAnswer(req.interview.id, index);
  ok(res, { question: req.interview.questions[index], elapsedMs: Math.max(0, Date.now() - new Date(answer.started_at)) });
});

// POST /api/public/interview/:token/questions/:index/upload   { mimeType, durationMs }
// Called when recording stops. Returns a one-off URL to upload the video to.
exports.createUpload = handler(async (req, res) => {
  const row = req.interview;
  requireActive(row);
  const index = questionIndex(req);
  const mime = String(req.body.mimeType || '').split(';')[0];
  if (!Storage.isSupportedType(mime)) throw httpError(400, 'This video format is not supported.');
  const answer = await Repo.findAnswer(row.id, index);
  if (!answer) throw httpError(409, 'Start the question first.');

  const limitMs = (row.config.prepSeconds + row.config.answerSeconds) * 1000;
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
  requireActive(row);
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
  if (row.status !== 'in_progress') return ok(res, { stored: 0 });
  const events = (Array.isArray(req.body.events) ? req.body.events : []).slice(0, 50)
    .filter((e) => EVENT_TYPES.has(e?.type) && e.type !== 'device_changed')
    .map((e) => ({
      interview_id: row.id,
      question_index: Math.min(Math.max(0, parseInt(e.question, 10) || 0), row.questions.length - 1),
      type: e.type,
      duration_ms: Math.min(Math.max(0, parseInt(e.durationMs, 10) || 0), 10 * 60 * 1000),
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
        durationMs: a?.duration_ms || 0, late: Boolean(a?.late), score: mark?.score ?? null, feedback: mark?.feedback || '',
        events: events.filter((e) => e.question_index === index).map((e) => ({ type: e.type, durationMs: e.duration_ms, at: e.occurred_at })),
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

// POST /api/interviews/:id/resend: send again and restart the deadline.
exports.resend = handler(async (req, res) => {
  const row = await findOr404(req.params.id);
  if (row.started_at || !['invited', 'expired'].includes(row.status)) throw httpError(409, 'Only an interview that has not been started can be sent again.');
  await Interviews.requeue(row.id, 'queued', {}, { status: row.status });
  audit(req, 'interview.resend', row, 'Video interview invite sent again');
  ok(res, null, 'The invite will be sent again shortly.');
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
  if (!['invited', 'in_progress'].includes(row.status)) throw httpError(409, 'This interview has no active link.');
  audit(req, 'interview.link', row, 'Copied a video interview link');
  ok(res, { url: Interviews.linkFor(row.id) });
});

// DELETE /api/interviews/:id: removes the recordings and lets the person be invited again.
exports.remove = handler(async (req, res) => {
  const row = await findOr404(req.params.id);
  await Repo.remove(row.id);
  audit(req, 'interview.delete', row, 'Deleted a video interview and its recordings');
  ok(res, null, 'Interview deleted.');
});
