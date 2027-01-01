const ChatFileRepo = require('../models/chatFileRepo');
const AuditRepo = require('../models/auditRepo');
const StorageService = require('../services/storageService');
const ResumeFiles = require('../services/resumeFiles');

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const GONE = 'This file was already handled. Refresh the list.';

const handler = (what, fn) => async (req, res) => {
  if (req.params.id !== undefined && !UUID.test(req.params.id)) return res.status(404).json({ success: false, message: GONE });
  try {
    return await fn(req, res);
  } catch (error) {
    console.error(`Chat file ${what} error:`, error.message);
    return res.status(500).json({ success: false, message: 'Something went wrong. Refresh the list to see what was saved.' });
  }
};

// @desc    Files sent in the WhatsApp chat that nobody has checked yet
// @route   GET /api/chat-files
// @access  Private (Admin, Recruiter), like every route here
exports.list = handler('list', async (req, res) => {
  const { files, total } = await ChatFileRepo.listWaiting();
  return res.json({ success: true, data: files, total });
});

// @route   GET /api/chat-files/:id/url
exports.openUrl = handler('open', async (req, res) => {
  const file = await ChatFileRepo.findWaiting(req.params.id);
  if (!file?.resumeUrl) return res.status(404).json({ success: false, message: GONE });
  const url = await StorageService.getSignedUrl(file.resumeUrl);
  if (!url) return res.status(502).json({ success: false, message: 'Could not prepare the file link.' });
  return res.json({ success: true, url });
});

// @desc    A recruiter has opened the file and says which application it belongs to
// @route   POST /api/chat-files/:id/attach   body: { candidateId, confirmed: true }
exports.attach = handler('attach', async (req, res) => {
  const { candidateId, confirmed } = req.body || {};
  if (!UUID.test(String(candidateId || ''))) return res.status(400).json({ success: false, message: 'Choose the applicant first.' });
  if (confirmed !== true) {
    return res.status(409).json({ success: false, needsConfirmation: true, message: 'Open the file and check that it is this person’s. A matching phone number is not enough.' });
  }
  const result = await ChatFileRepo.attach(req.params.id, candidateId);
  if (result === 'gone') return res.status(404).json({ success: false, message: GONE });
  if (result === 'unavailable') return res.status(409).json({ success: false, message: 'That applicant already has a résumé, or was deleted. Nothing was changed.' });
  if (result !== 'attached') throw new Error('unexpected answer from the database');
  AuditRepo.log(req.user, 'chat_file.attach', { entityType: 'candidate', entityId: candidateId, summary: 'Checked a file sent on WhatsApp and added it to this application' });
  return res.json({ success: true, message: 'Résumé added. It is now waiting for AI analysis.' });
});

// @desc    Delete a file that is not a résumé or can't be placed
// @route   DELETE /api/chat-files/:id
exports.discard = handler('discard', async (req, res) => {
  const file = await ChatFileRepo.findWaiting(req.params.id);
  if (!file) return res.status(404).json({ success: false, message: GONE });
  if (file.resumeUrl) await ResumeFiles.assertCheckable([file.resumeUrl]);
  if (!(await ChatFileRepo.close(file._id))) return res.status(404).json({ success: false, message: GONE });
  const files = await ResumeFiles.removeUnused([file.resumeUrl].filter(Boolean));
  const kept = ResumeFiles.describeKept(files);
  AuditRepo.log(req.user, 'chat_file.discard', { entityType: 'chat_file', entityId: file._id, summary: `Discarded a file sent on WhatsApp. ${kept}`.trim() });
  return res.json({ success: true, message: kept || 'File deleted.' });
});
