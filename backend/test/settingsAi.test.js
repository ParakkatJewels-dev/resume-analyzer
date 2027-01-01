const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');

process.env.SUPABASE_URL = 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
delete process.env.NVIDIA_NIM_MODEL;
delete process.env.GEMINI_MODEL;

const { updateSettings } = require('../controllers/settingsController');
const SettingsRepo = require('../models/settingsRepo');
const AuditRepo = require('../models/auditRepo');
const AIService = require('../services/aiService');
const CandidateRepo = require('../models/candidateRepo');

beforeEach((t) => {
  t.mock.method(SettingsRepo, 'get', async () => ({ aiProvider: 'mock', aiModel: '' }));
  t.mock.method(SettingsRepo, 'update', async (patch) => patch);
  t.mock.method(AuditRepo, 'log', async () => {});
  t.mock.method(CandidateRepo, 'takeDailySlot', async () => 1); // within the daily AI limit
  t.mock.method(axios, 'get', async () => { throw new Error('Expected an authenticated completion'); });
});

async function saveKey(aiApiKey, aiModel) {
  const res = {
    status(code) { this.statusCode = code; return this; },
    json(body) { return body; },
  };
  return updateSettings({ user: { id: 'admin', role: 'Admin' }, body: { aiApiKey, aiModel } }, res);
}

const nvidia = {
  name: 'nvidia', key: 'nvapi-example', model: 'google/gemma-3-12b-it',
  url: 'https://integrate.api.nvidia.com/v1/chat/completions',
  response: { choices: [{ message: { content: '{"aiAnalysis":{"overallScore":75}}' } }] },
};
const gemini = {
  name: 'gemini', key: 'AQ.example', model: 'gemini-3.5-flash',
  url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent',
  response: { candidates: [{ content: { parts: [{ text: '{"aiAnalysis":{"overallScore":75}}' }] } }] },
};

for (const provider of [nvidia, gemini]) {
  test(`saving a ${provider.name} key probes the selected model used for resume analysis`, async (t) => {
    const http = t.mock.method(axios, 'post', async () => ({ data: provider.response }));
    const saved = await saveKey(provider.key, provider.model);
    assert.equal(saved.success, true, saved.message);
    assert.equal(http.mock.callCount(), 1);
    const patch = SettingsRepo.update.mock.calls[0].arguments[0];
    assert.equal(patch.aiModel, provider.model);
    const result = await AIService.analyzeResume('Example resume', { requiredSkills: [] }, {
      provider: patch.aiProvider, apiKey: patch.aiApiKey, model: patch.aiModel,
    });
    assert.equal(result.aiAnalysis.overallScore, 75);
    assert.equal(http.mock.callCount(), 2);

    for (const call of http.mock.calls) {
      const [url, body, { headers }] = call.arguments;
      assert.equal(url, provider.url);
      if (provider === nvidia) {
        assert.equal(body.model, provider.model);
        assert.equal(headers.Authorization, `Bearer ${provider.key}`);
      } else {
        assert.equal(headers['x-goog-api-key'], provider.key);
      }
    }
    const probe = http.mock.calls[0].arguments[1];
    assert.equal(provider === nvidia ? probe.max_tokens : probe.generationConfig.maxOutputTokens, 1);
  });
}

test('saving an NVIDIA key clears retired and cross-provider selections and probes the default', async (t) => {
  const http = t.mock.method(axios, 'post', async () => ({ data: nvidia.response }));
  for (const stale of ['meta/llama-3.1-70b-instruct', 'gemini-3.5-flash']) {
    const saved = await saveKey(nvidia.key, stale);
    assert.equal(saved.success, true, saved.message);
    assert.equal(saved.data.aiModel, '');
    assert.equal(SettingsRepo.update.mock.calls.at(-1).arguments[0].aiModel, '');
    assert.equal(http.mock.calls.at(-1).arguments[1].model, 'mistralai/mistral-large-4-1t-a52b');
  }
});

for (const [provider, status, code] of [
  [nvidia, 410, 'AI_MODEL_UNAVAILABLE'], [gemini, 404, 'AI_MODEL_UNAVAILABLE'],
  [nvidia, 401, 'AI_KEY_INVALID'], [gemini, 429, 'AI_RATE_LIMIT'],
]) {
  test(`a ${provider.name} ${status} on save returns ${code} and leaves settings untouched`, async (t) => {
    t.mock.method(axios, 'post', async () => {
      const error = new Error(`Request failed with status code ${status}`);
      error.response = { status, data: {} };
      throw error;
    });
    const saved = await saveKey(provider.key, provider.model);
    assert.equal(saved.success, false);
    assert.equal(saved.code, code);
    assert.equal(SettingsRepo.update.mock.callCount(), 0);
    if (code === 'AI_MODEL_UNAVAILABLE') assert.ok(saved.message.includes(provider.model));
  });
}

test('a model retired after saving is identified on a resume analysis request', async (t) => {
  t.mock.method(axios, 'post', async () => {
    const err = new Error('Request failed with status code 410');
    err.response = { status: 410, data: { title: 'Gone', detail: 'Model has reached its end of life.' } };
    throw err;
  });
  await assert.rejects(
    AIService.analyzeResume('Example resume', { requiredSkills: [] }, { apiKey: nvidia.key, model: nvidia.model }),
    { code: 'AI_MODEL_UNAVAILABLE' }
  );
});
