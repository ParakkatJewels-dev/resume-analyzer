const CandidateRepo = require('../models/candidateRepo');
const JobRepo = require('../models/jobRepo');
const SettingsRepo = require('../models/settingsRepo');
const ParserService = require('./parserService');
const AIService = require('./aiService');
const StorageService = require('./storageService');
const EmbeddingService = require('./embeddingService');
const MetaLeads = require('./metaLeadsService');
const LeadIngestion = require('./leadIngestion');
const ResumeValidator = require('./resumeValidator');
const SheetImport = require('./sheetImport');
const VideoInterviews = require('./videoInterviewService');
const VideoInterviewRepo = require('../models/videoInterviewRepo');

// In-process background worker that drains the résumé-analysis queue. Uploads
// enqueue a candidate with analysis_status='pending' and return instantly; this
// loop claims each pending candidate, downloads + parses the résumé, runs AI
// analysis, and stores the result — off the web request thread. On a single
// Render instance this keeps OCR/AI/rate-limit latency out of every upload.
let running = false;
let stopping = false;
const timers = new Map();
const active = new Set();
const IDLE_MS = 3000;
const STALE_MINUTES = 10;
let nextRecovery = Date.now() + STALE_MINUTES * 60000;

const resolveAiConfig = async () => {
  try {
    const s = await SettingsRepo.get();
    return { apiKey: s.aiApiKey, provider: s.aiProvider, model: s.aiModel };
  } catch (_) {
    return {};
  }
};

// Reconstruct a résumé-like text profile from a manual entry's stored structured
// fields, so the AI screener can produce a full report without a résumé document.
function buildManualProfileText(row) {
  const lines = [];
  if (row.name) lines.push(`Name: ${row.name}`);
  if (row.current_location) lines.push(`Location: ${row.current_location}`);
  const edu = Array.isArray(row.education) ? row.education : [];
  if (edu.length) {
    lines.push('\nEDUCATION');
    edu.forEach((e) => lines.push(`- ${[e.degree, e.school, e.endYear].filter(Boolean).join(', ')}`));
  }
  const exp = Array.isArray(row.experience) ? row.experience : [];
  if (exp.length) {
    lines.push('\nEXPERIENCE');
    exp.forEach((e) => {
      lines.push(`- ${[e.title, e.company, e.endDate].filter(Boolean).join(' | ')}`);
      if (e.description) lines.push(`  ${e.description}`);
    });
  }
  const proj = Array.isArray(row.projects) ? row.projects : [];
  if (proj.length) {
    lines.push('\nPROJECTS');
    proj.forEach((p) => {
      lines.push(`- ${p.title || 'Project'}`);
      if (p.description) lines.push(`  ${p.description}`);
    });
  }
  const skills = Array.isArray(row.skills) ? row.skills : [];
  if (skills.length) lines.push(`\nSKILLS: ${skills.join(', ')}`);
  return lines.join('\n').trim();
}

