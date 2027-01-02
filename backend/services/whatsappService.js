// WhatsApp Business Cloud API client — sends the "please share your résumé"
// message to a new Meta lead. Modeled on emailService: env/config-guarded,
// NEVER throws (a failed send must not break lead ingestion), returns a status.
//
// REQUIRED template shape (the admin creates + gets this approved by Meta, then
// puts its name in Settings). It must have exactly THREE body variables, in order:
//   {{1}} = greeting ("there")   {{2}} = job title   {{3}} = résumé upload link
// e.g. body: "Hi {{1}}! Thanks for your interest in {{2}} at Parakkat Jewels.
//             Please share your résumé here to complete your application: {{3}}"
// We initiate outside WhatsApp's 24h window, so a pre-approved template is
// mandatory (free-form text is rejected by Meta until the user replies).

const axios = require('axios');
const crypto = require('crypto');

const TEMPLATE_LANG = 'en_US'; // change if the approved template is another locale

const isConfigured = (settings) =>
  Boolean(settings && settings.whatsappAccessToken && settings.whatsappPhoneNumberId && settings.whatsappTemplateName);

// WhatsApp `to` wants the full international number as digits only (no +, spaces).
const normalizePhone = (phone) => String(phone || '').replace(/[^\d]/g, '');

// PURE — build the Cloud API template message body (unit-tested).
const buildTemplateBody = ({ templateName, to, name, jobTitle, uploadUrl }) => ({
  messaging_product: 'whatsapp',
  to,
  type: 'template',
  template: {
    name: templateName,
    language: { code: TEMPLATE_LANG },
    components: [
      {
        type: 'body',
        parameters: [
          { type: 'text', text: String(name || 'there') },
          { type: 'text', text: String(jobTitle || 'the role') },
          ...(uploadUrl === undefined ? [] : [{ type: 'text', text: String(uploadUrl || '') }]),
        ],
      },
    ],
  },
});

/**
 * Send the résumé-request template message. Never throws.
 * @returns {{ sent: boolean, skipped?: string, error?: string }}
 */
async function sendResumeRequest(settings, { toPhone, jobTitle, uploadUrl }) {
  if (!isConfigured(settings)) return { sent: false, skipped: 'not_configured' };
  return sendTemplate(settings, settings.whatsappTemplateName, { toPhone, jobTitle, uploadUrl });
}

// Video-interview invite. Needs its own approved template with the same three
// variables: {{1}} greeting, {{2}} job title, {{3}} interview link. Never throws.
async function sendInterviewInvite(settings, { toPhone, jobTitle, link }) {
  if (!settings?.whatsappAccessToken || !settings.whatsappPhoneNumberId || !settings.whatsappInterviewTemplateName) {
    return { sent: false, skipped: 'not_configured' };
  }
  return sendTemplate(settings, settings.whatsappInterviewTemplateName, { toPhone, jobTitle, uploadUrl: link });
}

// Thank-you after a finished interview. Its own approved template with two
// variables: {{1}} greeting, {{2}} job title. Never throws.
async function sendInterviewThanks(settings, { toPhone, jobTitle }) {
  if (!settings?.whatsappAccessToken || !settings.whatsappPhoneNumberId || !settings.whatsappThanksTemplateName) {
    return { sent: false, skipped: 'not_configured' };
  }
  return sendTemplate(settings, settings.whatsappThanksTemplateName, { toPhone, jobTitle });
}

// {{1}} is always the neutral "there": the number may now belong to someone else,
// so the message must not tell them who applied.
async function sendTemplate(settings, templateName, { toPhone, jobTitle, uploadUrl }) {
  const to = normalizePhone(toPhone);
  if (!to) return { sent: false, skipped: 'no_phone' };

  const version = settings.metaGraphVersion || 'v21.0';
  const body = buildTemplateBody({ templateName, to, jobTitle, uploadUrl });

  try {
    const res = await axios.post(
      `https://graph.facebook.com/${version}/${settings.whatsappPhoneNumberId}/messages`,
      body,
      { headers: { Authorization: `Bearer ${settings.whatsappAccessToken}`, 'Content-Type': 'application/json' }, timeout: 15000 }
    );
    const messageId = res.data?.messages?.[0]?.id || null;
    return { sent: true, messageId };
  } catch (err) {
    const apiMsg = err.response?.data?.error?.message || err.message;
    console.error('[whatsapp] send failed:', apiMsg);
    return { sent: false, error: apiMsg };
  }
}

// Register the saved number for Cloud API use. Meta only offers this through the
// API: until it is done the number stays "Pending" and cannot send. This sends no
// message. The PIN becomes the number's two-step verification PIN, so it is never
// logged, stored or returned. Throws an Error with a user-facing `message`.
async function activateNumber(settings, pin) {
  const fail = (message, status = 400) => Object.assign(new Error(message), { status, friendly: true });
  if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) throw fail('Enter a 6-digit PIN.');
  if (!settings?.whatsappAccessToken) throw fail('Save the WhatsApp access token first.');
  if (!/^\d+$/.test(settings.whatsappPhoneNumberId || '')) throw fail('Save the Phone number ID first (digits only).');

  const url = `https://graph.facebook.com/${settings.metaGraphVersion || 'v21.0'}/${settings.whatsappPhoneNumberId}`;
  const opts = { headers: { Authorization: `Bearer ${settings.whatsappAccessToken}`, 'Content-Type': 'application/json' }, timeout: 15000 };
  try {
    const { data } = await axios.get(`${url}?fields=status,verified_name`, opts);
    const name = data?.verified_name || '';
    // Registering again would count against Meta's limit of 10 tries in 72 hours.
    if (data?.status === 'CONNECTED') return { name, already: true };
    const res = await axios.post(`${url}/register`, { messaging_product: 'whatsapp', pin }, opts);
    if (res.data?.success !== true) throw fail('Meta did not confirm the activation. Check the number in WhatsApp Manager before trying again.', 502);
    return { name, already: false };
  } catch (err) {
    if (err.friendly) throw err;
    const reason = err.response?.data?.error?.message;
    throw fail(reason ? `Meta refused: ${reason}` : 'Could not reach Meta, so the result is unknown. Check the number in WhatsApp Manager before trying again.', 502);
  }
}

