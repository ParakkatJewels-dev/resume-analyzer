const { test } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');

process.env.SUPABASE_URL = 'https://storage.example.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-storage-key';
process.env.SUPABASE_BUCKET = 'resumes';
const Storage = require('../services/storageService');
const root = 'https://storage.example.test/storage/v1/object/';
const key = 'resumes/staff/My%20CV.pdf';

test('private downloads resolve all stored URL formats to the authenticated endpoint', async (t) => {
  const get = t.mock.method(axios, 'get', async () => ({
    data: Buffer.from('document'), headers: { 'content-type': 'application/pdf' },
  }));
  for (const prefix of ['public/', 'authenticated/', 'sign/', '']) {
    const result = await Storage.downloadResume(root + prefix + key + '?token=expired');
    assert.equal(result.originalName, 'My CV.pdf');
    assert.equal(result.mimeType, 'application/pdf');
    assert.equal(result.buffer.toString(), 'document');
    const [url, config] = get.mock.calls.at(-1).arguments;
    assert.equal(url, root + 'authenticated/' + key);
    assert.equal(config.headers.Authorization, 'Bearer test-storage-key');
    assert.equal(config.headers.apikey, 'test-storage-key');
    assert.equal(config.maxContentLength, 15 * 1024 * 1024);
    assert.equal(config.maxRedirects, 0);
  }
});

test('legacy public references get fresh signed links and authenticated deletion', async (t) => {
  const signed = '/object/sign/' + key + '?token=fresh';
  const post = t.mock.method(axios, 'post', async () => ({ data: { signedURL: signed } }));
  assert.equal(await Storage.getSignedUrl(root + 'public/' + key), 'https://storage.example.test/storage/v1' + signed);
  const [url, body] = post.mock.calls[0].arguments;
  assert.equal(url, root + 'sign/' + key);
  assert.deepEqual(body, { expiresIn: 60 });
  const remove = t.mock.method(axios, 'delete', async () => ({}));
  assert.equal(await Storage.deleteResume(root + 'sign/' + key + '?token=old'), true);
  assert.equal(remove.mock.calls[0].arguments[0], root + key);
});

test('external sheet links remain browser-only and private access stays in the résumé bucket', async (t) => {
  const get = t.mock.method(axios, 'get', async () => assert.fail());
  const post = t.mock.method(axios, 'post', async () => assert.fail());
  const remove = t.mock.method(axios, 'delete', async () => assert.fail());
  const external = 'https://docs.example.test/shared/profile.pdf';
  assert.equal(await Storage.getSignedUrl(external), external);
  assert.equal(await Storage.getSignedUrl(root + 'public/other/test.pdf'), null);
  for (const ref of [external, root + 'public/other/test.pdf']) {
    await assert.rejects(Storage.downloadResume(ref), /untrusted URL/);
    assert.equal(await Storage.deleteResume(ref), false);
  }
  assert.equal(get.mock.callCount() + post.mock.callCount() + remove.mock.callCount(), 0);
});