async function processOne(row) {
  const id = row.id;
  try {
    const job = await JobRepo.findById(row.job_id);
    if (!job) return CandidateRepo.failAnalysis(id, 'Job not found for analysis.');

    // MANUAL ENTRY (no résumé file): build a profile from the applicant's own
    // structured details and AI-screen THAT — keeping their entered fields
    // intact and tagging the report as coming from the form. If AI is
    // unavailable, finalize with the instant deterministic baseline it already
    // has (never leave it 'failed').
    if (!row.resume_url) {
      const cfg = await resolveAiConfig();
      const aiUsable = Boolean(cfg.apiKey && cfg.provider && cfg.provider !== 'mock');
      const profile = buildManualProfileText(row);
      if (!aiUsable || !profile.trim()) {
        await CandidateRepo.markCompleted(id);
        console.log('[worker] manual entry finalized without AI', id);
      } else if (await CandidateRepo.isDeleted(id)) {
        await CandidateRepo.revertToPending(id).catch(() => {});
        return;
      } else {
        try {
          const parsed = await AIService.analyzeResume(profile, job, cfg);
          await CandidateRepo.completeAnalysis(id, parsed, {
            preserveName: true, preserveEmail: true, preservePhone: Boolean(row.phone),
            preserveProfile: true, // keep the applicant's entered skills/edu/exp/projects
            analyzedFrom: 'form',  // report is from the entered details, not a résumé
          });
          console.log('[worker] AI-analyzed manual entry', id);
        } catch (aiErr) {
          // AI failed — keep the deterministic baseline rather than failing the row.
          console.error('[worker] manual AI failed, keeping baseline for', id, '-', aiErr.message);
          await CandidateRepo.markCompleted(id).catch(() => {});
        }
      }
    } else {
      const file = await StorageService.downloadResume(row.resume_url);
      const text = await ParserService.extractText(file.buffer, file.mimeType, file.originalName);
      if (!text || !text.replace(/\s/g, '').length) {
        return CandidateRepo.failAnalysis(id, 'Could not read any text from the résumé.');
      }

      // GATE 1: is this actually a résumé/CV? Reject non-résumés (ID cards, random
      // docs) WITHOUT spending an AI call. The applicant sees the reason in their
      // portal; recruiters see it flagged.
      const check = ResumeValidator.validate(text);
      if (!check.ok) {
        await CandidateRepo.rejectAsNonResume(id, check.reason, { rejectApplication: row.source === 'Application' });
        console.log('[worker] rejected non-résumé upload', id, '-', check.category);
        return;
      }

      // GATE 2: is the applicant reachable? If the form gave no usable contact
      // (recruiter uploads start with a placeholder) AND the résumé has no email
      // or phone, reject — there's no way to contact them. (Public applicants
      // always provide a form email, so this only affects contactless uploads.)
      if (!ResumeValidator.hasUsableContact(row.email, row.phone) && !ResumeValidator.hasContactInfo(text)) {
        await CandidateRepo.rejectAsNonResume(
          id,
          'No contact details found — the résumé has no email address or phone number, so the applicant cannot be reached.',
          { rejectApplication: row.source === 'Application' }
        );
        console.log('[worker] rejected: no contact details', id);
        return;
      }

      // A recruiter may have trashed this candidate during the (slow) download/OCR
      // above. Bail BEFORE the paid AI call so no credit/DB write is spent on a
      // deleted candidate. Release the claim so a later restore re-queues it.
      if (await CandidateRepo.isDeleted(id)) {
        console.log('[worker] candidate deleted mid-analysis — skipping AI for', id);
        await CandidateRepo.revertToPending(id).catch(() => {});
        return;
      }

      const parsed = await AIService.analyzeResume(text, job, await resolveAiConfig());
      // Applicants entered their own name/email/phone on the apply form — those are
      // authoritative and must NOT be overwritten by whatever the résumé parser
      // reads (a résumé can carry a different name). Manual recruiter uploads keep
      // the AI-filled identity (they start from placeholders).
      const isApplication = row.source === 'Application';
      await CandidateRepo.completeAnalysis(id, parsed, {
        preserveName: isApplication,
        preserveEmail: isApplication,
        preservePhone: isApplication && Boolean(row.phone),
        analyzedFrom: 'resume',
      });
      console.log('[worker] analyzed candidate', id);
    }

    // Good enough for the job's threshold? Queue the video interview. Never
    // allowed to fail the analysis that has just been stored.
    await VideoInterviews.autoInvite(id, job).catch((err) =>
      console.error('[worker] interview invite skipped for', id, '-', err.message));

    // Best-effort semantic embedding for cross-role matching. NEVER allowed to
    // fail the analysis: the candidate is already 'completed' above, and the
    // recommendation engine falls back to keyword matching without an embedding.
    try {
      const cand = await CandidateRepo.findByIdApi(id);
      const emb = cand && (await EmbeddingService.embedCandidate(cand));
      if (emb) await CandidateRepo.setEmbedding(id, emb.vector, emb.model);
    } catch (embErr) {
      console.error('[worker] embedding skipped for', id, '-', embErr.message);
    }
  } catch (err) {
    console.error('[worker] analysis failed for', id, '-', err.message);
    await CandidateRepo.failAnalysis(id, err.message || 'Analysis failed').catch(() => {});
  }
}

async function tick() {
  if (running || stopping) return;
  running = true;
  try {
    // Drain the queue one at a time (keeps memory/CPU bounded on small hosts).
    while (!stopping) {
      // A crash can leave a fresh claim. Reclaim it after the previous worker's
      // shutdown window, between jobs so this instance never resets its own claim.
      if (Date.now() >= nextRecovery) {
        nextRecovery = Date.now() + STALE_MINUTES * 60000;
        const count = await CandidateRepo.resetStaleProcessing(STALE_MINUTES);
        if (count) console.log('[worker] reclaimed', count, 'stale processing candidate(s)');
        if (stopping) break;
      }
      const claimed = await CandidateRepo.claimNextPending();
      if (!claimed) break;
      await processOne(claimed);
    }
  } catch (err) {
    console.error('[worker] tick error:', err.message);
  } finally {
    running = false;
    schedule(tick, IDLE_MS);
  }
}

