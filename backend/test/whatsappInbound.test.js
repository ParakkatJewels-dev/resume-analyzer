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
const ChatFileRepo = require('../models/chatFileRepo');
const ResumeFiles = require('../services/resumeFiles');
const { REPLIES, PER_SENDER_A_DAY, TOTAL_A_DAY } = require('../services/whatsappInbound');
const { receiveWhatsAppWebhook, getLeadByToken } = require('../controllers/publicController');

const OURS = 'our-number-id';
const settings = {
  whatsappAccessToken: 't', whatsappPhoneNumberId: OURS, whatsappTemplateName: 'resume_request',
  whatsappInterviewTemplateName: 'video_interview_invite', whatsappAppSecret: 'secret', whatsappVerifyToken: 'v',
};

let posts;
let touched;
let waiting; // chat files saved, by message ID
let media; // the bytes Meta hands over, or an Error
let used;
const PDF = Buffer.from('%PDF-1.7\nmade-up');
beforeEach(() => {
  waiting = new Map(); media = PDF; used = {};
  posts = [];
  touched = [];
  mock.method(SettingsRepo, 'get', async () => settings);
  mock.method(axios, 'post', async (url, body) => { posts.push(body); return { data: { messages: [{ id: 'wamid' }] } }; });
  mock.method(console, 'error', () => {});
  mock.method(axios, 'get', async (url) => {
    if (media instanceof Error) throw media;
    return url.startsWith('https://graph.facebook.com/') ? { data: { url: 'https://media.example.test/x' } } : { data: media };
  });
  // Reading or changing any candidate is a failure.
  for (const [label, target] of [['candidate', CandidateRepo]]) {
    for (const key of Object.getOwnPropertyNames(target)) {
      if (typeof target[key] === 'function' && key !== 'prototype') {
        mock.method(target, key, async () => { touched.push(`${label}.${key}`); return null; });
      }
    }
  }
  mock.method(CandidateRepo, 'takeDailySlot', async (bucket) => { used[bucket] = (used[bucket] || 0) + 1; return used[bucket]; });
  mock.method(StorageService, 'uploadResume', async (_, name) => ({ url: `stored/${name}` }));
  mock.method(ChatFileRepo, 'claim', async (f) => {
    if (waiting.has(f.messageId)) return null;
    waiting.set(f.messageId, { ...f, url: null, open: true });
    return f.messageId;
  });
  mock.method(ChatFileRepo, 'setFile', async (id, url) => { waiting.get(id).url = url; return true; });
  mock.method(ChatFileRepo, 'close', async (id) => { waiting.get(id).open = false; return true; });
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
let nextId = 0;
const file = (from, extra = {}) => ({ id: `wamid-${nextId += 1}`, from, type: 'document', document: { id: 'm', filename: 'cv.pdf' }, ...extra });

for (const [label, from, extra] of [
  ['a number that is on an application (it may be spoofed)', '919800000000'],
  ['a number shared by several applicants', '919800000001'],
  ['a reassigned number answering our own message', '919800000002', { context: { from: 'us', id: 'wamid' } }],
  ['a foreign number with the same last ten digits', '449800000000'],
  ['a number nobody applied with', '15550000000'],
]) {
  test(`a file from ${label} stays unlinked and gets the same neutral reply`, async () => {
    await deliver([file(from, extra)]);
    assert.deepEqual(touched, []); // no applicant was looked up or changed
    assert.deepEqual([...waiting.values()].map((f) => [f.fromPhone, f.url, f.open]), [[from, 'stored/chat.pdf', true]]);
    assert.deepEqual(posts.map((p) => p.text.body), [REPLIES.received]);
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
  assert.equal(waiting.size, 1);
});

test('the same message delivered twice is taken once and answered once', async () => {
  const m = file('919800000000');
  await deliver([m]);
  await deliver([m]);
  assert.deepEqual([waiting.size, posts.length, StorageService.uploadResume.mock.callCount()], [1, 1, 1]);
});

test('a forged webhook is refused before anything is read', async () => {
  const body = { entry: [{ changes: [{ value: { metadata: { phone_number_id: OURS }, messages: [file('919800000000')] } }] }] };
  let status;
  await receiveWhatsAppWebhook({ rawBody: Buffer.from(JSON.stringify(body)), body, get: () => 'sha256=00' }, { sendStatus: (s) => { status = s; } });
  assert.deepEqual([status, waiting.size, posts.length, axios.get.mock.callCount()], [403, 0, 0, 0]);
});

test('a program, a web page or an unknown file is never stored, whatever it is called', async () => {
  for (const bytes of [Buffer.from('MZ\0\0\0\0'), Buffer.from('<html><script>1</script>'), Buffer.from('504B030400000000', 'hex')]) {
    media = bytes;
    await deliver([file('919800000000')]);
  }
  assert.equal(StorageService.uploadResume.mock.callCount(), 0);
  assert.ok([...waiting.values()].every((f) => !f.open));
  assert.deepEqual(posts.map((p) => p.text.body), Array(3).fill(REPLIES.badType));
});

test('limits: per sender and in total; if they cannot be checked nothing is downloaded', async () => {
  for (let i = 0; i <= PER_SENDER_A_DAY; i += 1) await deliver([file('919800000000')]);
  assert.deepEqual([StorageService.uploadResume.mock.callCount(), posts.at(-1).text.body], [PER_SENDER_A_DAY, REPLIES.limit]);
  assert.ok(Object.keys(used).every((k) => !k.includes('9198'))); // the number itself is not kept
  used['chat-files'] = TOTAL_A_DAY;
  await deliver([file('919800000001')]);
  assert.equal(posts.at(-1).text.body, REPLIES.limit);
  const before = axios.get.mock.callCount();
  mock.method(CandidateRepo, 'takeDailySlot', async () => { throw new Error('offline'); });
  await deliver([file('919800000002')]);
  assert.deepEqual([axios.get.mock.callCount(), posts.at(-1).text.body], [before, REPLIES.failed]);
});

test('a failed download stays visible to staff, and a stored file that was not recorded is removed', async () => {
  media = new Error('offline');
  await deliver([file('919800000000')]);
  const [lost] = waiting.values();
  assert.deepEqual([lost.url, lost.open, posts[0].text.body], [null, true, REPLIES.failed]);
  media = PDF;
  const removed = mock.method(ResumeFiles, 'removeUnused', async () => ({}));
  mock.method(ChatFileRepo, 'setFile', async () => { throw new Error('offline'); });
  await deliver([file('919800000001')]);
  assert.deepEqual(removed.mock.calls[0].arguments[0], ['stored/chat.pdf']);
  assert.equal(posts[1].text.body, REPLIES.failed);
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
