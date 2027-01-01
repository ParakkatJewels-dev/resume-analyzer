const crypto = require('crypto');

// Recognises the same form being sent twice (a lost reply, a double click). The
// browser makes a random ID when the form opens; only it knows that ID. Both the
// ID and everything sent must match, so two people are never taken for one, even
// on a shared computer. Without an ID, every submission is a new record.
// Stored in candidates.lead_meta_id, where the database keeps it unique.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function submissionKey(form, sender, body, file) {
  if (typeof body?.submissionId !== 'string' || !UUID.test(body.submissionId)) return null;
  const fields = Object.keys(body).sort().map((k) => [k, body[k]]);
  const fileHash = file?.buffer ? crypto.createHash('sha256').update(file.buffer).digest('hex') : null;
  return `${form}:${crypto.createHash('sha256').update(JSON.stringify([sender || null, fields, fileHash])).digest('hex')}`;
}

module.exports = submissionKey;
