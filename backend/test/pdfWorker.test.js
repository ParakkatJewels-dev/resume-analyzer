// On Vercel the PDF reader's helper file is not beside its code, so every PDF
// failed there while working everywhere else. The helper must be loaded explicitly.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PDFParse } = require('pdf-parse');
const Parser = require('../services/parserService');

const PDF = Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 62>>stream
BT /F1 12 Tf 20 200 Td (Made up resume text for a test) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>`);

test('a PDF is read with the helper loaded from the package, not from a file beside it', async (t) => {
  const set = t.mock.method(PDFParse, 'setWorker');
  assert.equal(await Parser.parsePDF(PDF), 'Made up resume text for a test');
  assert.match(set.mock.calls[0].arguments[0], /^data:text\/javascript;base64,/);
});