// One bounded pass for a scheduled caller (Vercel Cron) in place of the
// always-on loop: reclaim abandoned claims, then analyse pending candidates one
// at a time until the queue is empty or the time budget is spent. Whatever is
// left stays 'pending' for the next run. The budget leaves headroom under the
// 300-second function limit for the job already in progress.
async function drainOnce({ budgetMs = 200000 } = {}) {
  const deadline = Date.now() + budgetMs;
  const reclaimed = await CandidateRepo.resetStaleProcessing(STALE_MINUTES);
  if (reclaimed) console.log('[worker] reclaimed', reclaimed, 'stale processing candidate(s)');
  let processed = 0;
  while (Date.now() < deadline) {
    const claimed = await CandidateRepo.claimNextPending();
    if (!claimed) break;
    await processOne(claimed);
    processed += 1;
  }
  return { reclaimed, processed };
}

function schedule(task, delay) {
  if (stopping) return;
  clearTimeout(timers.get(task));
  const timer = setTimeout(async () => {
    timers.delete(task);
    const work = task();
    active.add(work);
    try { await work; } finally { active.delete(work); }
  }, delay);
  timer.unref();
  timers.set(task, timer);
}

async function stop() {
  stopping = true;
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  await Promise.allSettled(active);
}

// --- GDPR data retention -----------------------------------------------------
// Periodically purge candidates older than the configured retention window
// (Settings → Data & Privacy). Off by default (retentionDays = 0). 'Hired'
// candidates are always kept. Résumé files are removed too.
const RETENTION_INTERVAL_MS = 6 * 60 * 60 * 1000; // every 6 hours

async function retentionOnce() {
  try {
    const s = await SettingsRepo.get();
    const days = s.retentionDays || 0;
    if (days > 0) {
      const removed = await CandidateRepo.purgeOlderThan(days);
      if (removed.length) {
        console.log(`[retention] purged ${removed.length} candidate(s) older than ${days} days`);
        for (const r of removed) await StorageService.deleteResume(r.resumeUrl).catch(() => {});
      }
    }

    // Auto-empty Trash: permanently purge candidates trashed > 30 days ago
    // (independent of the configurable retention window).
    const purgedTrash = await CandidateRepo.purgeTrashedOlderThan(30);
    if (purgedTrash.length) {
      console.log(`[retention] emptied ${purgedTrash.length} trashed candidate(s) older than 30 days`);
      for (const r of purgedTrash) await StorageService.deleteResume(r.resumeUrl).catch(() => {});
    }
  } catch (err) {
    console.error('[retention] failed:', err.message);
  }
}

async function runRetention() {
  try {
    await retentionOnce();
  } finally {
    schedule(runRetention, RETENTION_INTERVAL_MS);
  }
}

// --- Meta Lead Ads polling ---------------------------------------------------
// Periodically pull new leads from mapped Meta lead forms and ingest them as
// candidates (+ fire the résumé-request WhatsApp message). No-op until an admin
// configures the Meta token/page in Settings. Runs per-instance; if hosting ever
// scales past one instance, add a DB claim/lock to avoid double-polling.
const LEAD_POLL_INTERVAL_MS = 5 * 60 * 1000; // every 5 minutes
let lastPollConfigured;

async function leadPollingOnce() {
  try {
    const s = await SettingsRepo.get();
    if (!MetaLeads.isConfigured(s)) {
      if (lastPollConfigured !== false) console.log('[leads] Meta poll skipped because the page ID or access token is missing');
      lastPollConfigured = false;
      return;
    }
    const { jobsSynced, created, skipped, whatsapp, errors } = await LeadIngestion.syncAll(s);
    const counts = { jobsChecked: jobsSynced, leadsCreated: created, leadsSkipped: skipped, whatsappSent: whatsapp, errors: errors.length };
    if (errors.length) console.error('[leads] Meta poll finished with errors', counts);
    else if (!lastPollConfigured || created || skipped) console.log('[leads] Meta poll completed', counts);
    lastPollConfigured = true;
  } catch {
    console.error('[leads] Meta poll failed before a summary was available');
  }
}

async function runLeadPolling() {
  try {
    await leadPollingOnce();
  } finally {
    schedule(runLeadPolling, LEAD_POLL_INTERVAL_MS);
  }
}

// --- Google Sheet leads --------------------------------------------------------
const SHEET_POLL_INTERVAL_MS = 2 * 60 * 1000;

