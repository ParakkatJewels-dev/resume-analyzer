const SettingsRepo = require('../models/settingsRepo');
const JobRepo = require('../models/jobRepo');
const AuditRepo = require('../models/auditRepo');
const MetaLeads = require('../services/metaLeadsService');
const WhatsApp = require('../services/whatsappService');
const LeadIngestion = require('../services/leadIngestion');
const SheetImport = require('../services/sheetImport');
const GoogleSheets = require('../services/googleSheetsService');

// @desc    Verify the saved Meta token + page (leads_retrieval reachability)
// @route   POST /api/integrations/meta/test
// @access  Private (Admin)
exports.testMeta = async (req, res) => {
  try {
    const settings = await SettingsRepo.get();
    if (!MetaLeads.isConfigured(settings)) {
      return res.status(400).json({ success: false, message: 'Add a Meta access token and Page ID first.' });
    }
    const info = await MetaLeads.testConnection(settings);
    return res.json({
      success: true,
      data: info,
      message: info.leadgenTosAccepted
        ? `Connected to "${info.pageName}".`
        : `Connected to "${info.pageName}", but the Page has NOT accepted the Lead-Gen Terms of Service — leads can't be read until it does.`,
    });
  } catch (err) {
    return res.status(err.status || 502).json({ success: false, code: err.code || 'META_FAILED', message: err.message });
  }
};

// @desc    List the Page's Meta lead forms (for form→job mapping)
// @route   GET /api/integrations/meta/forms
// @access  Private (Admin)
exports.getMetaForms = async (req, res) => {
  try {
    const settings = await SettingsRepo.get();
    if (!MetaLeads.isConfigured(settings)) {
      return res.status(400).json({ success: false, message: 'Add a Meta access token and Page ID first.' });
    }
    const forms = await MetaLeads.listLeadForms(settings);
    return res.json({ success: true, count: forms.length, data: forms });
  } catch (err) {
    return res.status(err.status || 502).json({ success: false, code: err.code || 'META_FAILED', message: err.message });
  }
};

// @desc    Map (or unmap) a Meta lead form to a job
// @route   POST /api/integrations/meta/map   body: { jobId, formId|null }
// @access  Private (Admin)
exports.mapMetaForm = async (req, res) => {
  try {
    const { jobId, formId } = req.body;
    if (!jobId) return res.status(400).json({ success: false, message: 'A jobId is required.' });
    const job = await JobRepo.findById(jobId);
    if (!job) return res.status(404).json({ success: false, message: 'Job not found.' });
    // One form maps to exactly one job — clear it from any other job first.
    if (formId) await JobRepo.clearMetaFormEverywhere(String(formId));
    const updated = await JobRepo.setMetaForm(jobId, formId ? String(formId) : null);
    AuditRepo.log(req.user, 'integration.meta_map', {
      entityType: 'job', entityId: jobId,
      summary: formId ? `Linked Meta form ${formId} → "${job.title}"` : `Unlinked Meta form from "${job.title}"`,
    });
    return res.json({ success: true, data: updated });
  } catch (err) {
    console.error('Map Meta form error:', err);
    return res.status(500).json({ success: false, message: 'Server error mapping the lead form.' });
  }
};

// @desc    Manually pull new leads now (same work the background poll does)
// @route   POST /api/integrations/meta/sync
// @access  Private (Admin)
exports.syncNow = async (req, res) => {
  try {
    const settings = await SettingsRepo.get();
    if (!MetaLeads.isConfigured(settings)) {
      return res.status(400).json({ success: false, message: 'Meta Lead Ads is not configured.' });
    }
    const summary = await LeadIngestion.syncAll(settings);
    AuditRepo.log(req.user, 'integration.meta_sync', {
      entityType: 'settings',
      summary: `Meta sync: ${summary.created} new, ${summary.skipped} skipped across ${summary.jobsSynced} form(s)`,
      meta: summary,
    });
    const msg = summary.jobsSynced === 0
      ? 'No jobs are linked to a Meta lead form yet — map one below first.'
      : `Synced ${summary.jobsSynced} form(s): ${summary.created} new candidate(s), ${summary.whatsapp} WhatsApp request(s) sent.`;
    return res.json({ success: summary.errors.length === 0, data: summary, message: msg });
  } catch (err) {
    console.error('Meta sync error:', err);
    return res.status(500).json({ success: false, message: 'Server error running the sync.' });
  }
};

// @desc    Activate (register) the saved WhatsApp number with Meta. Sends no message.
// @route   POST /api/integrations/whatsapp/activate   body: { pin }
// @access  Private (Admin)
exports.activateWhatsApp = async (req, res) => {
  try {
    const { name, already } = await WhatsApp.activateNumber(await SettingsRepo.get(), req.body?.pin);
    const label = name ? `"${name}"` : 'The number';
    if (!already) AuditRepo.log(req.user, 'integration.whatsapp_activate', { entityType: 'settings', summary: 'Activated the WhatsApp number with Meta' });
    return res.json({ success: true, message: already ? `${label} is already active. Nothing was changed.` : `${label} is activated.` });
  } catch (err) {
    if (!err.friendly) console.error('Activate WhatsApp error:', err.message);
    return res.status(err.friendly ? err.status : 500).json({ success: false, message: err.friendly ? err.message : 'Server error activating the number.' });
  }
};

