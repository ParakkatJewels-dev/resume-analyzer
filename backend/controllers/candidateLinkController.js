// Private links for the last steps of hiring: choosing a time for a meeting, and
// answering a job offer. Staff create a link and share it themselves. An answer
// never moves anyone to another stage: staff are told and decide.
const crypto = require('crypto');
const { getClient } = require('../config/supabase');
const CandidateRepo = require('../models/candidateRepo');
const JobRepo = require('../models/jobRepo');
const AuditRepo = require('../models/auditRepo');
const NotificationRepo = require('../models/notificationRepo');
const { _appBaseUrl: appBaseUrl } = require('../services/leadIngestion');

const TABLE = 'candidate_links';
const DAY = 24 * 60 * 60 * 1000;
const fail = (status, message) => Object.assign(new Error(message), { status });
const handler = (fn) => async (req, res) => {
  try { res.json({ success: true, data: await fn(req) }); } catch (err) {
    if (!err.status) console.error('Candidate link error:', err.message);
    res.status(err.status || 500).json({ success: false, message: err.status ? err.message : 'Something went wrong. Please try again.' });
  }
};
const one = async (query) => { const { data, error } = await query; if (error) throw error; return data; };
const text = (value, max) => String(value || '').trim().slice(0, max);

const forStaff = (r) => ({
  _id: r.id, kind: r.kind, status: r.status === 'open' && new Date(r.expires_at) < new Date() ? 'expired' : r.status,
  details: r.details, chosenSlot: r.chosen_slot, answeredAt: r.answered_at, expiresAt: r.expires_at,
  url: r.status === 'open' ? `${appBaseUrl()}/reply/${r.token}` : null,
});

