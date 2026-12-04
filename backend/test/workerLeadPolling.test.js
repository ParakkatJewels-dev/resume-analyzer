const { test } = require('node:test');
const assert = require('node:assert/strict');
process.env.SUPABASE_URL = 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
const SettingsRepo = require('../models/settingsRepo');
const LeadIngestion = require('../services/leadIngestion');
const worker = require('../services/analysisWorker');

test('the scheduled Meta poll reports its first result and activity without logging credentials or repeating idle results', async (t) => {
  const timers = new Map();
  t.mock.method(global, 'setTimeout', (callback, delay) => {
    timers.set(delay, callback);
    return { unref() {} };
  });
  const log = t.mock.method(console, 'log', () => {});
  const error = t.mock.method(console, 'error', () => {});
  const settings = { metaAccessToken: '', metaPageId: '' };
  t.mock.method(SettingsRepo, 'get', async () => settings);
  const summary = { jobsSynced: 2, created: 0, skipped: 0, whatsapp: 0, errors: [] };
  const sync = t.mock.method(LeadIngestion, 'syncAll', async () => summary);

  await worker.start();
  log.mock.resetCalls();
  await timers.get(45000)();
  assert.match(log.mock.calls[0].arguments[0], /Meta poll skipped/);
  await timers.get(300000)();
  assert.equal(log.mock.callCount(), 1);
  assert.equal(sync.mock.callCount(), 0);

  settings.metaAccessToken = 'synthetic-secret';
  settings.metaPageId = 'synthetic-page';
  await timers.get(300000)();
  assert.deepEqual(log.mock.calls[1].arguments, ['[leads] Meta poll completed', {
    jobsChecked: 2, leadsCreated: 0, leadsSkipped: 0, whatsappSent: 0, errors: 0,
  }]);
  await timers.get(300000)();
  assert.equal(log.mock.callCount(), 2);
  summary.created = 1;
  summary.whatsapp = 1;
  summary.errors.push('private provider response');
  await timers.get(300000)();
  assert.deepEqual(error.mock.calls[0].arguments, ['[leads] Meta poll finished with errors', {
    jobsChecked: 2, leadsCreated: 1, leadsSkipped: 0, whatsappSent: 1, errors: 1,
  }]);
  assert.equal(sync.mock.callCount(), 3);
  await worker.stop();
});
