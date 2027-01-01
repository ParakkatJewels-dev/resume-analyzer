// Sheet lead import (.csv or .xlsx). Parses an uploaded leads sheet and mirrors
// the Meta-lead ingestion path: create a candidate per row (source 'Sheet', no
// résumé), then fire the same WhatsApp résumé-request. Rows that already carry a
// résumé link are stored for manual review (we can't safely fetch/parse an
// external URL — analysis only runs on résumés uploaded THROUGH the system).
//
// .xlsx is read by a small, dependency-free reader (utils/xlsxParser) rather than
// SheetJS/exceljs, which ship with known advisories that would regress the audit.

const crypto = require('crypto');
const CandidateRepo = require('../models/candidateRepo');
const JobRepo = require('../models/jobRepo');
const AuditRepo = require('../models/auditRepo');
const GoogleSheets = require('./googleSheetsService');
const WhatsApp = require('./whatsappService');
const ContactGuard = require('./contactGuard');
const LeadIngestion = require('./leadIngestion');
const { parseXlsx } = require('../utils/xlsxParser');

const MAX_ROWS = 20000;
// A live sync messages at most this many people per run, so one huge paste into
// the sheet can't hold up the worker. The rest stay on the Leads page.
const MAX_SYNC_MESSAGES = 100;

// RFC-4180-ish CSV parser: handles quoted fields, embedded commas/newlines, and
// "" escapes, with CRLF or LF line endings. Returns an array of string arrays.
function parseCsv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // strip BOM
  const rows = [];
  let field = '';
  let row = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } // escaped quote
        else inQuotes = false;
      } else field += c;
      continue;
    }
    if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\r') { /* ignore; \n ends the row */ }
    else if (c === '\n') { row.push(field); rows.push(row); field = ''; row = []; }
    else field += c;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

// Header synonyms → our canonical field. Matched case/space-insensitively.
const FIELD_SYNONYMS = {
  sourceId: ['id', 'leadid', 'leadgenid', 'responseid', 'submissionid', 'entryid', 'recordid'],
  name: ['name', 'fullname', 'candidate', 'candidatename', 'applicant', 'applicantname'],
  email: ['email', 'emailaddress', 'e-mail', 'mail'],
  phone: ['phone', 'phonenumber', 'mobile', 'mobilenumber', 'whatsapp', 'whatsappnumber', 'contact', 'contactnumber', 'tel', 'telephone'],
  resumeUrl: ['resume', 'resumeurl', 'cv', 'cvurl', 'resumelink', 'cvlink'],
  location: ['place', 'location', 'city', 'currentlocation', 'address', 'district'],
  salary: ['salary', 'salaryexpectation', 'expectedsalary', 'ctc', 'expectedctc'],
};

// Meta writes phone numbers into sheets as "p:+9198…". Bare 10-digit Indian
// mobiles get the country code WhatsApp needs; anything else is left alone.
const cleanPhone = (value) => {
  const phone = String(value || '').trim().replace(/^p:/i, '');
  const digits = phone.replace(/\D/g, '');
  return /^[6-9]\d{9}$/.test(digits) && !phone.startsWith('+') ? `+91${digits}` : phone;
};

const rowKey = (identity) => crypto.createHash('sha256').update(identity).digest('hex');

const squash = (h) => String(h || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');

// Map header cells → { field: columnIndex } using the synonym table.
function mapHeaders(headerRow) {
  const map = {};
  headerRow.forEach((h, idx) => {
    const key = squash(h);
    for (const [field, syns] of Object.entries(FIELD_SYNONYMS)) {
      if (map[field] === undefined && syns.includes(key)) map[field] = idx;
    }
  });
  return map;
}

const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '').trim());
const isHttpUrl = (s) => /^https?:\/\/\S+$/i.test(String(s || '').trim());

/**
 * Import leads from a .csv/.xlsx buffer into the chosen `job`. Identity is email
 * OR phone — a phone-only lead sheet (the common Meta-ad case) is fine. EVERY row
 * lands in `job` (no role-based routing). Dedups in one pass and bulk-inserts, so
 * a large sheet imports fast. Never throws on a bad row — issues are
 * counted/reported. Returns a summary.
 */
async function importCsvLeads(settings, job, buffer, actor = null) {
  const summary = emptySummary();

  let table;
  try {
    // .xlsx is a ZIP archive ('PK'); anything else we treat as CSV text.
    const isZip = buffer.length > 3 && buffer[0] === 0x50 && buffer[1] === 0x4b;
    table = isZip ? parseXlsx(buffer) : parseCsv(buffer.toString('utf8'));
  } catch (e) {
    summary.errors.push(`Could not read the sheet (${e.message}). Re-save it as .xlsx or .csv and try again.`);
    return summary;
  }
  // Uploading the very same file again adds nothing. A different file is a new
  // source, so its rows are kept and compared, never assumed to be repeats.
  const sourceKey = `file:${crypto.createHash('sha256').update(buffer).digest('hex')}`;
  return importTable(settings, job, table, { actor, summary, sourceKey });
}

