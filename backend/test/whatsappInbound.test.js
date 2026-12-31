const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');

const CandidateRepo = require('../models/candidateRepo');
const AuditRepo = require('../models/auditRepo');
const StorageService = require('../services/storageService');
const WhatsApp = require('../services/whatsappService');
const { processMessage } = require('../services/whatsappInbound');

let sent;
beforeEach(() => {
  sent = [];
  mock.method(CandidateRepo, 'findPendingLeadByPhone', async () => ({ _id: 'c1', name: 'Meera' }));
  mock.method(CandidateRepo, 'attachResumeById', async () => ({ _id: 'c1' }));
  mock.method(AuditRepo, 'log', async () => {});
  mock.method(StorageService, 'uploadResume', async () => ({ url: 'u' }));
  mock.method(WhatsApp, 'sendText', async (_settings, _to, text) => { sent.push(text); });
});
afterEach(() => mock.restoreAll());

test('the bot does not chat: ordinary messages get no reply', async () => {
  assert.equal((await processMessage({}, { from: '919800000000', type: 'text' })).status, 'ignored');
  assert.deepEqual(sent, []);
});

test('a résumé is confirmed once, with what happens next', async () => {
  mock.method(WhatsApp, 'downloadMedia', async () => ({ buffer: Buffer.from('%PDF-1.4 test file') }));
  const result = await processMessage({}, { from: '919800000000', type: 'document', mediaId: 'm', filename: 'cv.pdf' });
  assert.equal(result.status, 'attached');
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Thank you, Meera\. We have received your résumé.*replies are not read/);
});
