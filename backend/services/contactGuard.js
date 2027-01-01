// Decides whether a record may be messaged automatically. Phone numbers and email
// addresses can be shared, reassigned or mistyped, and names are not unique, so
// even all three together do not prove that two records are one person. Anything
// unclear is kept and held for a recruiter; nothing here links, merges, rejects
// or removes a record.
const CandidateRepo = require('../models/candidateRepo');

const PLACEHOLDER_NAME = 'Lead (name pending)';
const REASONS = {
  no_name: 'The name is missing.',
  no_phone: 'There is no usable phone number.',
  shared_phone: 'This phone number is also on another record.',
  shared_email: 'This email is also on another record.',
  repeated_id: 'Another row in the sheet has the same ID but different details.',
  repeat_account: 'The same portal account already applied to this job. It may be a repeat, or someone else using that account.',
  unchecked: 'Its contact details could not be compared with other records.',
};

// Last ten digits, so +91 98… and 098… compare as the same number.
const phoneKey = (phone) => {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 8 ? digits.slice(-10) : '';
};
const emailKey = (email) => String(email || '').trim().toLowerCase();
const nameKey = (name) => (name === PLACEHOLDER_NAME ? '' : String(name || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim());

// The one exemption: both applications were sent while signed in to the same
// portal account, under the same name. The stamp is set only by that sign-in, so
// older or inferred links don't count; and because one account can be used by
// several people, a missing or different name doesn't either.
const sameAccount = (a, b) => Boolean(a.applicantId && a.applicantLinkedAt && b.applicantLinkedAt)
  && a.applicantId === b.applicantId && nameKey(a.name) !== '' && nameKey(a.name) === nameKey(b.name);

/**
 * @param {{ _id?: string, name: string, email: string, phone: string }[]} people
 * @returns {Promise<string[]>} a REASONS key for each person, or '' when no conflict
 * was found at that moment. '' never proves the contact is theirs or nobody else's.
 * Compares them with each other and with every stored record, for any job.
 * Throws when stored records can't be read: callers must then send nothing.
 */
async function review(people) {
  const { reasons, own } = await compare(people);
  // A hold stays until a recruiter clears it, even if the clash has since gone.
  return people.map((p, i) => (reasons[i] === 'shared_email' ? reasons[i] : own.get(p._id)?.contactHold || reasons[i]));
}

async function compare(people) {
  if (!people.length) return { reasons: [], own: new Map() };
  const stored = await CandidateRepo.listByContact({
    phoneKeys: [...new Set(people.map((p) => phoneKey(p.phone)).filter(Boolean))],
    emails: [...new Set(people.map((p) => emailKey(p.email)).filter(Boolean))],
  });
  const own = new Map(stored.map((r) => [r._id, r]));
  // Account links are read from the database, never taken from the caller.
  const list = people.map((p) => ({ ...p, applicantId: own.get(p._id)?.applicantId, applicantLinkedAt: own.get(p._id)?.applicantLinkedAt }));
  const ids = new Set(people.map((p) => p._id).filter(Boolean));
  const byPhone = new Map();
  const byEmail = new Map();
  const add = (map, key, value) => key && (map.get(key)?.push(value) || map.set(key, [value]));
  for (const p of [...list, ...stored.filter((r) => !ids.has(r._id))]) {
    add(byPhone, phoneKey(p.phone), p);
    add(byEmail, emailKey(p.email), p);
  }
  const reasons = list.map((p) => {
    const isOther = (other) => other !== p && !sameAccount(p, other);
    if ((byEmail.get(emailKey(p.email)) || []).some(isOther)) return 'shared_email';
    if ((byPhone.get(phoneKey(p.phone)) || []).some(isOther)) return 'shared_phone';
    if (!nameKey(p.name)) return 'no_name';
    return phoneKey(p.phone) ? '' : 'no_phone';
  });
  return { reasons, own };
}

// The last check before an automatic message, as close to the send as possible.
// A record saved after this answer can't stop the message already on its way.
async function clearToSend(person) {
  let reason;
  try {
    [reason] = await review([person]);
  } catch (err) {
    console.error('Not sent, contact check failed:', err.message);
    reason = 'unchecked';
  }
  if (reason) await CandidateRepo.setContactHold(person._id, reason).catch((e) => console.error('Hold not saved:', e.message));
  return !reason;
}

// For an application or a manual add, saved with contactHold 'unchecked'. Compares
// it with the other records now that it is stored, then records what was found, or
// releases it. If anything fails it simply stays held.
async function settleHold(candidate) {
  let reason;
  try {
    const { reasons: [found], own } = await compare([candidate]);
    const account = own.get(candidate._id)?.applicantId; // as stored
    reason = ['shared_email', 'shared_phone'].includes(found) ? found : ''; // a missing phone is fine here
    const job = candidate.jobId?._id || candidate.jobId;
    if (!reason && account && await CandidateRepo.countAccountApplications(job, account, candidate._id)) reason = 'repeat_account';
  } catch (err) {
    console.error('Contact check failed:', err.message);
    reason = 'unchecked';
  }
  try {
    await CandidateRepo.setContactHold(candidate._id, reason, reason ? noteFor(reason) : undefined);
  } catch (err) {
    console.error('Hold not updated:', err.message);
    return reason || 'unchecked';
  }
  return reason;
}

// A recruiter note, so the reason is visible on the record itself.
const noteFor = (reason) => (reason ? [{
  _id: require('crypto').randomUUID(), author: { name: 'Import check', role: 'Automatic' }, createdAt: new Date().toISOString(),
  note: `${REASONS[reason]} Check who this is before contacting them. No automatic message was sent.`,
}] : []);

module.exports = { review, clearToSend, settleHold, sameAccount, noteFor, REASONS, PLACEHOLDER_NAME };
