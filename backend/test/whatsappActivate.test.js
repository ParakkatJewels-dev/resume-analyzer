// Activating a number with Meta. axios is replaced: nothing leaves this machine.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const SettingsRepo = require('../models/settingsRepo');
const AuditRepo = require('../models/auditRepo');
const { activateNumber, connectReplies } = require('../services/whatsappService');
const { activateWhatsApp, connectWhatsAppReplies } = require('../controllers/integrationsController');

const settings = { whatsappAccessToken: 'fake-token', whatsappPhoneNumberId: '111', metaGraphVersion: 'v25.0' };
const real = { get: axios.get, post: axios.post, settings: SettingsRepo.get, log: AuditRepo.log, error: console.error };
let calls, audits, logs;

beforeEach(() => {
  calls = []; audits = []; logs = [];
  axios.get = async (url) => { calls.push(['GET', url]); return { data: { status: 'PENDING', verified_name: 'Test Shop' } }; };
  axios.post = async (url, body) => { calls.push(['POST', url, body]); return { data: { success: true } }; };
  SettingsRepo.get = async () => settings;
  AuditRepo.log = (...a) => { audits.push(a); };
  console.error = (...a) => { logs.push(a); };
});
afterEach(() => {
  axios.get = real.get; axios.post = real.post;
  SettingsRepo.get = real.settings; AuditRepo.log = real.log; console.error = real.error;
});

const call = async (body) => {
  const out = { status: 200 };
  const res = { status(s) { out.status = s; return this; }, json(b) { out.body = b; return this; } };
  await activateWhatsApp({ body, user: { _id: 'u1' } }, res);
  return out;
};

test('a pending number is registered once, and no message is sent', async () => {
  assert.deepEqual(await activateNumber(settings, '482913'), { name: 'Test Shop', already: false });
  const posts = calls.filter((c) => c[0] === 'POST');
  assert.deepEqual(posts, [['POST', 'https://graph.facebook.com/v25.0/111/register', { messaging_product: 'whatsapp', pin: '482913' }]]);
});

test('an active number is left alone', async () => {
  axios.get = async () => ({ data: { status: 'CONNECTED', verified_name: 'Test Shop' } });
  const out = await call({ pin: '482913' });
  assert.match(out.body.message, /already active/);
  assert.equal(calls.length, 0);
  assert.equal(audits.length, 0);
});

test('a bad PIN or missing setting never reaches Meta', async () => {
  for (const pin of [undefined, null, '', '12345', '1234567', '12a456', 123456, ['123456']]) {
    await assert.rejects(activateNumber(settings, pin), /6-digit/);
  }
  await assert.rejects(activateNumber({ ...settings, whatsappAccessToken: '' }, '482913'), /access token/);
  for (const id of ['', undefined, '111/../222', '111?x=1']) {
    await assert.rejects(activateNumber({ ...settings, whatsappPhoneNumberId: id }, '482913'), /Phone number ID/);
  }
  assert.equal(calls.length, 0);
});

test('a refusal, a timeout and an unconfirmed answer are never reported as success', async () => {
  axios.post = async () => { throw Object.assign(new Error('x'), { response: { data: { error: { message: 'PIN mismatch' } } } }); };
  let out = await call({ pin: '482913' });
  assert.equal(out.status, 502); assert.equal(out.body.success, false); assert.match(out.body.message, /PIN mismatch/);

  axios.post = async () => { throw new Error('timeout'); };
  out = await call({ pin: '482913' });
  assert.equal(out.body.success, false); assert.match(out.body.message, /unknown/);

  for (const data of [undefined, {}, { success: 'true' }, { success: false }]) {
    axios.post = async () => ({ data });
    out = await call({ pin: '482913' });
    assert.equal(out.body.success, false);
  }
  assert.equal(audits.length, 0);
});

test('the PIN and token never appear in the answer, activity log or server log', async () => {
  const ok = await call({ pin: '482913' });
  axios.post = async () => { throw new Error('timeout'); };
  const bad = await call({ pin: '482913' });
  assert.equal(audits.length, 1);
  assert.doesNotMatch(JSON.stringify([ok, bad, audits, logs]), /482913|fake-token/);
});

