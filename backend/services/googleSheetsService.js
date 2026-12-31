// Read-only Google Sheets client using a service account: the admin creates one,
// shares the leads sheet with its email address, and the sheet stays private.
const axios = require('axios');
const jwt = require('jsonwebtoken');
const AIService = require('./aiService');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
let cached = { email: '', token: '', expiresAt: 0 };

const problem = (message, status = 400) => Object.assign(new Error(message), { status, friendly: true });

function parseServiceAccount(json) {
  let key;
  try { key = JSON.parse(json); } catch { throw problem('That is not a valid service account JSON key file.'); }
  if (key?.type !== 'service_account' || !key.client_email || !key.private_key) {
    throw problem('That JSON is not a Google service account key.');
  }
  return { email: key.client_email, privateKey: key.private_key };
}

// Accepts the address copied from the browser. Returns { sheetId, gid }.
function parseSheetUrl(url) {
  const id = String(url || '').match(/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/);
  if (!id) throw problem('Paste the full Google Sheet link, starting with https://docs.google.com/spreadsheets/d/…');
  const gid = String(url).match(/[?#&]gid=(\d+)/);
  return { sheetId: id[1], gid: gid ? gid[1] : null };
}

async function accessToken(account) {
  if (cached.email === account.email && cached.expiresAt > Date.now()) return cached.token;
  let assertion;
  try {
    assertion = jwt.sign({ scope: SCOPE }, account.privateKey, {
      algorithm: 'RS256', issuer: account.email, audience: TOKEN_URL, expiresIn: 3600,
    });
  } catch { throw problem('The private key in the service account file cannot be used.'); }
  try {
    const { data } = await AIService.withRetry(() => axios.post(TOKEN_URL, new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion,
    }), { timeout: 15000 }));
    cached = { email: account.email, token: data.access_token, expiresAt: Date.now() + (data.expires_in - 300) * 1000 };
    return cached.token;
  } catch (err) {
    throw problem(`Google rejected the service account: ${err.response?.data?.error_description || err.message}`);
  }
}

// Fetch one tab as an array of rows of strings.
async function readSheet(settings, sheetId, gid) {
  if (!settings.googleServiceAccount) throw problem('Add a Google service account in Settings first.');
  const account = parseServiceAccount(settings.googleServiceAccount);
  const token = await accessToken(account);
  const get = (path, params) => AIService.withRetry(() => axios.get(
    `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}${path}`,
    { params, headers: { Authorization: `Bearer ${token}` }, timeout: 30000 }
  ));
  try {
    const { data: meta } = await get('', { fields: 'sheets.properties(sheetId,title)' });
    const tabs = (meta.sheets || []).map((s) => s.properties);
    const tab = gid ? tabs.find((t) => String(t.sheetId) === String(gid)) : tabs[0];
    if (!tab) throw problem('The linked tab no longer exists in this Google Sheet.');
    // UNFORMATTED keeps long phone numbers whole; formatted ones can come back
    // as 9.19E+11.
    const range = encodeURIComponent(`'${tab.title.replace(/'/g, "''")}'`);
    const { data } = await get(`/values/${range}`, { valueRenderOption: 'UNFORMATTED_VALUE' });
    return (data.values || []).map((row) => row.map((cell) => String(cell ?? '')));
  } catch (err) {
    if (err.friendly) throw err;
    const status = err.response?.status;
    if (status === 403 || status === 404) {
      throw problem(`Google Sheet not accessible. Share it with ${account.email} as Viewer, and enable the Google Sheets API for that project.`);
    }
    throw problem(`Could not read the Google Sheet: ${err.response?.data?.error?.message || err.message}`, 502);
  }
}

module.exports = { parseServiceAccount, parseSheetUrl, readSheet };
