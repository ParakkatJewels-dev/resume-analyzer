// "Delete this person" (GDPR erasure). Deletion can't be undone, so it covers only
// records proven to be the same person's: the one the recruiter opened, and any
// sent while signed in to the same portal account under the same name. A matching
// email proves nothing. Anything else is kept and reported, for a person to check.
const ApplicantRepo = require('../models/applicantRepo');
const CandidateRepo = require('../models/candidateRepo');
const ResumeFiles = require('./resumeFiles');
const { sameAccount } = require('./contactGuard');
const { isUnknown } = require('../utils/dbOutcome');

// Throws, with nothing deleted, when related records or files can't be checked.
// After that, every part that could not be finished is reported in the result.
async function erase({ candidateId = null, email, name, applicantId = null, linkedAt = null, accountChosen = false }) {
  const related = await CandidateRepo.listErasureCandidates({ candidateId, email, applicantId });
  const person = { name, applicantId, applicantLinkedAt: linkedAt };
  const mine = related.filter((r) => r._id === candidateId || sameAccount(person, r));
  const kept = related.filter((r) => !mine.includes(r));
  const account = applicantId ? await ApplicantRepo.findRawById(applicantId) : null;
  // Deleting an account unlinks every application still attached to it. So it
  // stays, even when the recruiter chose it, while one may be someone else's.
  const accountGoes = Boolean(account) && (accountChosen || Boolean(linkedAt)) && !kept.some((r) => r.applicantId === applicantId);
  await ResumeFiles.assertCheckable([...mine.map((r) => r.resumeUrl), ...(accountGoes ? [account.resume_url] : [])]);

  let removed = [];
  let deleted;
  try {
    removed = await CandidateRepo.hardDeleteByIds(mine.map((r) => r._id));
    deleted = removed.length;
  } catch (err) {
    if (!isUnknown(err)) throw err; // refused: nothing was deleted
    console.error('Erasure: delete outcome unknown:', err.message);
    deleted = null;
  }
  // When unknown, every file is offered: the database keeps any still in use.
  const urls = (deleted === null ? mine : removed).map((r) => r.resumeUrl);
  let accountState = account ? 'kept' : 'none';
  if (accountGoes && deleted !== null) {
    try {
      // Checked again inside the delete: an application may have arrived since.
      const gone = await ApplicantRepo.deleteAccount(applicantId);
      if (gone.status === 'deleted') urls.push(gone.resumeUrl);
      accountState = gone.status === 'linked' ? 'kept' : 'deleted';
    } catch (err) {
      console.error('Erasure: account delete failed:', err.message);
      accountState = 'failed';
    }
  }
  const files = await ResumeFiles.removeUnused(urls);
  const keptCount = await recount({ email, applicantId }, kept, mine);
  return {
    deleted, missed: deleted === null ? 0 : mine.length - deleted, kept: keptCount, account: accountState, files,
    complete: deleted === mine.length && keptCount === 0 && ['none', 'deleted'].includes(accountState) && !files.failed.length && !files.inUse,
  };
}

// The number kept, or null (unknown) if records came or went meanwhile, or can't
// be read again. Never a guess presented as a count.
async function recount(who, kept, mine) {
  try {
    const gone = new Set(mine.map((r) => r._id));
    const now = (await CandidateRepo.listErasureCandidates(who)).map((r) => r._id).filter((id) => !gone.has(id));
    const before = new Set(kept.map((r) => r._id));
    return now.length === before.size && now.every((id) => before.has(id)) ? before.size : null;
  } catch (err) {
    console.error('Erasure: kept records could not be recounted:', err.message);
    return null;
  }
}

function describe({ deleted, missed, kept, account, files, complete }) {
  const parts = [deleted === null
    ? 'The connection failed, so it is unknown whether the application(s) were deleted. Refresh and check.'
    : `Deleted ${deleted} application(s)${account === 'deleted' ? ' and the portal account' : ''}.`];
  if (!complete) parts.push('NOT COMPLETE:');
  if (missed) parts.push(`${missed} application(s) had already gone or were not deleted.`);
  if (kept === null) parts.push('Other records with the same email or account changed or could not be counted, so how many remain is unknown. Search for them and check each one.');
  else if (kept) parts.push(`${kept} other record(s) with the same email or account were kept, because they may belong to someone else. Check each one and delete it separately if needed.`);
  if (account === 'kept') parts.push('The portal account was kept, because other applications are linked to it or it is not proven to be only this person’s.');
  if (account === 'failed') parts.push('The portal account could not be deleted, or the result is unknown. Check it and try again.');
  parts.push(ResumeFiles.describeKept(files));
  return parts.filter(Boolean).join(' ');
}

module.exports = { erase, describe };
