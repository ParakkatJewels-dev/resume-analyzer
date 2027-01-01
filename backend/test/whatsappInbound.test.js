const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const axios = require('axios');

process.env.SUPABASE_URL = 'http://127.0.0.1';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only';

const CandidateRepo = require('../models/candidateRepo');
const SettingsRepo = require('../models/settingsRepo');
const JobRepo = require('../models/jobRepo');
const StorageService = require('../services/storageService');
const WhatsApp = require('../services/whatsappService');
const { FILE_REPLY } = require('../services/whatsappInbound');
const { receiveWhatsAppWebhook, getLeadByToken } = require('../controllers/publicController');

const OURS = 'our-number-id';
const settings = {
  whatsappAccessToken: 't', whatsappPhoneNumberId: OURS, whatsappTemplateName: 'resume_request',
  whatsappInterviewTemplateName: 'video_interview_invite', whatsappAppSecret: 'secret', whatsappVerifyToken: 'v',
};

let posts;
let touched;
beforeEach(() => {
  posts = [];
  touched = [];
  mock.method(SettingsRepo, 'get', async () => settings);
  mock.method(axios, 'post', async (url, body) => { posts.push(body); return { data: { messages: [{ id: 'wamid' }] } }; });
  mock.method(axios, 'get', async () => { touched.push('media download'); throw new Error('no downloads'); });
  // Reading or changing any candidate, or storing any file, is a failure.
  for (const [label, target] of [['candidate', CandidateRepo], ['storage', StorageService]]) {
    for (const key of Object.getOwnPropertyNames(target)) {
      if (typeof target[key] === 'function' && key !== 'prototype') {
        mock.method(target, key, async () => { touched.push(`${label}.${key}`); return null; });
      }
    }
  }
});
afterEach(() => mock.restoreAll());

// Send a correctly signed webhook through the real controller.
async function deliver(messages, phoneNumberId = OURS) {
  const body = { entry: [{ changes: [{ value: {
    metadata: { phone_number_id: phoneNumberId },
    contacts: [{ profile: { name: 'Claimed Name' } }],
    messages,
  } }] }] };
  const rawBody = Buffer.from(JSON.stringify(body));
  const signature = 'sha256=' + createHmac('sha256', 'secret').update(rawBody).digest('hex');
  const key = Symbol.for('@vercel/request-context');
  const previous = globalThis[key];
  const work = [];
  globalThis[key] = { get: () => ({ waitUntil: (p) => work.push(p) }) };
  try {
    let status;
    await receiveWhatsAppWebhook({ rawBody, body, get: () => signature }, { sendStatus: (s) => { status = s; } });
    assert.equal(status, 200);
    await Promise.all(work);
  } finally {
    if (previous === undefined) delete globalThis[key]; else globalThis[key] = previous;
  }
}
const file = (from, extra = {}) => ({ from, type: 'document', document: { id: 'm', filename: 'cv.pdf' }, ...extra });

for (const [label, from, extra] of [
  ['a number that is on an application (it may be spoofed)', '919800000000'],
  ['a number shared by several applicants', '919800000001'],
  ['a reassigned number answering our own message', '919800000002', { context: { from: 'us', id: 'wamid' } }],
  ['a foreign number with the same last ten digits', '449800000000'],
  ['a number nobody applied with', '15550000000'],
]) {
  test(`a file from ${label} stays unlinked and gets the same neutral reply`, async () => {
    await deliver([file(from, extra)]);
    assert.deepEqual(touched, []);
    assert.deepEqual(posts.map((p) => p.text.body), [FILE_REPLY]);
    assert.equal(posts[0].to, from);
  });
}

test('the bot does not chat, and ignores messages for other numbers in the business', async () => {
  await deliver([{ from: '919800000000', type: 'text', text: { body: 'Who applied?' } }]);
  await deliver([file('919800000000')], 'another-number-id');
  await deliver([file('919800000000')], undefined);
  await deliver([file('919800000000')], '');
  assert.deepEqual(touched, []);
  assert.equal(posts.length, 1); // only the default (our number) delivery
});

test('messages sent to a phone never carry the applicant name', async () => {
  await WhatsApp.sendResumeRequest(settings, { toPhone: '919800000000', name: 'Meera', jobTitle: 'Sales', uploadUrl: 'https://x/u/1' });
  await WhatsApp.sendInterviewInvite(settings, { toPhone: '919800000000', name: 'Meera', jobTitle: 'Sales', link: 'https://x/interview/1' });
  assert.equal(posts.length, 2);
  assert.doesNotMatch(JSON.stringify(posts), /Meera/);
});

test('the upload page does not reveal who the link was made for', async () => {
  mock.method(CandidateRepo, 'findByUploadToken', async () => ({ _id: 'c1', name: 'Meera', jobId: 'j', createdAt: new Date().toISOString(), requestedAt: new Date().toISOString() }));
  mock.method(JobRepo, 'findById', async () => ({ title: 'Sales' }));
  let reply;
  const res = { status() { return this; }, json(body) { reply = body; } };
  await getLeadByToken({ params: { token: 'x' } }, res);
  assert.equal(reply.success, true);
  assert.equal(reply.data.jobTitle, 'Sales');
  assert.doesNotMatch(JSON.stringify(reply), /Meera/);
});
