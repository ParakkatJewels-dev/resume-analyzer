// Meta Lead Ads → candidate ingestion.
//
// For each job mapped to a Meta lead form, pull new leads (since the job's
// per-form cursor), create a candidate per lead (mirroring the manual-add path:
// no résumé yet, source 'Lead', analysis 'completed'), send the résumé-request
// WhatsApp message, and advance the cursor. Idempotent by Meta's own lead id.
// Every lead is kept: one that shares a phone or email with someone else, or has
// no name, is stored with a note for a recruiter and is not messaged.

const crypto = require('crypto');
const CandidateRepo = require('../models/candidateRepo');
const JobRepo = require('../models/jobRepo');
const SettingsRepo = require('../models/settingsRepo');
const AuditRepo = require('../models/auditRepo');
const MetaLeads = require('./metaLeadsService');
const WhatsApp = require('./whatsappService');
const ContactGuard = require('./contactGuard');

const appBaseUrl = () => {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, '');
  if (process.env.CLIENT_URL) return process.env.CLIENT_URL.split(',')[0].trim().replace(/\/$/, '');
  return 'http://localhost:5173';
};

const toUnix = (iso) => (iso ? Math.floor(new Date(iso).getTime() / 1000) : null);
const maxIso = (a, b) => {
  if (!a) return b;
  if (!b) return a;
  return new Date(a).getTime() >= new Date(b).getTime() ? a : b;
};

// Ingest one mapped job's new leads. Returns { created, skipped, whatsapp, newCursor, error? }.
async function ingestForJob(settings, job) {
  const result = { jobId: job._id, title: job.title, created: 0, skipped: 0, held: 0, whatsapp: 0, newCursor: job.metaLeadCursor || null };
  let leads;
  try {
    leads = await MetaLeads.fetchLeadsSince(settings, job.metaFormId, toUnix(job.metaLeadCursor));
  } catch (err) {
    result.error = err.message;
    return result; // leave the cursor untouched so we retry next poll
  }

  // Oldest → newest so the cursor advances monotonically even if we stop early.
  leads.sort((a, b) => new Date(a.created_time || 0) - new Date(b.created_time || 0));

  // Work out who is new and who needs a person's check before storing anything.
  // If that can't be checked, stop: the cursor stays put and the next poll retries.
  const cursor = leads.reduce((max, raw) => maxIso(max, raw.created_time), result.newCursor);
  let fresh;
  let reasons;
  try {
    const mapped = leads.map((raw) => {
      const lead = MetaLeads.mapLeadToCandidate(raw);
      // Meta always sends an id. Without one, the record's own content stands in.
      return { ...lead, leadMetaId: lead.leadMetaId || `content:${crypto.createHash('sha256').update(JSON.stringify(raw)).digest('hex')}` };
    });
    const known = await CandidateRepo.knownLeadMetaIds(mapped.map((l) => l.leadMetaId));
    fresh = mapped.filter((l) => !known.has(l.leadMetaId) && known.add(l.leadMetaId));
    result.skipped += mapped.length - fresh.length;
    reasons = await ContactGuard.review(fresh);
  } catch (err) {
    result.error = `Could not check for existing applicants: ${err.message}`;
    return result;
  }

  for (const [i, lead] of fresh.entries()) {
    const reason = reasons[i];
    const token = crypto.randomBytes(24).toString('hex');
    let candidate;
    try {
      candidate = await CandidateRepo.create({
        name: lead.name || ContactGuard.PLACEHOLDER_NAME,
        email: lead.email,
        phone: lead.phone || '',
        resumeUrl: null,                 // no résumé yet — requested via WhatsApp
        jobId: job._id,
        status: 'Applied',
        source: 'Lead',
        screeningAnswers: lead.screeningAnswers,
        analysisStatus: 'completed',     // nothing to analyze until a résumé arrives
        consentAt: null, // not verified: recorded when they upload a résumé or start an interview
        leadMetaId: lead.leadMetaId,
        resumeUploadToken: token,
        aiAnalysis: {},
        notes: ContactGuard.noteFor(reason),
        contactHold: reason,
      });
    } catch (createErr) {
      if (createErr.code === '23505') { result.skipped += 1; continue; } // another run stored this same lead
      console.error('[lead] create failed:', createErr.message);
      result.error = `A lead could not be saved: ${createErr.message}`;
      return result; // retried on the next poll; the ones already saved are skipped
    }
    result.created += 1;
    AuditRepo.log(null, 'candidate.create_lead', {
      entityType: 'candidate', entityId: candidate._id,
      summary: `Meta lead → candidate ${candidate.name} for ${job.title}`,
    });

    // Ask for their résumé over WhatsApp (best-effort; self-disables if unconfigured).
    // Checked again now that it is stored: another import may have added the same contact.
    if (reason || !(await ContactGuard.clearToSend({ _id: candidate._id, name: lead.name, email: lead.email, phone: lead.phone }))) result.held += 1;
    else {
      const uploadUrl = `${appBaseUrl()}/u/${token}`;
      const wa = await WhatsApp.sendResumeRequest(settings, {
        toPhone: lead.phone, name: lead.name, jobTitle: job.title, uploadUrl,
      });
      if (wa.sent) {
        result.whatsapp += 1;
        await CandidateRepo.markResumeRequested(candidate._id).catch(() => {});
      }
    }
  }
  result.newCursor = cursor;
  return result;
}

// Sync every job with a mapped Meta form. Advances each job's cursor + the global
// display timestamp. Returns a summary. Never throws.
async function syncAll(settings) {
  const summary = { jobsSynced: 0, created: 0, skipped: 0, held: 0, whatsapp: 0, errors: [] };
  if (!MetaLeads.isConfigured(settings)) { summary.skipped = -1; summary.disabled = true; return summary; }

  let jobs = [];
  try {
    jobs = await JobRepo.listWithMetaForm();
  } catch (err) {
    summary.errors.push(err.message);
    return summary;
  }

  for (const job of jobs) {
    const r = await ingestForJob(settings, job);
    summary.jobsSynced += 1;
    summary.created += r.created;
    summary.skipped += r.skipped;
    summary.held += r.held;
    summary.whatsapp += r.whatsapp;
    if (r.error) summary.errors.push(`${job.title}: ${r.error}`);
    // Persist the advanced cursor only when we actually fetched cleanly.
    if (!r.error && r.newCursor && r.newCursor !== job.metaLeadCursor) {
      await JobRepo.setMetaCursor(job._id, r.newCursor).catch((e) => console.error('[lead] cursor save failed:', e.message));
    }
  }

  await SettingsRepo.update({ metaLastSyncedAt: new Date().toISOString() }).catch(() => {});
  return summary;
}

module.exports = { ingestForJob, syncAll, _appBaseUrl: appBaseUrl };
