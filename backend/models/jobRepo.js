const { getClient } = require('../config/supabase');

const { publicMustHaves } = require('../utils/mustHaves');
const { normalizeConfig } = require('../utils/interviewRules');

const TABLE = 'jobs';

const toApi = (row) =>
  row && {
    _id: row.id,
    title: row.title,
    department: row.department,
    description: row.description,
    requiredSkills: row.required_skills || [],
    preferredSkills: row.preferred_skills || [],
    experience: row.experience,
    salaryRange: row.salary_range || '',
    employmentType: row.employment_type,
    location: row.location,
    numberOpenings: row.number_openings,
    status: row.status,
    screeningQuestions: row.screening_questions || [],
    quiz: row.quiz && typeof row.quiz === 'object' ? row.quiz : {},
    metaFormId: row.meta_form_id || null,
    metaLeadCursor: row.meta_lead_cursor || null,
    interviewConfig: normalizeConfig(row.interview_config),
    googleSheetId: row.google_sheet_id || null,
    googleSheetGid: row.google_sheet_gid || null,
    googleSheetSyncedAt: row.google_sheet_synced_at || null,
    googleSheetStatus: row.google_sheet_status || '',
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

// Coerce a quiz object into a safe, well-formed shape for storage.
const normalizeQuiz = (quiz) => {
  if (!quiz || typeof quiz !== 'object' || !Array.isArray(quiz.questions)) return {};
  const questions = quiz.questions
    .map((q, i) => {
      const question = String(q.question || '').trim();
      if (!question) return null;
      const type = q.type === 'text' ? 'text' : 'mcq';
      if (type === 'text') return { id: q.id || `q${i}`, type, question };
      const options = (Array.isArray(q.options) ? q.options : []).map((o) => String(o)).filter((o) => o.trim());
      if (options.length < 2) return null; // an MCQ needs at least 2 options
      let correctIndex = Number.isInteger(q.correctIndex) ? q.correctIndex : 0;
      if (correctIndex < 0 || correctIndex >= options.length) correctIndex = 0;
      return { id: q.id || `q${i}`, type, question, options, correctIndex };
    })
    .filter(Boolean);
  if (!questions.length) return {};
  const t = parseInt(quiz.timeLimitMinutes, 10);
  return { timeLimitMinutes: Number.isFinite(t) && t > 0 ? t : null, questions };
};

// Public view of a quiz — strips the correct answers so applicants can't cheat.
const publicQuiz = (quiz) => {
  if (!quiz || !Array.isArray(quiz.questions)) return {};
  return {
    timeLimitMinutes: quiz.timeLimitMinutes || null,
    questions: quiz.questions.map((q) => ({
      id: q.id,
      type: q.type,
      question: q.question,
      ...(q.type === 'mcq' ? { options: q.options } : {}),
    })),
  };
};

const asArray = (v) => {
  if (Array.isArray(v)) return v.map((s) => String(s).trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
};

// Map an API/body object to DB columns. Only defined keys are included so this
// works for both create and partial update.
const toRow = (data = {}) => {
  const row = {};
  if (data.title !== undefined) row.title = data.title;
  if (data.department !== undefined) row.department = data.department;
  if (data.description !== undefined) row.description = data.description;
  if (data.requiredSkills !== undefined) row.required_skills = asArray(data.requiredSkills);
  if (data.preferredSkills !== undefined) row.preferred_skills = asArray(data.preferredSkills);
  if (data.experience !== undefined) row.experience = data.experience;
  if (data.salaryRange !== undefined) row.salary_range = data.salaryRange;
  if (data.employmentType !== undefined) row.employment_type = data.employmentType;
  if (data.location !== undefined) row.location = data.location;
  if (data.numberOpenings !== undefined) row.number_openings = data.numberOpenings;
  if (data.status !== undefined) row.status = data.status;
  if (data.screeningQuestions !== undefined) {
    row.screening_questions = Array.isArray(data.screeningQuestions)
      ? data.screeningQuestions.map((q) => String(q).trim()).filter(Boolean)
      : [];
  }
  if (data.quiz !== undefined) row.quiz = normalizeQuiz(data.quiz);
  if (data.interviewConfig !== undefined) row.interview_config = normalizeConfig(data.interviewConfig);
  return row;
};

// Strip characters that would break a PostgREST or()/ilike filter expression.
const sanitize = (s) => String(s || '').replace(/[,()%]/g, ' ').trim();

const JobRepo = {
  toApi,

  async list({ status, department, location, employmentType, search } = {}) {
    let q = getClient().from(TABLE).select('*');

    if (status) q = q.eq('status', status);
    else q = q.neq('status', 'Archived');

    if (department) q = q.eq('department', department);
    if (location) q = q.eq('location', location);
    if (employmentType) q = q.eq('employment_type', employmentType);

    if (search) {
      const s = sanitize(search);
      if (s) q = q.or(`title.ilike.%${s}%,department.ilike.%${s}%,description.ilike.%${s}%`);
    }

    q = q.order('created_at', { ascending: false });
    const { data, error } = await q;
    if (error) throw error;
    return (data || []).map(toApi);
  },

  async findById(id) {
    const { data, error } = await getClient().from(TABLE).select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    return toApi(data);
  },

  async create(data, userId) {
    const row = { ...toRow(data), created_by: userId || null };
    if (row.number_openings === undefined || row.number_openings === null) row.number_openings = 1;
    if (!row.status) row.status = 'Active';
    const { data: created, error } = await getClient().from(TABLE).insert(row).select('*').single();
    if (error) throw error;
    return toApi(created);
  },

  async update(id, data) {
    const row = { ...toRow(data), updated_at: new Date().toISOString() };
    const { data: updated, error } = await getClient()
      .from(TABLE)
      .update(row)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) throw error;
    return toApi(updated);
  },

  // Delete the job and everyone in it, in one database step. Returns null when it
  // doesn't exist, else { candidates, resumeUrls }. Use services/jobDeletion.js.
  async removeWithCandidates(id) {
    const { data, error } = await getClient().rpc('delete_job', { p_id: id });
    if (error) throw error;
    if (data === null) return null;
    if (!Array.isArray(data?.resume_urls)) throw new Error('The job deletion returned no result');
    return { candidates: data.candidates, resumeUrls: data.resume_urls };
  },

  async count({ status } = {}) {
    let q = getClient().from(TABLE).select('id', { count: 'exact', head: true });
    if (status) q = q.eq('status', status);
    else q = q.neq('status', 'Archived');
    const { count, error } = await q;
    if (error) throw error;
    return count || 0;
  },

  // --- Semantic matching embeddings ----------------------------------------
  // Kept off toApi so job lists (incl. the public careers page) never carry the
  // 1k-float vectors.
  async setEmbedding(id, vector, modelTag) {
    const { error } = await getClient()
      .from(TABLE)
      .update({ embedding: vector || null, embedding_model: modelTag || null })
      .eq('id', id);
    if (error) throw error;
    return true;
  },

  async getEmbedding(id) {
    const { data, error } = await getClient()
      .from(TABLE)
      .select('embedding, embedding_model')
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    if (!data || !data.embedding) return null;
    return { embedding: data.embedding, embeddingModel: data.embedding_model || null };
  },

  // --- Meta Lead Ads form mapping ------------------------------------------
  // Jobs linked to a Meta lead form (drive the ingestion poll). Lean projection.
  async listWithMetaForm() {
    const { data, error } = await getClient()
      .from(TABLE)
      .select('id, title, department, meta_form_id, meta_lead_cursor')
      .not('meta_form_id', 'is', null)
      .neq('status', 'Archived');
    if (error) throw error;
    return (data || []).map((j) => ({
      _id: j.id, title: j.title, department: j.department,
      metaFormId: j.meta_form_id, metaLeadCursor: j.meta_lead_cursor || null,
    }));
  },

  // Map (or with formId=null, unmap) a Meta lead form to a job. Setting a new
  // form resets the per-form cursor so its existing leads are pulled on next sync.
  async setMetaForm(id, formId) {
    const { data, error } = await getClient()
      .from(TABLE)
      .update({ meta_form_id: formId || null, meta_lead_cursor: null, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) throw error;
    return toApi(data);
  },

  // Enforce one-form-per-job: unlink a Meta form from every job (used before
  // linking it to a new job, so a form never points at two jobs).
  async clearMetaFormEverywhere(formId) {
    if (!formId) return true;
    const { error } = await getClient()
      .from(TABLE)
      .update({ meta_form_id: null, meta_lead_cursor: null, updated_at: new Date().toISOString() })
      .eq('meta_form_id', String(formId));
    if (error) throw error;
    return true;
  },

  // Advance a job's per-form watermark after a successful sync.
  async setMetaCursor(id, isoTs) {
    const { error } = await getClient()
      .from(TABLE)
      .update({ meta_lead_cursor: isoTs })
      .eq('id', id);
    if (error) throw error;
    return true;
  },

  // --- Live Google Sheet of leads ------------------------------------------
  async listWithGoogleSheet() {
    const { data, error } = await getClient()
      .from(TABLE).select('*')
      .not('google_sheet_id', 'is', null)
      .eq('status', 'Active')
      // Longest-waiting first, so a short run never starves the last sheets.
      .order('google_sheet_synced_at', { ascending: true, nullsFirst: true });
    if (error) throw error;
    return (data || []).map(toApi);
  },

  // Link (or with sheetId=null, unlink) a sheet. A new link starts afresh, so
  // the first sync imports the existing rows quietly.
  async setGoogleSheet(id, { sheetId, gid }) {
    const { data, error } = await getClient()
      .from(TABLE)
      .update({
        google_sheet_id: sheetId || null, google_sheet_gid: gid || null,
        google_sheet_synced_at: null, google_sheet_status: null, google_sheet_locked_at: null, updated_at: new Date().toISOString(),
      })
      .eq('id', id).select('*').maybeSingle();
    if (error) throw error;
    return toApi(data);
  },

  // Take the sheet for one sync, so overlapping runs never import or message the
  // same people twice. Returns { job, lock } with the job as it is now, or null
  // when another run has it. A lock left by a crash lapses after 10 minutes,
  // longer than any scheduled run can last.
  async claimGoogleSheet(id) {
    const lock = new Date().toISOString();
    const lapsed = new Date(Date.now() - 10 * 60000).toISOString();
    const { data, error } = await getClient().from(TABLE)
      .update({ google_sheet_locked_at: lock })
      .eq('id', id).eq('status', 'Active').not('google_sheet_id', 'is', null)
      .or(`google_sheet_locked_at.is.null,google_sheet_locked_at.lt.${lapsed}`)
      .select('*').maybeSingle();
    if (error) throw error;
    return data ? { job: toApi(data), lock } : null;
  },

  // Save the outcome and release the lock. Changes nothing when the sheet was
  // linked again meanwhile, so the new sheet still gets its quiet first sync.
  async finishGoogleSheet(id, lock, { status, syncedAt }) {
    const { error } = await getClient().from(TABLE)
      .update({ google_sheet_locked_at: null, google_sheet_status: status, ...(syncedAt ? { google_sheet_synced_at: syncedAt } : {}) })
      .eq('id', id).eq('google_sheet_locked_at', lock);
    if (error) throw error;
  },

  // Which of these sheet rows were already handled for the job?
  async seenSheetRows(jobId, keys) {
    const seen = new Set();
    for (let i = 0; i < keys.length; i += 200) {
      const { data, count, error } = await getClient().from('sheet_lead_ledger').select('row_key', { count: 'exact' })
        .eq('job_id', jobId).in('row_key', keys.slice(i, i + 200));
      if (error) throw error;
      if (!Array.isArray(data) || data.length !== count) throw new Error('The list of imported rows was incomplete');
      data.forEach((r) => seen.add(r.row_key));
    }
    return seen;
  },

  async markSheetRows(jobId, keys) {
    for (let i = 0; i < keys.length; i += 500) {
      const { error } = await getClient().from('sheet_lead_ledger').upsert(
        keys.slice(i, i + 500).map((row_key) => ({ job_id: jobId, row_key })),
        { onConflict: 'job_id,row_key', ignoreDuplicates: true }
      );
      if (error) throw error;
    }
  },

  // Non-archived jobs still lacking an embedding (for the backfill sweep).
  async listNeedingEmbedding(limit = 100) {
    const { data, error } = await getClient()
      .from(TABLE)
      .select('*')
      .neq('status', 'Archived')
      .is('embedding', null)
      .limit(limit);
    if (error) throw error;
    return (data || []).map(toApi);
  },

  // --- Public (careers page) — Active jobs only, safe fields ---------------
  toPublic(row) {
    const j = toApi(row);
    if (!j) return j;
    return {
      _id: j._id,
      title: j.title,
      department: j.department,
      description: j.description,
      requiredSkills: j.requiredSkills,
      preferredSkills: j.preferredSkills,
      experience: j.experience,
      salaryRange: j.salaryRange,
      employmentType: j.employmentType,
      location: j.location,
      screeningQuestions: j.screeningQuestions,
      mustHaves: publicMustHaves(j.interviewConfig.mustHaves),
      quiz: publicQuiz(j.quiz),
      createdAt: j.createdAt,
    };
  },

  async listPublic() {
    const { data, error } = await getClient()
      .from(TABLE)
      .select('*')
      .eq('status', 'Active')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return (data || []).map((r) => this.toPublic(r));
  },

  async findPublicById(id) {
    const { data, error } = await getClient()
      .from(TABLE)
      .select('*')
      .eq('id', id)
      .eq('status', 'Active')
      .maybeSingle();
    if (error) throw error;
    return data ? this.toPublic(data) : null;
  },
};

module.exports = JobRepo;
