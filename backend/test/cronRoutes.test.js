const { test } = require('node:test');
const assert = require('node:assert/strict');
process.env.SUPABASE_URL = 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
const express = require('express');
const CandidateRepo = require('../models/candidateRepo');
const SettingsRepo = require('../models/settingsRepo');
const JobRepo = require('../models/jobRepo');
const worker = require('../services/analysisWorker');
const VideoInterviewRepo = require('../models/videoInterviewRepo');
const Interviews = require('../services/videoInterviewService');
const SheetImport = require('../services/sheetImport');
const cronRoutes = require('../routes/cronRoutes');

const SECRET = 'synthetic-cron-secret-0123456789';

async function withServer(fn) {
  const app = express();
  app.use('/api/internal/cron', cronRoutes);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/internal/cron`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('one pass reclaims stale claims and analyses every pending candidate, then stops', async (t) => {
  const reclaim = t.mock.method(CandidateRepo, 'resetStaleProcessing', async () => 1);
  const queue = [{ id: 'a', job_id: 'job' }, { id: 'b', job_id: 'job' }];
  const claim = t.mock.method(CandidateRepo, 'claimNextPending', async () => queue.shift() || null);
  t.mock.method(JobRepo, 'findById', async () => ({ title: 'Analyst' }));
  t.mock.method(SettingsRepo, 'get', async () => ({}));
  t.mock.method(CandidateRepo, 'findByIdApi', async () => null);
  const done = t.mock.method(CandidateRepo, 'markCompleted', async () => true);
  t.mock.method(console, 'log', () => {});

  const result = await worker.drainOnce();

  assert.deepEqual(result, { reclaimed: 1, processed: 2 });
  assert.equal(reclaim.mock.callCount(), 1);
  assert.equal(claim.mock.callCount(), 3);
  assert.deepEqual(done.mock.calls.map((c) => c.arguments[0]), ['a', 'b']);
});

test('one pass claims nothing once its time budget is spent', async (t) => {
  t.mock.method(CandidateRepo, 'resetStaleProcessing', async () => 0);
  const claim = t.mock.method(CandidateRepo, 'claimNextPending', async () => null);
  assert.deepEqual(await worker.drainOnce({ budgetMs: 0 }), { reclaimed: 0, processed: 0 });
  assert.equal(claim.mock.callCount(), 0);
});

test('cron calls run only with the Vercel cron secret', async (t) => {
  const drain = t.mock.method(worker, 'drainOnce', async () => ({ reclaimed: 0, processed: 1 }));
  const leads = t.mock.method(worker, 'leadPollingOnce', async () => {});
  const sheets = t.mock.method(worker, 'sheetPollingOnce', async () => ({}));
  const interviews = t.mock.method(worker, 'interviewsOnce', async () => ({}));
  const thanks = t.mock.method(require('../services/reminders'), 'thankOnce', async () => { throw new Error('made-up failure'); });
  const previous = process.env.CRON_SECRET;
  t.after(() => {
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  });
  const auth = { authorization: `Bearer ${SECRET}` };

  await withServer(async (base) => {
    delete process.env.CRON_SECRET;
    assert.equal((await fetch(`${base}/analysis`, { headers: auth })).status, 401);

    process.env.CRON_SECRET = 'too-short';
    assert.equal((await fetch(`${base}/analysis`, { headers: { authorization: 'Bearer too-short' } })).status, 401);

    process.env.CRON_SECRET = SECRET;
    assert.equal((await fetch(`${base}/analysis`)).status, 401);
    assert.equal((await fetch(`${base}/analysis`, { headers: { authorization: 'Bearer wrong' } })).status, 401);
    assert.equal(drain.mock.callCount(), 0);

    const ok = await fetch(`${base}/analysis`, { headers: auth });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { success: true, reclaimed: 0, processed: 1 });
    assert.equal((await fetch(`${base}/leads`, { headers: auth })).status, 200);
    assert.equal(leads.mock.callCount(), 1);
    assert.equal((await fetch(`${base}/sheets`, { headers: auth })).status, 200);
    assert.equal((await fetch(`${base}/interviews`, { headers: auth })).status, 200);
    assert.deepEqual([sheets.mock.callCount(), thanks.mock.callCount(), interviews.mock.callCount()], [1, 1, 1]); // scoring runs even when the thank-yous fail

    assert.equal((await fetch(`${base}/toString`, { headers: auth })).status, 404);
    assert.equal((await fetch(`${base}/unknown`, { headers: auth })).status, 404);
  });
});

test('a failing cron task answers 500 without its error text', async (t) => {
  t.mock.method(worker, 'retentionOnce', async () => { throw new Error('private detail'); });
  t.mock.method(console, 'error', () => {});
  process.env.CRON_SECRET = SECRET;
  t.after(() => { delete process.env.CRON_SECRET; });

  await withServer(async (base) => {
    const res = await fetch(`${base}/retention`, { headers: { authorization: `Bearer ${SECRET}` } });
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { success: false });
  });
});

test('every scheduled path has a task', () => {
  const { crons } = require('../vercel.json');
  const source = require('node:fs').readFileSync(require.resolve('../routes/cronRoutes'), 'utf8');
  for (const { path } of crons) assert.match(source, new RegExp(`\\n  ${path.split('/').pop()}: \\(\\) =>`));
  assert.equal(crons.length, 6);
});

test('an interview pass sends invites, scores and tidies up, and reports a failed part', async (t) => {
  const queues = { queued: [{ id: 'a' }, { id: 'b' }], submitted: [{ id: 'c' }] };
  t.mock.method(VideoInterviewRepo, 'claim', async (status) => queues[status].shift() || null);
  const invite = t.mock.method(Interviews, 'handleInvite', async () => {});
  const score = t.mock.method(Interviews, 'handleEvaluation', async () => {});
  const sweep = t.mock.method(Interviews, 'sweep', async () => {});
  t.mock.method(console, 'error', () => {});
  assert.deepEqual(await worker.interviewsOnce(), { invites: 2, scored: 1 });
  assert.equal(invite.mock.callCount(), 2);
  assert.ok(score.mock.calls[0].arguments[1].hardStopAt < Date.now() + 300000);

  queues.queued.push({ id: 'd' });
  sweep.mock.mockImplementation(async () => { throw new Error('down'); });
  await assert.rejects(worker.interviewsOnce());
  assert.equal(invite.mock.callCount(), 3); // the other parts still ran
});

test('a pass with no time left claims no interview and opens no sheet', async (t) => {
  const claim = t.mock.method(VideoInterviewRepo, 'claim', async () => null);
  t.mock.method(Interviews, 'sweep', async () => {});
  await worker.interviewsOnce({ inviteMs: 0, scoreMs: 0 });
  assert.equal(claim.mock.callCount(), 0);

  t.mock.method(SettingsRepo, 'get', async () => ({ googleServiceAccount: 'x' }));
  t.mock.method(JobRepo, 'listWithGoogleSheet', async () => [{ _id: 'j' }]);
  const sync = t.mock.method(SheetImport, 'syncGoogleSheet', async () => null);
  await worker.sheetPollingOnce({ budgetMs: 0 });
  assert.equal(sync.mock.callCount(), 0);
});