test('only a signed-in Admin can reach the route', () => {
  const router = require('../routes/integrationsRoutes');
  for (const path of ['/whatsapp/activate', '/whatsapp/connect-replies']) {
  const layer = router.stack.find((l) => l.route?.path === path);
  const handlers = layer.route.stack.map((s) => s.handle);
  assert.equal(handlers[0], require('../middleware/auth').protect);
  const out = {};
  const res = { status(s) { out.status = s; return this; }, json() { return this; } };
  let passed = false;
  handlers[1]({ user: { role: 'Recruiter' } }, res, () => { passed = true; });
  assert.equal(out.status, 403); assert.equal(passed, false);
  handlers[1]({ user: { role: 'Admin' } }, res, () => { passed = true; });
  assert.equal(passed, true);
  }
});

// ---- connecting replies ----
const ready = { ...settings, whatsappAppSecret: 'fake-secret', whatsappVerifyToken: 'fake-verify' };
const entity = (entity_type, id) => ({ entity_type, id });
// Meta, with two accounts in the business: 900 holds our number, 901 doesn't.
const meta = ({ subscribed = [], accepts = true, entities = [entity('PHONE_NUMBER', '111'), entity('WABA', '900'), entity('APP', '77')] } = {}) => {
  axios.get = async (url) => {
    calls.push(['GET', url]);
    if (url.includes('health_status')) return { data: { health_status: { entities } } };
    return { data: { data: subscribed.map((id) => ({ whatsapp_business_api_data: { id } })) } };
  };
  axios.post = async (url) => { calls.push(['POST', url]); if (accepts) subscribed.push('77'); return { data: { success: true } }; };
  SettingsRepo.get = async () => ready;
};
const connect = async () => {
  const out = { status: 200 };
  const res = { status(s) { out.status = s; return this; }, json(b) { out.body = b; return this; } };
  await connectWhatsAppReplies({ user: { _id: 'u1' } }, res);
  return out;
};
const posted = () => calls.filter((c) => c[0] === 'POST').map((c) => c[1]);

test('replies: only the account holding the saved number is connected, then checked', async () => {
  meta({ subscribed: ['55'] }); // another app is there already
  assert.equal((await connect()).body.message, 'Replies are connected.');
  assert.deepEqual(posted(), ['https://graph.facebook.com/v25.0/900/subscribed_apps']);
  assert.match((await connect()).body.message, /already connected/); // safe to repeat
  assert.deepEqual([posted().length, audits.length], [1, 1]);
});

test('replies: nothing changes when settings are missing or the account is unclear', async () => {
  for (const key of ['whatsappAccessToken', 'whatsappAppSecret', 'whatsappVerifyToken', 'whatsappPhoneNumberId']) {
    await assert.rejects(connectReplies({ ...ready, [key]: '' }), /first/);
  }
  assert.equal(calls.length, 0);
  const app = entity('APP', '77');
  for (const entities of [[], [app], [entity('WABA', '900')], [entity('WABA', '900'), entity('WABA', '901'), app], [entity('WABA', '../1'), app]]) {
    meta({ entities });
    assert.equal((await connect()).body.success, false);
  }
  assert.equal(posted().length, 0);
});

test('replies: an unconfirmed answer, a refusal or a timeout is never success, and no secret is shown', async () => {
  meta({ accepts: false });
  const outs = [await connect()];
  assert.match(outs[0].body.message, /did not confirm/);
  axios.post = async () => { throw Object.assign(new Error('x'), { response: { data: { error: { message: 'No permission' } } } }); };
  outs.push(await connect());
  assert.match(outs[1].body.message, /No permission/);
  axios.get = async () => { throw new Error('timeout'); };
  outs.push(await connect());
  assert.match(outs[2].body.message, /unknown/);
  assert.ok(outs.every((o) => o.status === 502 && !o.body.success));
  assert.equal(audits.length, 0);
  assert.doesNotMatch(JSON.stringify([outs, logs]), /fake-/);
});