// @desc    Have Meta pass messages sent to the saved number on to this app. Sends no message.
// @route   POST /api/integrations/whatsapp/connect-replies
// @access  Private (Admin)
exports.connectWhatsAppReplies = async (req, res) => {
  try {
    const { already } = await WhatsApp.connectReplies(await SettingsRepo.get());
    if (!already) AuditRepo.log(req.user, 'integration.whatsapp_replies', { entityType: 'settings', summary: 'Connected WhatsApp replies with Meta' });
    return res.json({ success: true, message: already ? 'Replies were already connected. Nothing was changed.' : 'Replies are connected.' });
  } catch (err) {
    if (!err.friendly) console.error('Connect replies error:', err.message);
    return res.status(err.friendly ? err.status : 500).json({ success: false, message: err.friendly ? err.message : 'Server error connecting replies.' });
  }
};

// @desc    Link (or with an empty url, unlink) a live Google Sheet to a job
// @route   POST /api/integrations/google-sheet/link   body: { jobId, url }
// @access  Private (Admin)
exports.linkGoogleSheet = async (req, res) => {
  try {
    const job = req.body.jobId && await JobRepo.findById(req.body.jobId);
    if (!job) return res.status(404).json({ success: false, message: 'Job not found.' });
    const url = String(req.body.url || '').trim();
    if (!url) {
      const data = await JobRepo.setGoogleSheet(job._id, {});
      AuditRepo.log(req.user, 'integration.sheet_unlink', { entityType: 'job', entityId: job._id, summary: `Unlinked the Google Sheet from "${job.title}"` });
      return res.json({ success: true, data, message: 'Google Sheet unlinked.' });
    }
    const link = GoogleSheets.parseSheetUrl(url);
    // Read it once now, so a sharing mistake shows up here and not in a log.
    const rows = await GoogleSheets.readSheet(await SettingsRepo.get(), link.sheetId, link.gid);
    const cols = SheetImport.mapHeaders(rows[0] || []);
    if (cols.email === undefined && cols.phone === undefined) {
      return res.status(400).json({ success: false, message: 'The first row of that tab needs a Phone or Email column heading.' });
    }
    const data = await JobRepo.setGoogleSheet(job._id, link);
    AuditRepo.log(req.user, 'integration.sheet_link', { entityType: 'job', entityId: job._id, summary: `Linked a Google Sheet to "${job.title}"` });
    return res.json({
      success: true, data,
      message: `Linked. The ${Math.max(0, rows.length - 1)} existing row(s) will be imported without messaging anyone; new rows get a WhatsApp message automatically.`,
    });
  } catch (err) {
    if (!err.friendly) console.error('Link Google Sheet error:', err);
    return res.status(err.friendly ? err.status : 500).json({ success: false, message: err.friendly ? err.message : 'Server error linking the sheet.' });
  }
};

// @desc    Import leads from an uploaded CSV → create candidates + WhatsApp request
// @route   POST /api/integrations/leads/import   (multipart: file, jobId)
// @access  Private (Admin)
exports.importLeads = async (req, res) => {
  try {
    const { jobId } = req.body;
    if (!jobId) return res.status(400).json({ success: false, message: 'Choose a job for these leads.' });
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ success: false, message: 'Attach a .csv file of leads.' });
    }
    const job = await JobRepo.findById(jobId);
    if (!job) return res.status(404).json({ success: false, message: 'Job not found.' });

    const settings = await SettingsRepo.get();
    const summary = await SheetImport.importCsvLeads(settings, job, req.file.buffer, req.user);

    const waNote = WhatsAppConfigured(settings)
      ? `${summary.whatsappSent} WhatsApp request(s) sent`
      : 'WhatsApp is not configured yet, so no request messages were sent';
    const msg =
      `Imported ${summary.created} new lead(s), ${summary.duplicates} duplicate(s) skipped` +
      (summary.held ? `, ${summary.held} held for review (shared, conflicting or missing contact details)` : '') +
      ` into "${job.title}". ${waNote}.`;
    return res.json({ success: summary.errors.length === 0, data: summary, message: msg });
  } catch (err) {
    console.error('Lead import error:', err);
    return res.status(500).json({ success: false, message: 'Server error importing the sheet.' });
  }
};

// Local helper so the message can distinguish "no sends because unconfigured".
const WhatsAppConfigured = (settings) =>
  Boolean(settings && settings.whatsappAccessToken && settings.whatsappPhoneNumberId && settings.whatsappTemplateName);

// PUT /api/integrations/reminders   { enabled, hours }
// Switching on starts from now: nobody messaged earlier gets a reminder.
exports.setReminders = async (req, res) => {
  try {
    const hours = Math.min(96, Math.max(6, parseInt(req.body.hours, 10) || 24));
    const current = await SettingsRepo.get();
    const enabled = req.body.enabled === true;
    await SettingsRepo.update({
      reminderHours: hours,
      remindersEnabledAt: enabled ? current.remindersEnabledAt || new Date().toISOString() : null,
    }, req.user.id);
    AuditRepo.log(req.user, 'reminders.update', { entityType: 'settings', summary: enabled ? `WhatsApp reminders on, after ${hours} hours` : 'WhatsApp reminders off' });
    return res.json({ success: true, message: enabled ? 'Reminders are on.' : 'Reminders are off.' });
  } catch (err) {
    console.error('Reminder settings failed:', err.message);
    return res.status(500).json({ success: false, message: 'Could not save. Please try again.' });
  }
};
