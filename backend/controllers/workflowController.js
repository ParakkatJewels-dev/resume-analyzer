// The hiring flow: how many people are at each step, and what staff do next.
const { getClient } = require('../config/supabase');
const JobRepo = require('../models/jobRepo');

const STEPS = ['waiting', 'cv', 'interview', 'final', 'hired', 'closed'];
const PAGE_SIZE = 25;
// People who have not sent a CV are only shown to those who may contact them.
const canSee = (user, step) => step !== 'waiting' || ['Admin', 'Recruiter'].includes(user.role);

const handler = (fn) => async (req, res) => {
  try { res.json({ success: true, data: await fn(req) }); } catch (err) {
    if (!err.status) console.error('Workflow error:', err.message);
    res.status(err.status || 500).json({ success: false, message: err.status ? err.message : 'Could not load this page. Please try again.' });
  }
};
const fail = (status, message) => Object.assign(new Error(message), { status });

async function counts(user) {
  const { data, error } = await getClient().rpc('workflow_counts');
  if (error) throw error;
  const byJob = new Map();
  for (const row of data || []) {
    if (!canSee(user, row.step)) continue;
    if (!byJob.has(row.job_id)) byJob.set(row.job_id, { steps: {}, todos: {} });
    const job = byJob.get(row.job_id);
    job.steps[row.step] = (job.steps[row.step] || 0) + Number(row.people);
    if (row.todo) job.todos[row.todo] = (job.todos[row.todo] || 0) + Number(row.people);
  }
  return byJob;
}
const NONE = { steps: {}, todos: {} };

// GET /api/workflow
exports.overview = handler(async (req) => {
  const db = getClient();
  const [byJob, jobs, files] = await Promise.all([
    counts(req.user),
    db.from('jobs').select('id, title, location, status').order('created_at', { ascending: false }).limit(500),
    canSee(req.user, 'waiting') ? db.from('chat_files').select('id', { count: 'exact', head: true }).eq('status', 'waiting') : { count: 0 },
  ]);
  if (jobs.error || files.error) throw jobs.error || files.error;
  return {
    chatFiles: files.count || 0,
    jobs: jobs.data.map((j) => ({ _id: j.id, title: j.title, location: j.location, status: j.status, ...(byJob.get(j.id) || NONE) })),
  };
});

// GET /api/workflow/:jobId?step&page
exports.people = handler(async (req) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.jobId)) throw fail(404, 'Job not found.');
  const step = STEPS.includes(req.query.step) ? req.query.step : 'cv';
  if (!canSee(req.user, step)) throw fail(403, 'You do not have access to this step.');
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const [job, byJob, list] = await Promise.all([
    JobRepo.findById(req.params.jobId), counts(req.user),
    getClient().from('candidate_steps').select('*', { count: 'exact' }).eq('job_id', req.params.jobId).eq('step', step)
      .order('rank_score', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false }).order('id')
      .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1),
  ]);
  if (!job) throw fail(404, 'Job not found.');
  if (list.error) throw list.error;
  return {
    job: { _id: job._id, title: job.title, location: job.location, status: job.status, autoInvite: Boolean(job.interviewConfig?.enabled) },
    ...(byJob.get(job._id) || NONE), step, page, pageSize: PAGE_SIZE, total: list.count || 0,
    people: list.data.map((r) => ({
      _id: r.id, name: r.name, status: r.status, todo: r.todo, resumeScore: r.resume_score === null ? null : Number(r.resume_score),
      analysisStatus: r.analysis_status, interviewId: r.interview_id, interviewStatus: r.interview_status,
      interviewScore: r.interview_score === null ? null : Number(r.interview_score), integrityLevel: r.integrity_level,
      askedAt: r.resume_requested_at, addedAt: r.created_at,
    })),
  };
});
