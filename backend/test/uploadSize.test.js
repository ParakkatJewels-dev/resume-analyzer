const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const upload = require('../middleware/upload');

const maxBytes = 10 * 1024 * 1024;

async function receiveFile(field, size) {
  const file = Buffer.alloc(size);
  file.write('%PDF-1.7\n');
  const form = new FormData();
  form.append(field, new Blob([file], { type: 'application/pdf' }), 'sample.pdf');
  const request = new Request('http://localhost/upload', { method: 'POST', body: form });
  const stream = Readable.fromWeb(request.body);
  stream.headers = { 'content-type': request.headers.get('content-type'), 'transfer-encoding': 'chunked' };
  await new Promise((resolve, reject) => {
    upload.single(field)(stream, {}, (err) => err ? reject(err) : resolve());
  });
  return stream.file.size;
}

for (const field of ['resume', 'poster']) {
  test(`multipart ${field} accepts exactly 10 MiB and rejects one extra byte`, async () => {
    assert.equal(await receiveFile(field, maxBytes), maxBytes);
    await assert.rejects(receiveFile(field, maxBytes + 1), { code: 'LIMIT_FILE_SIZE', field });
  });
}