// GET /api/candidate-links?candidateId
exports.list = handler(async (req) => {
  const id = String(req.query.candidateId || '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw fail(400, 'Candidate not found.');
  return (await one(getClient().from(TABLE).select('*').eq('candidate_id', id).order('created_at', { ascending: false }).limit(20))).map(forStaff);
});

// POST /api/candidate-links   { candidateId, kind, ... }
exports.create = handler(async (req) => {
  const candidate = await CandidateRepo.findByIdApi(req.body.candidateId);
  if (!candidate || candidate.deletedAt) throw fail(404, 'Candidate not found.');
  const { kind } = req.body;
  let details;
  let expires = Date.now() + 7 * DAY;
  if (kind === 'meeting') {
    const slots = [...new Set((Array.isArray(req.body.slots) ? req.body.slots : []).map((s) => new Date(s)).filter((d) => d > new Date() && d - Date.now() < 90 * DAY).map((d) => d.toISOString()))].sort().slice(0, 20);
    if (!slots.length) throw fail(400, 'Add at least one time in the future.');
    details = { slots, stage: text(req.body.stage, 60) || 'HR Round', mode: req.body.mode === 'In person' ? 'In person' : 'Online', place: text(req.body.place, 300) };
    expires = Math.min(expires, new Date(slots.at(-1)).getTime());
  } else if (kind === 'offer') {
    const letter = text(req.body.letter, 8000);
    if (letter.length < 50) throw fail(400, 'Write the offer letter first.');
    details = { letter };
  } else throw fail(400, 'Choose a meeting or an offer.');
  const row = await one(getClient().from(TABLE).insert({
    candidate_id: candidate._id, job_id: candidate.jobId?._id || candidate.jobId, kind, details, status: 'open',
    token: crypto.randomBytes(24).toString('hex'), expires_at: new Date(expires).toISOString(), created_by: req.user.id,
  }).select('*').single());
  AuditRepo.log(req.user, `${kind}.link`, { entityType: 'candidate', entityId: candidate._id, summary: kind === 'offer' ? 'Created an offer letter link' : 'Created a link to choose a meeting time' });
  return forStaff(row);
});

// DELETE /api/candidate-links/:id: the link stops working; the record stays.
exports.cancel = handler(async (req) => {
  const row = await one(getClient().from(TABLE).update({ status: 'cancelled' }).eq('id', req.params.id).eq('status', 'open').select('*').maybeSingle());
  if (!row) throw fail(409, 'This link has already been answered or cancelled.');
  AuditRepo.log(req.user, `${row.kind}.cancel`, { entityType: 'candidate', entityId: row.candidate_id, summary: `Cancelled a ${row.kind} link` });
  return forStaff(row);
});

const find = async (req) => {
  const token = String(req.params.token || '');
  const row = /^[0-9a-f]{48}$/.test(token) && await one(getClient().from(TABLE).select('*').eq('token', token).maybeSingle());
  if (!row || row.status === 'cancelled' || await CandidateRepo.isDeleted(row.candidate_id)) throw fail(404, 'This link is not valid.');
  if (row.status === 'open' && new Date(row.expires_at) < new Date()) throw fail(410, 'This link has expired.');
  return row;
};
const takenSlots = async (jobId) => new Set((await one(getClient().from(TABLE).select('chosen_slot').eq('job_id', jobId).eq('kind', 'meeting').eq('status', 'accepted')))
  .map((r) => new Date(r.chosen_slot).toISOString()));

// GET /api/public/reply/:token
exports.getPublic = handler(async (req) => {
  const row = await find(req);
  const job = await JobRepo.findById(row.job_id);
  const open = row.status === 'open';
  const taken = open && row.kind === 'meeting' ? await takenSlots(row.job_id) : new Set();
  return {
    kind: row.kind, status: row.status, jobTitle: job?.title || 'the role', chosenSlot: row.chosen_slot, expiresAt: row.expires_at,
    ...(row.kind === 'offer' ? { letter: row.details.letter } : {
      mode: row.details.mode, place: row.status === 'accepted' ? row.details.place : '',
      slots: open ? row.details.slots.filter((s) => new Date(s) > new Date() && !taken.has(s)) : [],
    }),
  };
});

// POST /api/public/reply/:token   { slot } for a meeting, { accept, name } for an offer
exports.answer = handler(async (req) => {
  const row = await find(req);
  if (row.status !== 'open') throw fail(409, 'You have already answered.');
  const patch = { answered_at: new Date().toISOString() };
  if (row.kind === 'meeting') {
    if (!row.details.slots.includes(req.body.slot) || new Date(req.body.slot) < new Date()) throw fail(400, 'Please choose one of the times shown.');
    Object.assign(patch, { status: 'accepted', chosen_slot: req.body.slot });
  } else {
    if (typeof req.body.accept !== 'boolean') throw fail(400, 'Please accept or decline.');
    const name = text(req.body.name, 120);
    if (req.body.accept && name.length < 2) throw fail(400, 'Please type your full name to accept.');
    Object.assign(patch, { status: req.body.accept ? 'accepted' : 'declined', details: { ...row.details, signedName: name } });
  }
  // The database allows each time once per job, so two people cannot both get it.
  const { data, error } = await getClient().from(TABLE).update(patch).eq('id', row.id).eq('status', 'open').select('*').maybeSingle();
  if (error?.code === '23505') throw fail(409, 'Someone else has just taken this time. Please choose another.');
  if (error) throw error;
  if (!data) throw fail(409, 'You have already answered.');

  try {
    const candidate = await CandidateRepo.getRaw(row.candidate_id);
    if (row.kind === 'meeting') {
      const meeting = { _id: crypto.randomUUID(), stage: row.details.stage, scheduledAt: req.body.slot, mode: row.details.mode, locationOrLink: row.details.place, interviewer: '', notes: 'Chosen by the candidate', createdAt: patch.answered_at };
      await CandidateRepo.setInterviews(row.candidate_id, [...(candidate.interviews || []), meeting].sort((a, b) => new Date(a.scheduledAt) - new Date(b.scheduledAt)));
    }
    const what = row.kind === 'meeting' ? 'chose a meeting time' : `${req.body.accept ? 'accepted' : 'declined'} the job offer`;
    await Promise.all(['Admin', 'Recruiter'].map((targetRole) => NotificationRepo.create({
      title: row.kind === 'meeting' ? 'Meeting time chosen' : 'Answer to a job offer', senderName: 'Recruitment', targetType: 'role', targetRole,
      message: `${candidate?.name || 'A candidate'} ${what}. Open their profile to see it.`,
    })));
  } catch (err) { console.error('Answer saved, but staff were not told:', err.message); }
  return { status: data.status, chosenSlot: data.chosen_slot, place: row.kind === 'meeting' ? row.details.place : undefined };
});
