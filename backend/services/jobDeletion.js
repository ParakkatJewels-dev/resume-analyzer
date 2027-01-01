// Deletes a job with every application in it, then their résumé files. The database
// hands back exactly what it deleted, so every file is either removed or reported.
const JobRepo = require('../models/jobRepo');
const ResumeFiles = require('./resumeFiles');

// Returns null when there is no such job. Throws when the deletion was refused or
// its result is unknown (see utils/dbOutcome.js); no file is touched then.
async function remove(id) {
  // A harmless question first: if files can't be accounted for, delete nothing.
  try {
    await ResumeFiles.assertCheckable(['/uploads/check']);
  } catch (err) {
    throw Object.assign(new Error(`Files can't be checked: ${err.message}`), { code: 'NOT_STARTED' });
  }
  const gone = await JobRepo.removeWithCandidates(id);
  if (!gone) return null;
  const files = await ResumeFiles.removeUnused(gone.resumeUrls);
  return { candidates: gone.candidates, files, complete: !files.inUse && !files.failed.length };
}

const describe = ({ candidates, files, complete }) =>
  [`Deleted the job and ${candidates} application(s).`, !complete && 'NOT COMPLETE:', ResumeFiles.describeKept(files)].filter(Boolean).join(' ');

module.exports = { remove, describe };