// One pass over the linked sheets. No sheet is started and no message is sent
// after `budgetMs`; the longest-waiting sheets go first next time.
async function sheetPollingOnce({ budgetMs = 200000 } = {}) {
  const stopAt = Date.now() + budgetMs;
  const totals = { sheets: 0, created: 0, failed: 0 };
  const settings = await SettingsRepo.get();
  if (!settings.googleServiceAccount) return totals;
  for (const job of await JobRepo.listWithGoogleSheet()) {
    if (stopping || Date.now() >= stopAt) break;
    try {
      const summary = await SheetImport.syncGoogleSheet(settings, job, { stopAt });
      if (!summary) continue; // another run has this sheet
      totals.sheets += 1;
      totals.created += summary.created;
      if (summary.created) console.log('[sheets] imported', { job: job._id, created: summary.created, whatsappSent: summary.whatsappSent });
    } catch (err) {
      totals.failed += 1;
      console.error('[sheets] sync failed for job', job._id, '-', err.message);
    }
  }
  return totals;
}

async function runSheetPolling() {
  try { await sheetPollingOnce(); }
  catch (err) { console.error('[sheets] poll failed:', err.message); }
  finally { schedule(runSheetPolling, SHEET_POLL_INTERVAL_MS); }
}

// --- Video interviews ----------------------------------------------------------
// Separate loops, so a long recording never delays résumé analysis or invites.
const INVITE_POLL_MS = 4000;
const SCORING_POLL_MS = 5000;
const SCORING_CONCURRENCY = Math.max(1, Math.min(8, parseInt(process.env.INTERVIEW_CONCURRENCY, 10) || 2));
const INTERVIEW_SWEEP_MS = 10 * 60 * 1000;

async function drainInterviews(status, handle, { stopAt = Infinity, hardStopAt } = {}) {
  const done = () => stopping || Date.now() >= stopAt;
  let handled = 0;
  while (!done()) {
    const row = await VideoInterviewRepo.claim(status);
    if (!row) break;
    await handle(row, { shouldStop: done, hardStopAt });
    handled += 1;
  }
  return handled;
}

const scoreInterviews = async (limits) => {
  const counts = await Promise.all(Array.from({ length: SCORING_CONCURRENCY }, () =>
    drainInterviews('submitted', VideoInterviews.handleEvaluation, limits)));
  return counts.reduce((a, b) => a + b, 0);
};

// One bounded pass for a scheduled caller, inside its 300-second limit. Invites
// stop early because a started one always runs to its end, so nobody is messaged
// twice. Scoring pauses between answers, and a stuck call is cut off at
// `hardStopMs`. Runs may overlap: every row is leased in the database.
async function interviewsOnce({ inviteMs = 60000, scoreMs = 150000, hardStopMs = 280000 } = {}) {
  const start = Date.now();
  const parts = await Promise.allSettled([
    drainInterviews('queued', VideoInterviews.handleInvite, { stopAt: start + inviteMs }),
    scoreInterviews({ stopAt: start + scoreMs, hardStopAt: start + hardStopMs }),
    VideoInterviews.sweep(),
  ]);
  const failed = parts.filter((p) => p.status === 'rejected');
  failed.forEach((p) => console.error('[interview] scheduled pass:', p.reason.message));
  if (failed.length) throw new Error('part of the interview pass failed');
  return { invites: parts[0].value, scored: parts[1].value };
}

async function runInvites() {
  try { await drainInterviews('queued', VideoInterviews.handleInvite); }
  catch (err) { console.error('[interview] invite loop:', err.message); }
  finally { schedule(runInvites, INVITE_POLL_MS); }
}

async function runScoring() {
  try { await scoreInterviews(); }
  catch (err) { console.error('[interview] scoring loop:', err.message); }
  finally { schedule(runScoring, SCORING_POLL_MS); }
}

async function runInterviewSweep() {
  try { await VideoInterviews.sweep(); }
  catch (err) { console.error('[interview] sweep:', err.message); }
  finally { schedule(runInterviewSweep, INTERVIEW_SWEEP_MS); }
}

async function start() {
  console.log('[worker] résumé-analysis worker started');
  schedule(tick, IDLE_MS);
  // Kick off the retention sweep shortly after boot, then every 6h.
  schedule(runRetention, 30000);
  // Kick off Meta lead polling shortly after boot, then every 5 min.
  schedule(runLeadPolling, 45000);
  schedule(runSheetPolling, 20000);
  schedule(runInvites, INVITE_POLL_MS);
  schedule(runScoring, SCORING_POLL_MS);
  schedule(runInterviewSweep, 60000);
}

module.exports = {
  start, stop, tick, runRetention, runLeadPolling,
  // One-pass versions for scheduled (cron) hosting.
  drainOnce, retentionOnce, leadPollingOnce, sheetPollingOnce, interviewsOnce,
};
