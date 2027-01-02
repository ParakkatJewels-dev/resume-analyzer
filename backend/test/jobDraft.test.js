const test = require('node:test');
const assert = require('node:assert/strict');
const AIService = require('../services/aiService');
const Ai = require('../services/interviewAi');
const { audioType, transcribeBrief, draftJob } = require('../services/jobDraft');

const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(2000)]);

test('only real recordings are accepted as a voice note', async (t) => {
  assert.equal(audioType(webm), 'video/webm');
  assert.equal(audioType(Buffer.concat([Buffer.from('\0\0\0\x18ftypmp42', 'latin1'), Buffer.alloc(2000)])), 'video/mp4');
  for (const bad of [Buffer.alloc(0), webm.subarray(0, 100), Buffer.alloc(3000), Buffer.from('<html>'.repeat(500))]) assert.equal(audioType(bad), null);
  const transcribe = t.mock.method(Ai, 'transcribe', async () => 'words');
  await assert.rejects(transcribeBrief({}, Buffer.alloc(3000)), { status: 400 });
  t.mock.method(Ai, 'transcriptionTarget', () => null);
  await assert.rejects(transcribeBrief({}, webm), { status: 422 });
  assert.equal(transcribe.mock.callCount(), 0);
});

test('silence is reported instead of an empty description', async (t) => {
  t.mock.method(Ai, 'transcriptionTarget', () => ({}));
  const transcribe = t.mock.method(Ai, 'transcribe', async () => '');
  await assert.rejects(transcribeBrief({}, webm), /could not hear/);
  transcribe.mock.mockImplementation(async () => 'I need a seller');
  assert.equal(await transcribeBrief({}, webm), 'I need a seller');
});

test('a draft fills the form, and says what is missing or was left out', async (t) => {
  const ai = t.mock.method(AIService, 'completeJson', async () => ({
    title: 'Sales Executive', description: 'Sell rings.', requiredSkills: ['Sales'], employmentType: 'nonsense', missing: ['What is the salary?'], leftOut: ['age under 25'],
  }));
  const { job, missing, leftOut } = await draftJob({}, 'I need a young seller', ['Sales', 'Accounts']);
  assert.deepEqual([job.title, job.salaryRange, job.experience, job.employmentType], ['Sales Executive', '', '', 'Full-time']);
  assert.deepEqual([missing, leftOut], [['What is the salary?'], ['age under 25']]);
  assert.match(ai.mock.calls[0].arguments[0], /Never invent facts/);
  assert.match(ai.mock.calls[0].arguments[0], /Sales, Accounts/);
  ai.mock.mockImplementation(async () => ({}));
  await assert.rejects(draftJob({}, 'something unclear'), { status: 422 });
});
