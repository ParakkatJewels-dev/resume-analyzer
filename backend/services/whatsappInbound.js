// Inbound WhatsApp messages. A sender's phone number is not proof of who they
// are (numbers are shared, reassigned and spoofed) and Meta's signature only
// proves that Meta delivered the message. So a file sent here is stored on its own,
// linked to nobody and not sent to AI, until a recruiter opens it and chooses the
// application it belongs to. Every sender gets the same replies, so they never show
// whether a number is on an application. Ordinary messages get no reply.
const crypto = require('crypto');
const WhatsApp = require('./whatsappService');
const ChatFileRepo = require('../models/chatFileRepo');
const CandidateRepo = require('../models/candidateRepo');
const StorageService = require('./storageService');
const ResumeFiles = require('./resumeFiles');
const { sniff, matchesExtension } = require('../utils/fileType');

const AUTOMATED = 'This is an automated number, so replies are not read.';
const REPLIES = {
  received: `Thank you. We have received your file and our team will check it. We use it only to review your job application. If you are selected for the next step, we will contact you here. ${AUTOMATED}`,
  badType: `We could not open that file. Please send your résumé as a PDF or Word document. ${AUTOMATED}`,
  failed: `We could not receive that file. Please send it again, or use the private link in our earlier message. ${AUTOMATED}`,
  limit: `We cannot accept more files here today. Please use the private link in our earlier message. ${AUTOMATED}`,
};

// Anyone can message the number, so storage is limited per sender and in total.
const PER_SENDER_A_DAY = 5;
const TOTAL_A_DAY = 300;

// The stored type comes from the file's own bytes, never from what the sender says.
const EXTENSIONS = { pdf: '.pdf', ole: '.doc', zip: '.docx', rtf: '.rtf', png: '.png', jpg: '.jpg', webp: '.webp' };

const withinLimits = async (from) => {
  const sender = crypto.createHash('sha256').update(String(from)).digest('hex');
  return (await CandidateRepo.takeDailySlot(`chat-file:${sender}`, PER_SENDER_A_DAY)) <= PER_SENDER_A_DAY
    && (await CandidateRepo.takeDailySlot('chat-files', TOTAL_A_DAY)) <= TOTAL_A_DAY;
};

// Returns a REPLIES key, or 'repeat' when Meta delivered the same message again.
async function keepFile(settings, msg) {
  if (!msg.mediaId || !msg.id) return 'failed';
  // Saved first: if anything below stops halfway, staff still see that a file came.
  const id = await ChatFileRepo.claim({ messageId: msg.id, fromPhone: msg.from, fileName: msg.filename });
  if (!id) return 'repeat';
  let url = null;
  try {
    if (!(await withinLimits(msg.from))) { await ChatFileRepo.close(id); return 'limit'; }
    const buffer = await WhatsApp.downloadMedia(settings, msg.mediaId);
    const ext = EXTENSIONS[sniff(buffer)];
    if (!ext || !matchesExtension(buffer, ext)) { await ChatFileRepo.close(id); return 'badType'; }
    ({ url } = await StorageService.uploadResume(buffer, `chat${ext}`));
    if (!(await ChatFileRepo.setFile(id, url))) throw new Error('the record was closed meanwhile');
    return 'received';
  } catch (err) {
    console.error('[whatsapp inbound] file not received:', err.message);
    // Kept if the record did get saved after all: the database decides.
    if (url) await ResumeFiles.removeUnused([url]);
    return 'failed';
  }
}

async function processMessage(settings, msg) {
  // The app may be able to see other WhatsApp numbers in the business. Only
  // answer for the recruitment number this platform is set up with.
  if (!settings.whatsappPhoneNumberId || msg.phoneNumberId !== settings.whatsappPhoneNumberId) {
    return { status: 'other_number' };
  }
  if (msg.type !== 'document' && msg.type !== 'image') return { status: 'ignored' };
  let status;
  try {
    status = await keepFile(settings, msg);
  } catch (err) {
    console.error('[whatsapp inbound] file not recorded:', err.message);
    status = 'failed';
  }
  if (REPLIES[status]) await WhatsApp.sendText(settings, msg.from, REPLIES[status]);
  return { status };
}

// Process a full webhook payload. Returns a summary; never throws.
async function handleWebhook(settings, body) {
  if (!WhatsApp.isInboundConfigured(settings)) return { skipped: 'not_configured' };
  const messages = WhatsApp.parseInboundMessages(body);
  const results = [];
  for (const msg of messages) {
    if (!msg.from) continue;
    try {
      results.push(await processMessage(settings, msg));
    } catch (e) {
      console.error('[whatsapp inbound] process error:', e.message);
      results.push({ status: 'error' });
    }
  }
  return { processed: results.length, results };
}

module.exports = { handleWebhook, processMessage, REPLIES, PER_SENDER_A_DAY, TOTAL_A_DAY };
