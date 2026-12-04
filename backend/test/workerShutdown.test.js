const { test } = require('node:test');
const assert = require('node:assert/strict');
process.env.SUPABASE_URL = 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
const CandidateRepo = require('../models/candidateRepo');
const SettingsRepo = require('../models/settingsRepo');
const JobRepo = require('../models/jobRepo');
const worker = require('../services/analysisWorker');

test('the worker reclaims abandoned jobs and drains its current job when stopped', async (t) => {
  const scheduled = new Map();
  t.mock.method(global, 'setTimeout', (fn, delay) => {
    scheduled.set(delay, fn);
    return { unref() {} };
  });
  const reclaim = t.mock.method(CandidateRepo, 'resetStaleProcessing', async () => 0);
  const claim = t.mock.method(CandidateRepo, 'claimNextPending', async () => ({ id: 'sample', job_id: 'job' }));
  t.mock.method(JobRepo, 'findById', async () => ({ title: 'Analyst' }));
  t.mock.method(SettingsRepo, 'get', async () => ({}));
  t.mock.method(CandidateRepo, 'findByIdApi', async () => null);

  let notifyStarted;
  const started = new Promise((resolve) => { notifyStarted = resolve; });
  let finishJob;
  t.mock.method(CandidateRepo, 'markCompleted', () => new Promise((resolve) => {
    finishJob = resolve;
    notifyStarted();
  }));
  await worker.start();
  const afterStaleThreshold = Date.now() + 11 * 60 * 1000;
  t.mock.method(Date, 'now', () => afterStaleThreshold);
  const tick = scheduled.get(3000)();
  await started;
  assert.equal(reclaim.mock.callCount(), 1);
  let stopped = false;
  const draining = worker.stop().then(() => { stopped = true; });
  await new Promise(setImmediate);
  assert.equal(stopped, false);
  finishJob();
  await Promise.all([tick, draining]);
  assert.equal(claim.mock.callCount(), 1);
});
