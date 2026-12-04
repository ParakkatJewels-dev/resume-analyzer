const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PDFParse } = require('pdf-parse');
const tesseract = require('tesseract.js');
const Parser = require('../services/parserService');

test('an image-only PDF renders one bounded page at a time without counting page-number text', async (t) => {
  const total = 27;
  t.mock.method(PDFParse.prototype, 'getText', async ({ pageJoiner }) => ({
    text: pageJoiner === '' ? '' : '-- 1 of 27 --\n'.repeat(total),
  }));
  t.mock.method(PDFParse.prototype, 'getInfo', async ({ first }) => {
    assert.equal(first, 15);
    return { pages: Array.from({ length: first }, (_, i) => ({ pageNumber: i + 1, width: 700, height: 4000 })) };
  });
  const shots = [];
  t.mock.method(PDFParse.prototype, 'getScreenshot', async ({ partial, scale, imageDataUrl }) => {
    assert.equal(partial.length, 1);
    assert.ok(4000 * scale <= 2400);
    assert.equal(imageDataUrl, false);
    shots.push(partial[0]);
    return { pages: [{ data: Buffer.from([partial[0]]) }] };
  });
  t.mock.method(tesseract, 'createWorker', async () => ({
    recognize: async (buffer) => ({ data: { text: `Text from page ${buffer[0]}` } }),
    terminate: async () => {},
  }));
  const text = await Parser.parsePDF(Buffer.from('%PDF-'));
  assert.equal(shots.length, 15);
  assert.match(text, /Text from page 15/);
});
