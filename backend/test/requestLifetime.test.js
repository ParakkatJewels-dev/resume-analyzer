const { test } = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';

const { getClient } = require('../config/supabase');
const AuditRepo = require('../models/auditRepo');
const JobRepo = require('../models/jobRepo');
const NotificationRepo = require('../models/notificationRepo');
const Email = require('../services/emailService');
const Embedding = require('../services/embeddingService');
const { createJob } = require('../controllers/jobController');
const { createNotification } = require('../controllers/notificationController');
const geo = require('../utils/geocode');

function captureWaitUntil(t) {
  const key = Symbol.for('@vercel/request-context');
  const previous = globalThis[key];
  const work = [];
  globalThis[key] = { get: () => ({ waitUntil: (promise) => work.push(promise) }) };
  t.after(() => {
    if (previous === undefined) delete globalThis[key];
    else globalThis[key] = previous;
  });
  return work;
}

function response() {
  return {
    status(code) { this.code = code; return this; },
    json(body) { return body; },
  };
}

test('job creation registers both the audit insert and embedding update before responding', async (t) => {
  const work = captureWaitUntil(t);
  const job = { _id: 'job', title: 'Designer' };
  t.mock.method(JobRepo, 'create', async () => job);
  const update = t.mock.method(JobRepo, 'setEmbedding', async () => {});
  let finishEmbedding;
  t.mock.method(Embedding, 'embedJob', () => new Promise((resolve) => { finishEmbedding = resolve; }));
  let finishInsert;
  t.mock.method(getClient(), 'from', () => ({
    insert: () => new Promise((resolve) => { finishInsert = resolve; }),
  }));
  const res = response();
  const result = await createJob({ user: { id: 'admin' }, body: {} }, res);
  assert.equal(res.code, 201);
  assert.equal(result.data, job);
  assert.equal(work.length, 2);
  assert.equal(update.mock.callCount(), 0);
  finishInsert({ error: null });
  finishEmbedding({ vector: [1], model: 'test' });
  await Promise.all(work);
  assert.deepEqual(update.mock.calls[0].arguments, ['job', [1], 'test']);
});

test('an audit insert error from Supabase is logged and handled', async (t) => {
  const work = captureWaitUntil(t);
  const logged = t.mock.method(console, 'error', () => {});
  t.mock.method(getClient(), 'from', () => ({ insert: async () => ({ error: { message: 'unavailable' } }) }));
  assert.equal(AuditRepo.log(null, 'test'), work[0]);
  await work[0];
  assert.deepEqual(logged.mock.calls[0].arguments, ['Audit log write failed:', 'unavailable']);
});

test('notification creation responds while recipient lookup and email delivery remain tracked', async (t) => {
  const work = captureWaitUntil(t);
  t.mock.method(NotificationRepo, 'create', async () => ({ id: 'notice' }));
  let finishLookup;
  t.mock.method(NotificationRepo, 'resolveRecipientEmails', () => new Promise((resolve) => { finishLookup = resolve; }));
  t.mock.method(Email, 'isConfigured', () => true);
  const send = t.mock.method(Email, 'sendNotification', async () => {});
  const res = response();
  await createNotification({ user: { id: 'admin' }, body: { message: 'Hello', targetType: 'all' } }, res);
  assert.equal(res.code, 201);
  assert.equal(work.length, 1);
  assert.equal(send.mock.callCount(), 0);
  finishLookup(['recipient@example.org']);
  await work[0];
  assert.equal(send.mock.callCount(), 1);
});

test('overlapping geocode requests share a bounded warm batch and can resume the queue', async (t) => {
  const work = captureWaitUntil(t);
  const original = process.env.VERCEL;
  process.env.VERCEL = '1';
  t.after(() => {
    if (original === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = original;
  });
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  geo.__setGeocoder({ geocode: async () => {
    now += 20_000;
    return [{ latitude: 1, longitude: 2 }];
  } });
  t.after(() => geo.__setGeocoder(null));
  // The production throttle timer is unreferenced. Keep Node alive for the
  // duration of the mocked request just as a real server would.
  const keepAlive = setInterval(() => {}, 5000);
  t.after(() => clearInterval(keepAlive));
  geo.warm(['first', 'second']);
  geo.warm(['first', 'second']);
  assert.equal(work.length, 2);
  assert.equal(work[0], work[1]);
  await work[0];
  assert.deepEqual(geo.peek('first'), { lat: 1, lon: 2 });
  assert.equal(geo.peek('second'), undefined);
  geo.warm(['second']);
  await work[2];
  assert.deepEqual(geo.peek('second'), { lat: 1, lon: 2 });
});