const emptySummary = () => ({
  totalRows: 0, created: 0, duplicates: 0, held: 0,
  withResume: 0, whatsappSent: 0, whatsappSkipped: 0, errors: [],
});

/**
 * Import already-parsed rows (header first). With `live`, rows seen by an
 * earlier sync are skipped even if that lead has since been deleted. `notify`
 * controls whether new leads are messaged on WhatsApp.
 */
async function importTable(settings, job, table, { actor = null, summary = emptySummary(), live = false, sourceKey = '', notify = true, stopAt = Infinity } = {}) {
  table = table.filter((r) => r.some((c) => String(c).trim() !== ''));
  if (!table.length) { summary.errors.push('The file is empty.'); return summary; }

  const cols = mapHeaders(table[0]);
  if (cols.email === undefined && cols.phone === undefined) {
    summary.errors.push('No "Email" or "Phone" column found. Include a header row with at least Name and Phone (Email is optional).');
    return summary;
  }

  const dataRows = table.slice(1);
  if (dataRows.length > MAX_ROWS) {
    summary.errors.push(`Only the first ${MAX_ROWS} rows were imported (${dataRows.length} found).`);
  }
  const cell = (row, field) => (cols[field] !== undefined ? String(row[cols[field]] || '').trim() : '');

  // Which source record each row is. The sheet's own ID column is best; Meta's
  // "l:123…" IDs are unique everywhere and match leads that arrive by polling.
  // Without an ID, identical rows are told apart by counting them, so re-reading
  // an unchanged sheet adds nothing and two people with the same details stay two.
  // A repeated ID with different details may be another person: kept and held.
  const counts = new Map();
  const byId = new Map();
  const rows = dataRows.slice(0, MAX_ROWS).map((row) => {
    const sourceId = cell(row, 'sourceId');
    let metaId = /^l:\d+$/i.test(sourceId) ? sourceId.slice(2) : null;
    const email = cell(row, 'email').toLowerCase();
    const person = {
      name: cell(row, 'name'), email: isEmail(email) ? email : '', phone: cleanPhone(cell(row, 'phone')),
      resumeUrl: cell(row, 'resumeUrl'), location: cell(row, 'location'), salary: cell(row, 'salary'),
    };
    const content = JSON.stringify(person);
    let identity = metaId ? `meta|${metaId}` : sourceId && `id|${sourceKey}|${sourceId}`;
    let repeatedId = false;
    if (identity) {
      if (!byId.has(identity)) byId.set(identity, content);
      else if (byId.get(identity) !== content) { identity += `|${content}`; repeatedId = true; metaId = null; }
    } else {
      counts.set(content, (counts.get(content) || 0) + 1);
      identity = `row|${sourceKey}|${content}|${counts.get(content)}`;
    }
    const key = rowKey(identity);
    // Stored with the lead, where the database keeps it unique.
    return { ...person, recordId: metaId || `sheet:${job._id}:${key}`, key, repeatedId };
  });
  summary.totalRows = rows.length;

  let fresh;
  let reasons;
  try {
    const handled = live ? await JobRepo.seenSheetRows(job._id, [...new Set(rows.map((r) => r.key))]) : new Set();
    const known = await CandidateRepo.knownLeadMetaIds([...new Set(rows.filter((r) => !handled.has(r.key)).map((r) => r.recordId))]);
    const seen = new Set();
    fresh = rows.filter((r) => {
      if (handled.has(r.key) || seen.has(r.key) || known.has(r.recordId)) return false;
      return seen.add(r.key);
    });
    summary.duplicates = rows.length - fresh.length;
    reasons = (await ContactGuard.review(fresh)).map((reason, i) => reason || (fresh[i].repeatedId ? 'repeated_id' : ''));
  } catch (e) {
    // Without these checks we could message the wrong person, so import nothing.
    summary.errors.push(`Could not check for existing applicants (${e.message}). Nothing was imported; please try again.`);
    return summary;
  }

  const held = new Set(); // upload tokens of records a recruiter must check first
  const toCreate = fresh.map((r, i) => {
    const hasResume = isHttpUrl(r.resumeUrl);
    if (hasResume) summary.withResume += 1;
    const resumeUploadToken = crypto.randomBytes(24).toString('hex');
    if (reasons[i]) { summary.held += 1; held.add(resumeUploadToken); }
    return {
      name: r.name || ContactGuard.PLACEHOLDER_NAME,
      email: r.email, // '' when phone-only (column is not-null but allows empty)
      phone: r.phone,
      currentLocation: r.location || undefined,
      salaryExpectation: r.salary || undefined,
      resumeUrl: hasResume ? r.resumeUrl : null,
      jobId: job._id,
      status: 'Applied',
      source: 'Sheet',
      analysisStatus: 'completed', // a résumé must arrive via WhatsApp/upload to be scored
      consentAt: null, // a sheet row is not proof of consent
      resumeUploadToken,
      leadMetaId: r.recordId,
      aiAnalysis: {},
      notes: ContactGuard.noteFor(reasons[i]),
      contactHold: reasons[i],
    };
  });

  // Bulk-insert in chunks (fast even for thousands of rows).
  const created = [];
  for (let i = 0; i < toCreate.length; i += 500) {
    try {
      const rows = await CandidateRepo.createMany(toCreate.slice(i, i + 500));
      created.push(...rows);
      summary.created += rows.length;
    } catch (e) {
      summary.errors.push(`A batch of rows failed to import: ${e.message}`);
    }
  }

  // Remember the rows only when every batch was stored, so failures are retried.
  if (live && !summary.errors.some((e) => e.startsWith('A batch'))) {
    await JobRepo.markSheetRows(job._id, [...new Set(rows.map((r) => r.key))]);
  }

  // Ask each new lead (without a résumé) for one over WhatsApp — self-disables
  // when WhatsApp isn't configured, so this is a fast no-op until it's set up.
  const appBaseUrl = LeadIngestion._appBaseUrl();
  const canSend = notify && WhatsApp.isConfigured(settings);
  for (const c of created) {
    if (c.resumeUrl || !c.phone || !canSend || held.has(c.resumeUploadToken) || (live && (summary.whatsappSent >= MAX_SYNC_MESSAGES || Date.now() >= stopAt))) { summary.whatsappSkipped += 1; continue; }
    // Again, now that it is stored: another import may have added the same contact.
    if (!(await ContactGuard.clearToSend(c))) { summary.held += 1; summary.whatsappSkipped += 1; continue; }
    const wa = await WhatsApp.sendResumeRequest(settings, {
      toPhone: c.phone, name: c.name, jobTitle: job.title,
      uploadUrl: `${appBaseUrl}/u/${c.resumeUploadToken}`,
    });
    if (wa.sent) { summary.whatsappSent += 1; await CandidateRepo.markResumeRequested(c._id).catch(() => {}); }
    else summary.whatsappSkipped += 1;
  }

  if (live && !summary.created) return summary; // a quiet poll is not worth an audit entry
  AuditRepo.log(actor, 'lead.import_sheet', {
    entityType: 'job', entityId: job._id,
    summary: `Sheet import → "${job.title}": ${summary.created} new, ${summary.duplicates} dup, ${summary.whatsappSent} WhatsApp`,
    meta: summary,
  });

  return summary;
}

