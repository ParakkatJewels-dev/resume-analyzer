const { test } = require('node:test');
const assert = require('node:assert/strict');

const { parseSheetUrl, parseServiceAccount } = require('../services/googleSheetsService');
const { cleanPhone, mapHeaders } = require('../services/sheetImport');

test('parseSheetUrl reads the sheet and tab from a copied address', () => {
  const id = '1abcdefghijklmnopqrstuvwxyz';
  assert.deepEqual(parseSheetUrl(`https://docs.google.com/spreadsheets/d/${id}/edit?gid=42#gid=42`), { sheetId: id, gid: '42' });
  assert.deepEqual(parseSheetUrl(`https://docs.google.com/spreadsheets/d/${id}/edit`), { sheetId: id, gid: null });
  assert.throws(() => parseSheetUrl('https://example.com/sheet'), /full Google Sheet link/);
});

test('parseServiceAccount rejects anything but a service account key', () => {
  assert.throws(() => parseServiceAccount('nope'), /not a valid/);
  assert.throws(() => parseServiceAccount('{"type":"authorized_user"}'), /not a Google service account/);
});

test('cleanPhone handles Meta lead-sheet numbers and bare Indian mobiles', () => {
  assert.equal(cleanPhone('p:+919811111111'), '+919811111111');
  assert.equal(cleanPhone('98222 22222'), '+919822222222');
  assert.equal(cleanPhone('+6591234567'), '+6591234567');
  assert.equal(cleanPhone(''), '');
});

test('the headings of a Meta lead sheet are recognised', () => {
  const cols = mapHeaders(['id', 'created_time', 'ad_name', 'full_name', 'phone_number', 'email']);
  assert.equal(cols.name, 3);
  assert.equal(cols.phone, 4);
  assert.equal(cols.email, 5);
});
