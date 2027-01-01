const { test } = require('node:test');
const assert = require('node:assert');
const { sniff, matchesExtension, mimeFor } = require('../utils/fileType');

const bytes = (...b) => Buffer.from(b);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj');
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0);
const JPG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0);
const ZIP = bytes(0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0); // .docx is a zip
const zipOf = (name, size = 1000) => { // just the index of a zip: one entry
  const entry = Buffer.alloc(46); entry.write('504B0102', 'hex'); entry.writeUInt32LE(size, 24);
  return Buffer.concat([ZIP, entry, Buffer.from(name)]);
};
const DOCX = zipOf('word/document.xml');
const OLE = bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1); // legacy .doc
const RTF = Buffer.from('{\\rtf1\\ansi');
const EXE = bytes(0x4d, 0x5a, 0x90, 0x00, 0, 0); // 'MZ' Windows PE
const TXT = Buffer.from('Jane Doe\nSenior Engineer\nExperience: ...');

test('sniff: recognizes known signatures', () => {
  assert.strictEqual(sniff(PDF), 'pdf');
  assert.strictEqual(sniff(PNG), 'png');
  assert.strictEqual(sniff(JPG), 'jpg');
  assert.strictEqual(sniff(ZIP), 'zip');
  assert.strictEqual(sniff(OLE), 'ole');
  assert.strictEqual(sniff(RTF), 'rtf');
  assert.strictEqual(sniff(EXE), null); // unknown → null
});

test('matchesExtension: genuine files pass', () => {
  assert.ok(matchesExtension(PDF, '.pdf'));
  assert.ok(matchesExtension(PNG, '.png'));
  assert.ok(matchesExtension(JPG, '.jpeg'));
  assert.ok(matchesExtension(DOCX, '.docx'));
  assert.ok(matchesExtension(OLE, '.doc'));
  assert.ok(matchesExtension(RTF, '.rtf'));
});

test('matchesExtension: rejects a spoofed extension (malware renamed cv.pdf)', () => {
  assert.strictEqual(matchesExtension(EXE, '.pdf'), false);
  assert.strictEqual(matchesExtension(EXE, '.docx'), false);
  assert.strictEqual(matchesExtension(EXE, '.png'), false);
  assert.strictEqual(matchesExtension(PNG, '.jpg'), false); // png bytes, jpg ext
});

test('matchesExtension: text must be text, and unknown types are refused', () => {
  assert.ok(matchesExtension(TXT, '.txt'));
  assert.ok(matchesExtension(Buffer.from('\ufeffRésumé', 'utf16le'), '.txt'));
  for (const b of [EXE, PDF, ZIP]) assert.strictEqual(matchesExtension(b, '.txt'), false);
  for (const ext of ['.html', '.exe', '', undefined]) assert.strictEqual(matchesExtension(TXT, ext), false);
});

test('matchesExtension: refuses other zips, macros and files that unpack too large', () => {
  assert.strictEqual(matchesExtension(ZIP, '.docx'), false);
  assert.strictEqual(matchesExtension(zipOf('xl/workbook.xml'), '.docx'), false);
  assert.strictEqual(matchesExtension(Buffer.concat([DOCX, Buffer.from('word/vbaProject.bin')]), '.docx'), false);
  assert.strictEqual(matchesExtension(zipOf('word/document.xml', 2 ** 31), '.docx'), false);
  assert.strictEqual(matchesExtension(Buffer.concat([OLE, Buffer.from('_VBA_PROJECT', 'utf16le')]), '.doc'), false);
});

test('mimeFor: comes from the checked extension, so a file is never served as a web page', () => {
  assert.strictEqual(mimeFor('.PDF'), 'application/pdf');
  assert.strictEqual(mimeFor('.txt'), 'text/plain');
  assert.strictEqual(mimeFor('.html'), 'application/octet-stream');
});

test('matchesExtension: a real Word file passes', async () => {
  const zip = new (require('jszip'))();
  zip.file('[Content_Types].xml', '<Types/>');
  zip.file('word/document.xml', '<w:document/>');
  assert.ok(matchesExtension(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), '.docx'));
});
