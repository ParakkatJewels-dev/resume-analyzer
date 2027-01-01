// Automatic deletion of old records (Settings → Data Retention) and of old Trash.
// Anything still waiting for a person is kept, however old: a held file, or a
// record whose owner is unclear. A recruiter's check, or deleting it by hand, ends that.
const CandidateRepo = require('../models/candidateRepo');
const ContactGuard = require('./contactGuard');
const ResumeFiles = require('./resumeFiles');

const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH = 100;
const daysAgo = (days) => new Date(Date.now() - days * DAY_MS).toISOString();

// `due` is { createdBefore } or { trashedBefore }. Throws, having deleted nothing
// more, when records can't be read or compared.
async function purge(due) {
  const rows = await CandidateRepo.listPastRetention(due);
  const reasons = await ContactGuard.review(rows);
  const clear = [];
  const result = { deleted: 0, held: 0, unknown: 0, files: [] };
  for (const [i, r] of rows.entries()) {
    // A missing name or phone is only unclear on an imported lead.
    const minor = ['no_name', 'no_phone'].includes(reasons[i]) && !['Lead', 'Sheet'].includes(r.source);
    const reason = r.contactHold || (r.contactCheckedAt || minor ? '' : reasons[i]);
    if (!r.fileHeld && !reason) { clear.push(r._id); continue; }
    result.held += 1;
    // Saved, so it shows up in the list of records to review.
    if (reason && !r.contactHold) await CandidateRepo.setContactHold(r._id, reason);
  }
  for (let i = 0; i < clear.length; i += BATCH) {
    const ids = clear.slice(i, i + BATCH);
    let removed;
    try {
      removed = await CandidateRepo.purge(ids, due);
    } catch (err) {
      console.error('[retention] a batch failed, result unknown:', err.message);
      result.unknown = clear.length - i; // stop here; the next run looks again
      break;
    }
    result.deleted += removed.length;
    const { failed } = await ResumeFiles.removeUnused(removed.map((r) => r.resumeUrl));
    result.files.push(...failed);
  }
  return result;
}

const report = (what, r) => {
  if (r.deleted || r.held || r.unknown) console.log(`[retention] ${what}: ${r.deleted} deleted, ${r.held} kept for a person to check${r.unknown ? `, result unknown for up to ${r.unknown}` : ''}`);
  if (r.files.length) console.error('[retention] résumé files that may still be in storage:', r.files.join(', '));
};

async function run(retentionDays) {
  if (retentionDays > 0) report(`older than ${retentionDays} days`, await purge({ createdBefore: daysAgo(retentionDays) }));
  report('in Trash over 30 days', await purge({ trashedBefore: daysAgo(30) }));
  await CandidateRepo.clearOldDailyCounts(daysAgo(2).slice(0, 10));
}

module.exports = { run, purge };
