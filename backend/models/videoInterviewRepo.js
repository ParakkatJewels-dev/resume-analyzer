const { getClient } = require('../config/supabase');

const TABLE = 'video_interviews';
const ANSWERS = 'video_interview_answers';
const EVENTS = 'video_interview_events';

const now = () => new Date().toISOString();

// Unwrap a supabase-js response, turning its error into an exception.
const run = async (query) => {
  const { data, error, count } = await query;
  if (error) throw error;
  return count === undefined || count === null ? data : { data, count };
};

const VideoInterviewRepo = {
  // Returns the new row, or null when this application already has an interview.
  async create({ candidateId, jobId, createdBy }) {
    const { data, error } = await getClient().from(TABLE)
      .insert({ candidate_id: candidateId, job_id: jobId, created_by: createdBy || null })
      .select('*').single();
    if (error && error.code === '23505') return null; // unique_violation
    if (error) throw error;
    return data;
  },

  findById: (id) => run(getClient().from(TABLE).select('*').eq('id', id).maybeSingle()),

  // Lease the next interview waiting in `status`; null when there is none.
  async claim(status) {
    const rows = await run(getClient().rpc('claim_video_interview', { p_status: status }));
    return (rows && rows[0]) || null;
  },

  // Patch a row. `where` adds equality guards, so a stale caller changes nothing
  // and gets null back.
  update(id, patch, where = {}) {
    let q = getClient().from(TABLE).update({ ...patch, updated_at: now() }).eq('id', id);
    for (const [column, value] of Object.entries(where)) q = q.eq(column, value);
    return run(q.select('*').maybeSingle());
  },

  // --- Answers --------------------------------------------------------------
  listAnswers: (id) => run(getClient().from(ANSWERS).select('*').eq('interview_id', id).order('question_index', { ascending: true })),

  findAnswer: (id, index) => run(getClient().from(ANSWERS).select('*').eq('interview_id', id).eq('question_index', index).maybeSingle()),

  // Reveal a question. Repeating the call returns the original start time, so a
  // page refresh cannot reset the clock.
  async startAnswer(id, index) {
    await run(getClient().from(ANSWERS).upsert(
      { interview_id: id, question_index: index },
      { onConflict: 'interview_id,question_index', ignoreDuplicates: true }
    ));
    return this.findAnswer(id, index);
  },

  updateAnswer: (id, index, patch) => run(getClient().from(ANSWERS).update(patch).eq('interview_id', id).eq('question_index', index).select('*').maybeSingle()),

  // Forget a question that was opened but never finished, so it can be asked again.
  removeUnfinishedAnswer: (id, index) => run(getClient().from(ANSWERS).delete().eq('interview_id', id).eq('question_index', index).is('completed_at', null)),

  // --- Integrity events -----------------------------------------------------
  addEvents: (rows) => run(getClient().from(EVENTS).insert(rows)),
  listEvents: (id, limit = 1000) => run(getClient().from(EVENTS).select('*').eq('interview_id', id).order('id', { ascending: true }).limit(limit)),
  async countEvents(id) {
    const { count, error } = await getClient().from(EVENTS).select('id', { count: 'exact', head: true }).eq('interview_id', id);
    if (error) throw error;
    return count || 0;
  },

  // --- Recruiter views ------------------------------------------------------
  async list({ jobId, candidateId, status, page = 1, pageSize = 25 }) {
    let q = getClient().from('video_interview_list').select('*', { count: 'exact' });
    if (jobId) q = q.eq('job_id', jobId);
    if (candidateId) q = q.eq('candidate_id', candidateId);
    if (status === 'link_request') q = q.eq('link_request', 'pending');
    else if (status) q = q.eq('status', status);
    const from = (page - 1) * pageSize;
    const { data, error, count } = await q
      .order('score', { ascending: false, nullsFirst: false })
      .order('resume_score', { ascending: false })
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    return { rows: data || [], total: count || 0 };
  },

  async candidateIdsWithInterview(jobId, candidateIds) {
    if (!candidateIds.length) return new Set();
    const rows = await run(getClient().from(TABLE).select('candidate_id').eq('job_id', jobId).in('candidate_id', candidateIds));
    return new Set(rows.map((r) => r.candidate_id));
  },

  remove: (id) => run(getClient().from(TABLE).delete().eq('id', id)),

  // --- Housekeeping ---------------------------------------------------------
  // Someone waiting for a decision on a new link is left alone.
  listOverdue: (status, limit = 200) => run(getClient().from(TABLE).select('id').eq('status', status).neq('link_request', 'pending').lt('expires_at', now()).limit(limit)),

  listStorageDeletions: (limit = 100) => run(getClient().from('storage_deletions').select('id, path').order('id', { ascending: true }).limit(limit)),
  clearStorageDeletions: (ids) => run(getClient().from('storage_deletions').delete().in('id', ids)),
};

module.exports = VideoInterviewRepo;
