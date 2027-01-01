const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');

process.env.SUPABASE_URL = 'http://127.0.0.1';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only';

const CandidateRepo = require('../models/candidateRepo');
const JobRepo = require('../models/jobRepo');
const SettingsRepo = require('../models/settingsRepo');
const AuditRepo = require('../models/auditRepo');
const WhatsApp = require('../services/whatsappService');
const WhatsAppInbound = require('../services/whatsappInbound');
const bulk = require('../services/bulkResumeRequests');
const { receiveWhatsAppWebhook } = require('../controllers/publicController');

test('the webhook registers inbound media work before acknowledging the signed event', async (t) => {
  const rawBody = Buffer.from('{"entry":[]}');
  const signature = 'sha256=' + createHmac('sha256', 'test-secret').update(rawBody).digest('hex');
  const work = [];
  const key = Symbol.for('@vercel/request-context');
  const previous = globalThis[key];
  globalThis[key] = { get: () => ({ waitUntil: (promise) => work.push(promise) }) };
  t.after(() => {
    if (previous === undefined) delete globalThis[key];
    else globalThis[key] = previous;
  });
  t.mock.method(SettingsRepo, 'get', async () => ({ whatsappAppSecret: 'test-secret' }));
  let finish;
  const handle = t.mock.method(WhatsAppInbound, 'handleWebhook', () => new Promise((resolve) => { finish = resolve; }));
  const req = { rawBody, body: JSON.parse(rawBody), get: () => 'wrong' };
  await receiveWhatsAppWebhook(req, { sendStatus: (status) => assert.equal(status, 403) });
  assert.equal(handle.mock.callCount(), 0);
  req.get = () => signature;
  await receiveWhatsAppWebhook(req, { sendStatus: (status) => {
    assert.equal(status, 200);
    assert.equal(work.length, 1);
  } });
  finish();
  await work[0];
});

test('bulk requests page durably and redelivery skips completed sends', async (t) => {
  const previous = process.env.VERCEL;
  process.env.VERCEL = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previous;
  });
  require('@vercel/queue');
  const queueModule = require.cache[require.resolve('@vercel/queue')];
  const originalExports = queueModule.exports;
  const messages = [];
  queueModule.exports = { send: async (topic, batch, options) => {
    assert.equal(topic, 'whatsapp-resume-requests');
    messages.push({ batch, key: options.idempotencyKey });
  } };
  t.after(() => { queueModule.exports = originalExports; });

  const leads = Array.from({ length: 9 }, (_, i) => ({
    id: String(i), job_id: 'job', created_at: '2024-01-01T00:00:00Z', name: 'Test', phone: `+91000000000${i}`,
    resume_upload_token: 'synthetic', resume_requested_at: i === 1 ? '2025-01-01T00:00:00Z' : null,
  }));
  t.mock.method(CandidateRepo, 'listBulkRequestPage', async (batch, limit, withCount) => {
    assert.equal(batch.jobId, 'job');
    const first = batch.cursor ? Number(batch.cursor.id) + 1 : 0;
    return { leads: leads.slice(first, first + limit), count: withCount ? leads.length : null };
  });
  t.mock.method(CandidateRepo, 'listByContact', async () => []);
  t.mock.method(CandidateRepo, 'markResumeRequested', async (id) => {
    leads[Number(id)].resume_requested_at = new Date().toISOString();
  });
  t.mock.method(JobRepo, 'findById', async () => ({ title: 'Engineer' }));
  t.mock.method(SettingsRepo, 'get', async () => ({}));
  const send = t.mock.method(WhatsApp, 'sendResumeRequest', async () => ({ sent: true }));
  const audit = t.mock.method(AuditRepo, 'log', async () => {});
  const actor = { id: 'admin', name: 'Admin', role: 'Admin' };
  assert.equal(await bulk.start('job', actor), 9);
  assert.equal(send.mock.callCount(), 0);
  await bulk.handleQueuedPage(messages[0].batch);
  assert.equal(send.mock.callCount(), 8);
  await bulk.handleQueuedPage(messages[0].batch);
  assert.equal(send.mock.callCount(), 8);
  assert.deepEqual(messages[1], messages[2]);
  await bulk.handleQueuedPage(messages[1].batch);
  assert.equal(send.mock.callCount(), 9);
  assert.equal(audit.mock.calls[0].arguments[2].summary, 'Bulk résumé requests: sent 9/9');
  await bulk.handleQueuedPage(messages[1].batch);
  assert.equal(send.mock.callCount(), 9);
  assert.equal(audit.mock.calls[1].arguments[2].eventId, messages[0].batch.id);
});
