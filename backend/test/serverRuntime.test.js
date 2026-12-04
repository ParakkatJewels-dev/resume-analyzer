const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

test('Vercel can import and serve the API without starting a second server or worker', async (t) => {
  process.env.NODE_ENV = 'test';
  process.env.VERCEL = '1';
  process.env.RUN_WORKER = 'true';
  process.env.SUPABASE_URL = 'http://127.0.0.1:1';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only';

  const worker = t.mock.method(require('../services/analysisWorker'), 'start', async () => {});
  const keepalive = t.mock.method(require('../keepalive'), 'start', () => {});
  const listen = t.mock.method(http.Server.prototype, 'listen', () => assert.fail('API bound a port on import'));
  const app = require('../server');
  listen.mock.restore();
  assert.equal(typeof app, 'function');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/settings`);
  assert.equal(res.status, 401);
  assert.equal(worker.mock.callCount(), 0);
  assert.equal(keepalive.mock.callCount(), 0);
});
