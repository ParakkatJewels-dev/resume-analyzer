const { test } = require('node:test');
const assert = require('node:assert/strict');
const logUrl = require('../utils/logUrl');

test('the log never holds private links, passwords or search text', () => {
  for (const [url, logged] of [
    ['/api/public/lead/made-up-token', '/api/public/lead/[link]'],
    ['/api/public/reply/made-up-token', '/api/public/reply/[link]'],
    ['/api/public/lead/made-up-token/resume?path=x', '/api/public/lead/[link]/resume'],
    ['/api/public/interview/made-up-token/start', '/api/public/interview/[link]/start'],
    ['/api/public/whatsapp/webhook?hub.verify_token=made-up', '/api/public/whatsapp/webhook'],
    ['/api/candidates/leads?search=Made%20Up', '/api/candidates/leads'],
    [undefined, ''],
  ]) assert.equal(logUrl(url), logged);
});
