// Inbound WhatsApp messages. A sender's phone number is not proof of who they
// are (numbers are shared, reassigned and spoofed) and Meta's signature only
// proves that Meta delivered the message. So nothing received here is looked up,
// stored or linked to a candidate. A file gets one fixed reply, the same for
// every sender, pointing to the private upload link, which belongs to exactly
// one application. Ordinary messages get no reply.

const WhatsApp = require('./whatsappService');

const FILE_REPLY = 'We cannot accept files in this chat. Please upload your résumé using the private link in our earlier message. This is an automated number, so replies are not read.';

async function processMessage(settings, msg) {
  // The app may be able to see other WhatsApp numbers in the business. Only
  // answer for the recruitment number this platform is set up with.
  if (!settings.whatsappPhoneNumberId || msg.phoneNumberId !== settings.whatsappPhoneNumberId) {
    return { status: 'other_number' };
  }
  if (msg.type !== 'document' && msg.type !== 'image') return { status: 'ignored' };
  await WhatsApp.sendText(settings, msg.from, FILE_REPLY);
  return { status: 'link_required' };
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

module.exports = { handleWebhook, processMessage, FILE_REPLY };
