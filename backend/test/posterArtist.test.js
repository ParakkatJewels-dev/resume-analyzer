const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const AiBudget = require('../services/aiBudget');
const SettingsRepo = require('../models/settingsRepo');
const upload = require('../middleware/upload');
const { posterFromReference } = require('../controllers/jobController');
const { make } = require('../services/posterArtist');

const JPG = Buffer.from('ffd8ffe000104a464946', 'hex');
const PNG = Buffer.from('89504e470d0a1a0a00000000', 'hex');
const settings = { aiApiKey: 'AIza-made-up', aiProvider: 'gemini', aiModel: '' };
const body = { headline: 'We’re Hiring', title: 'Sales Executive', location: 'Kochi', salary: '₹18,000–₹25,000', experience: '1+ years', contact: 'Apply: example.test/careers', points: 'Good Malayalam\nFriendly', size: 'status', wish: 'use green' };
const drawn = (data = JPG) => ({ data: { steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'image', mime_type: 'image/jpeg', data: data.toString('base64') }] }] } });
const read = (text) => ({ data: { candidates: [{ content: { parts: [{ text: JSON.stringify({ text }) }] } }] } });
const ALL = 'WE’RE HIRING\nSales  Executive Kochi ₹18,000–₹25,000 1+ Years\nGood Malayalam • Friendly\nApply: example.test/careers';

let replies; let sent;
beforeEach(() => {
  replies = [drawn(), read(ALL)]; sent = [];
  mock.method(AiBudget, 'post', async (url, payload, options) => { sent.push({ url, payload, options }); const r = replies.shift(); if (r instanceof Error) throw r; return r; });
  mock.method(SettingsRepo, 'get', async () => settings);
  mock.method(console, 'error', () => {});
});
afterEach(() => mock.restoreAll());

test('the reference, the photo and the exact words are sent, and Google is told not to keep them', async () => {
  const { image, mime, check } = await make(settings, { reference: JPG, photo: PNG, body });
  assert.deepEqual([image.equals(JPG), mime, check], [true, 'image/jpeg', []]);
  const { payload, options, url } = sent[0];
  assert.equal(payload.store, false);
  assert.ok(!url.includes('AIza') && options.headers['x-goog-api-key'] === 'AIza-made-up');
  assert.deepEqual(payload.input.map((p) => p.mime_type || p.type), ['text', 'image/jpeg', 'image/png']);
  assert.equal(payload.response_format.aspect_ratio, '9:16');
  for (const word of ['"Sales Executive"', '"₹18,000–₹25,000"', '"Friendly"', 'use green', 'OUR PHOTO']) assert.ok(payload.input[0].text.includes(word), word);
  assert.ok(!JSON.stringify(sent[1].payload).includes('Sales Executive'), 'the reader is not told the answer');
});

test('a wrong salary or a missing point is reported', async () => {
  replies = [drawn(), read(ALL.replace('25,000', '52,000').replace('Friendly', 'Freindly'))];
  assert.deepEqual((await make(settings, { reference: JPG, body })).check, ['salary', 'points']);
});

test('the poster is still given when its words cannot be checked', async () => {
  replies = [drawn(), new Error('busy')];
  assert.equal((await make(settings, { reference: JPG, body })).check, null);
});

test('nothing is paid for without a usable picture, a title or a Gemini key', async () => {
  await assert.rejects(make(settings, { body }), { status: 400 });
  await assert.rejects(make(settings, { reference: Buffer.from('<svg onload=1>'), body }), { status: 400 });
  await assert.rejects(make(settings, { reference: JPG, body: { ...body, title: ' ' } }), { status: 400 });
  await assert.rejects(make({ aiApiKey: 'sk-made-up' }, { reference: JPG, body }), { status: 422 });
  assert.equal(sent.length, 0);
});

test('a refusal, an odd reply or a full day gives a clear error and is never retried', async () => {
  replies = [{ data: { steps: [{ type: 'model_output', content: [{ type: 'text', text: 'no' }] }] } }];
  await assert.rejects(make(settings, { reference: JPG, body }), { status: 422 });
  replies = [drawn(Buffer.from('not a picture'))];
  await assert.rejects(make(settings, { reference: JPG, body }), { status: 502 });
  replies = [Object.assign(new Error('The daily AI limit has been reached.'), { status: 503 })];
  await assert.rejects(make(settings, { reference: JPG, body }), { status: 503 });
  assert.equal(sent.length, 3);
});

test('over the web: the picture comes back with its check, and other files are refused', async () => {
  const app = express();
  app.post('/p', upload.posterPictures, posterFromReference);
  app.use((err, req, res, next) => res.status(400).json({ message: err.message })); // eslint-disable-line no-unused-vars
  const server = http.createServer(app);
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const post = (file, type) => { const form = new FormData(); Object.entries(body).forEach(([k, v]) => form.append(k, v)); form.append('reference', new Blob([file], { type }), 'r.jpg'); return fetch(`http://127.0.0.1:${server.address().port}/p`, { method: 'POST', body: form }); };
  try {
    const ok = await post(JPG, 'image/jpeg');
    assert.deepEqual([ok.status, ok.headers.get('content-type'), ok.headers.get('x-poster-check')], [200, 'image/jpeg', 'ok']);
    assert.ok(Buffer.from(await ok.arrayBuffer()).equals(JPG));
    assert.equal((await post(JPG, 'image/svg+xml')).status, 400);
    assert.equal((await post(Buffer.from('MZ-program'), 'image/jpeg')).status, 400);
    assert.equal((await post(Buffer.alloc(2 * 1024 * 1024 + 10), 'image/jpeg')).status, 400);
    assert.equal(sent.length, 2);
  } finally { server.close(); }
});