// Pull new rows from a job's linked Google Sheet. The first sync only imports:
// messaging everyone already in an old sheet must be a deliberate choice, made
// from the Leads page. Later syncs message each new lead straight away.
// Returns null when another run is already reading this sheet. No message is sent
// after `stopAt`; those leads are counted as not messaged in the job's status.
async function syncGoogleSheet(settings, { _id }, { stopAt } = {}) {
  const claim = await JobRepo.claimGoogleSheet(_id);
  if (!claim) return null;
  const { job, lock } = claim;
  const firstSync = !job.googleSheetSyncedAt;
  try {
    const table = await GoogleSheets.readSheet(settings, job.googleSheetId, job.googleSheetGid);
    const summary = await importTable(settings, job, table, { live: true, sourceKey: `${job.googleSheetId}:${job.googleSheetGid || ''}`, notify: !firstSync, stopAt });
    if (summary.errors.length) throw new Error(summary.errors[0]);
    if (summary.created || firstSync) {
      const unsent = summary.created - summary.whatsappSent - summary.withResume;
      await JobRepo.finishGoogleSheet(job._id, lock, {
        syncedAt: new Date().toISOString(),
        status: `OK: ${summary.created} new lead(s), ${summary.whatsappSent} WhatsApp message(s) sent.${unsent > 0 ? ` ${unsent} not messaged; send requests from the Leads page.` : ''}${summary.held ? ` ${summary.held} held for review: shared, conflicting or missing contact details.` : ''}`,
      });
    } else {
      await JobRepo.finishGoogleSheet(job._id, lock, { syncedAt: new Date().toISOString(), status: job.googleSheetStatus?.startsWith('OK') ? job.googleSheetStatus : 'OK: no new leads.' });
    }
    return summary;
  } catch (err) {
    await JobRepo.finishGoogleSheet(job._id, lock, { status: `Error: ${err.message}` });
    throw err;
  }
}

module.exports = { importTable, syncGoogleSheet, cleanPhone, importCsvLeads, parseCsv, mapHeaders, _squash: squash };
