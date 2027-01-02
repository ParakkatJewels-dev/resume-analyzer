// One WhatsApp reminder to people who have not sent a CV or not started their
// interview. Off until an admin switches it on, and then only for people first
// messaged after that, so switching it on never messages older applicants.
const { getClient } = require('../config/supabase');
const SettingsRepo = require('../models/settingsRepo');
const JobRepo = require('../models/jobRepo');
const WhatsApp = require('./whatsappService');
const ContactGuard = require('./contactGuard');
const Interviews = require('./videoInterviewService');
const { _appBaseUrl: appBaseUrl } = require('./leadIngestion');

const HOUR = 60 * 60 * 1000;
const BATCH = 20;
const STOP_AFTER_MS = 7 * 24 * HOUR; // no reminder about something older than a week
const CLOSED = ['Rejected', 'Hired'];

// 9 in the morning to 8 in the evening in India.
const isDaytime = (now) => { const h = new Date(now + 5.5 * HOUR).getUTCHours(); return h >= 9 && h < 20; };

const run = async (query) => { const { data, error } = await query; if (error) throw error; return data || []; };

// Marked before sending, and only if nobody else has: a crash or a second run can
// lose a reminder but never send two.
const claim = async (table, id, mark = 'reminded_at') => (await run(getClient().from(table)
  .update({ [mark]: new Date().toISOString() }).eq('id', id).is(mark, null).select('id'))).length > 0;

async function remindOnce({ now = Date.now() } = {}) {
  const settings = await SettingsRepo.get();
  const result = { cv: 0, interviews: 0 };
  if (!settings.remindersEnabledAt || !isDaytime(now)) return result;
  const from = new Date(Math.max(new Date(settings.remindersEnabledAt), now - STOP_AFTER_MS)).toISOString();
  const until = new Date(now - settings.reminderHours * HOUR).toISOString();
  if (from >= until) return result;

  const waiting = await run(getClient().from('candidates')
    .select('id, name, email, phone, job_id, status, withdrawn_at, contact_hold, resume_upload_token')
    .gte('resume_requested_at', from).lte('resume_requested_at', until)
    .is('reminded_at', null).is('resume_url', null).is('deleted_at', null).is('withdrawn_at', null)
    .not('resume_upload_token', 'is', null).order('resume_requested_at', { ascending: true }).limit(BATCH));
  const unstarted = await run(getClient().from('video_interviews').select('*')
    .eq('status', 'invited').gte('invited_at', from).lte('invited_at', until).gt('expires_at', new Date(now + HOUR).toISOString())
    .is('reminded_at', null).order('invited_at', { ascending: true }).limit(BATCH));

  const send = async (table, id, person, jobId, message) => {
    const job = await JobRepo.findById(jobId);
    if (!job || job.status !== 'Active' || person.contact_hold || CLOSED.includes(person.status)) return false;
    if (!(await claim(table, id))) return false;
    if (!(await ContactGuard.clearToSend({ _id: person.id, name: person.name, email: person.email, phone: person.phone }))) return false;
    return (await message(job)).sent;
  };
  for (const c of waiting) {
    const sent = await send('candidates', c.id, c, c.job_id, (job) => WhatsApp.sendResumeRequest(settings, {
      toPhone: c.phone, jobTitle: job.title, uploadUrl: `${appBaseUrl()}/u/${c.resume_upload_token}`,
    }));
    if (sent) result.cv += 1;
  }
  for (const row of unstarted) {
    const [c] = await run(getClient().from('candidates').select('id, name, email, phone, status, contact_hold')
      .eq('id', row.candidate_id).is('deleted_at', null).is('withdrawn_at', null));
    if (c && await send('video_interviews', row.id, c, row.job_id, (job) => WhatsApp.sendInterviewInvite(settings, {
      toPhone: c.phone, jobTitle: job.title, link: Interviews.linkFor(row),
    }))) result.interviews += 1;
  }
  return result;
}

// One thank-you to people who just answered every question of their interview. Off
// until its approved message is named in Settings. It says nothing about the result,
// and is not for someone whose time ran out. Only the last two hours count, so
// switching it on never messages people who finished earlier.
async function thankOnce({ now = Date.now() } = {}) {
  const settings = await SettingsRepo.get();
  const result = { thanked: 0 };
  if (!settings.whatsappThanksTemplateName) return result;
  const done = await run(getClient().from('video_interviews').select('id, candidate_id, job_id, questions, current_question')
    .in('status', ['submitted', 'completed', 'failed']).gte('submitted_at', new Date(now - 2 * HOUR).toISOString())
    .is('thanked_at', null).order('submitted_at', { ascending: true }).limit(BATCH));
  for (const row of done) {
    if (!row.questions?.length || row.current_question < row.questions.length) continue;
    const [c] = await run(getClient().from('candidates').select('id, name, email, phone, status, contact_hold')
      .eq('id', row.candidate_id).is('deleted_at', null).is('withdrawn_at', null));
    const job = c && await JobRepo.findById(row.job_id);
    if (!job || c.contact_hold || CLOSED.includes(c.status)) continue;
    if (!(await claim('video_interviews', row.id, 'thanked_at'))) continue;
    if (!(await ContactGuard.clearToSend({ _id: c.id, name: c.name, email: c.email, phone: c.phone }))) continue;
    if ((await WhatsApp.sendInterviewThanks(settings, { toPhone: c.phone, jobTitle: job.title })).sent) result.thanked += 1;
  }
  return result;
}

module.exports = { remindOnce, thankOnce, isDaytime };