// Ask Meta to pass messages sent to the saved number on to this app. Setting the
// callback address is not enough: the app must also be subscribed to the account the
// number is in, and Meta only offers that through the API. The account comes from
// the number itself, so no other number's account can be subscribed. Sends nothing.
async function connectReplies(settings) {
  const fail = (message, status = 400) => Object.assign(new Error(message), { status, friendly: true });
  if (!isInboundConfigured(settings)) throw fail('Save the access token, app secret and verify token first.');
  if (!/^\d+$/.test(settings.whatsappPhoneNumberId || '')) throw fail('Save the Phone number ID first (digits only).');

  const root = `https://graph.facebook.com/${settings.metaGraphVersion || 'v21.0'}`;
  const opts = { headers: { Authorization: `Bearer ${settings.whatsappAccessToken}` }, timeout: 15000 };
  try {
    const { data } = await axios.get(`${root}/${settings.whatsappPhoneNumberId}?fields=health_status`, opts);
    const idsOf = (type) => (data?.health_status?.entities || []).filter((e) => e.entity_type === type && /^\d+$/.test(e.id)).map((e) => String(e.id));
    const [account, ...others] = idsOf('WABA');
    const [app] = idsOf('APP');
    if (!account || others.length || !app) throw fail('Meta did not say which account this number is in, so nothing was changed.', 502);
    const url = `${root}/${account}/subscribed_apps`;
    const connected = async () => ((await axios.get(url, opts)).data?.data || []).some((a) => String(a.whatsapp_business_api_data?.id) === app);
    if (await connected()) return { already: true };
    await axios.post(url, {}, opts);
    if (!(await connected())) throw fail('Meta did not confirm the connection. Nothing was sent to anyone.', 502);
    return { already: false };
  } catch (err) {
    if (err.friendly) throw err;
    const reason = err.response?.data?.error?.message;
    throw fail(reason ? `Meta refused: ${reason}` : 'Could not reach Meta, so the result is unknown. It is safe to try again.', 502);
  }
}

// ---------------------------------------------------------------------------
//  Inbound webhook (messages sent to our WhatsApp number)
// ---------------------------------------------------------------------------

// True inbound is possible once the app secret + verify token are set.
const isInboundConfigured = (settings) =>
  Boolean(settings && settings.whatsappAppSecret && settings.whatsappVerifyToken && settings.whatsappAccessToken);

// Verify Meta's X-Hub-Signature-256 HMAC over the RAW request body. Constant-time.
function verifyWebhookSignature(appSecret, rawBody, signatureHeader) {
  if (!appSecret || !signatureHeader || !rawBody || !rawBody.length) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signatureHeader));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Flatten a Cloud API webhook payload into simple message records.
function parseInboundMessages(body) {
  const out = [];
  for (const entry of (body && body.entry) || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      for (const m of value.messages || []) {
        const media = m[m.type === 'image' ? 'image' : 'document'];
        out.push({
          id: m.id, from: m.from, type: m.type, phoneNumberId: value.metadata?.phone_number_id || '',
          mediaId: media?.id || '', filename: media?.filename || '',
        });
      }
    }
  }
  return out;
}

// Fetch a file someone sent us. Meta gives a short-lived address for it first.
const MAX_MEDIA_BYTES = 10 * 1024 * 1024; // same limit as the upload page
async function downloadMedia(settings, mediaId) {
  const headers = { Authorization: `Bearer ${settings.whatsappAccessToken}` };
  const { data } = await axios.get(`https://graph.facebook.com/${settings.metaGraphVersion || 'v21.0'}/${encodeURIComponent(mediaId)}`, { headers, timeout: 15000 });
  if (!/^https:\/\//.test(data?.url || '')) throw new Error('Meta gave no address for the file');
  const file = await axios.get(data.url, { headers, responseType: 'arraybuffer', timeout: 30000, maxContentLength: MAX_MEDIA_BYTES });
  return Buffer.from(file.data);
}

// Free-form text reply. Allowed only inside the 24h customer-service window
// (i.e. after the user has messaged us — which is exactly the inbound case).
async function sendText(settings, toPhone, text) {
  if (!isConfigured(settings)) return { sent: false, skipped: 'not_configured' };
  const to = normalizePhone(toPhone);
  if (!to) return { sent: false, skipped: 'no_phone' };
  const version = settings.metaGraphVersion || 'v21.0';
  try {
    await axios.post(
      `https://graph.facebook.com/${version}/${settings.whatsappPhoneNumberId}/messages`,
      { messaging_product: 'whatsapp', to, type: 'text', text: { body: String(text || '') } },
      { headers: { Authorization: `Bearer ${settings.whatsappAccessToken}`, 'Content-Type': 'application/json' }, timeout: 15000 }
    );
    return { sent: true };
  } catch (err) {
    console.error('[whatsapp] text reply failed:', err.response?.data?.error?.message || err.message);
    return { sent: false, error: err.message };
  }
}

module.exports = {
  isConfigured, isInboundConfigured, sendResumeRequest, sendInterviewInvite, sendInterviewThanks, normalizePhone, buildTemplateBody,
  verifyWebhookSignature, parseInboundMessages, downloadMedia, sendText, activateNumber, connectReplies,
};
