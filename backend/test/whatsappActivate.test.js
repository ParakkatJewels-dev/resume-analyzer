// Activating a number with Meta. axios is replaced: nothing leaves this machine.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const SettingsRepo = require('../models/settingsRepo');
const AuditRepo = require('../models/auditRepo');
const { activateNumber } = require('../services/whatsappService');
const { activateWhatsApp } = require('../controllers/integrationsController');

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
  const layer = router.stack.find((l) => l.route?.path === '/whatsapp/activate');
  const handlers = layer.route.stack.map((s) => s.handle);
  assert.equal(handlers[0], require('../middleware/auth').protect);
  const out = {};
  const res = { status(s) { out.status = s; return this; }, json() { return this; } };
  let passed = false;
  handlers[1]({ user: { role: 'Recruiter' } }, res, () => { passed = true; });
  assert.equal(out.status, 403); assert.equal(passed, false);
  handlers[1]({ user: { role: 'Admin' } }, res, () => { passed = true; });
  assert.equal(passed, true);
});
