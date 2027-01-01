// One ceiling for the whole system on AI requests sent in a UTC day. Every request
// that costs money goes through post(), retries included, and takes a number from
// the database first, so it holds across servers. If the day is full, or the
// database can't say, nothing is sent and the error has code AI_BUDGET.
// It limits requests, not money: a long CV or recording costs more than a short one.
const axios = require('axios');
const CandidateRepo = require('../models/candidateRepo');

const DEFAULT_LIMIT = 500;

// AI_DAILY_REQUEST_LIMIT: a whole number. 0 turns AI off; so does an invalid value.
const limit = () => {
  const raw = (process.env.AI_DAILY_REQUEST_LIMIT || '').trim();
  if (!raw) return DEFAULT_LIMIT;
  return /^\d{1,9}$/.test(raw) ? Number(raw) : 0;
};

const nextReset = () => new Date(new Date().setUTCHours(24, 5, 0, 0)).toISOString();
const refuse = (message, retryAt) => Object.assign(new Error(message), { code: 'AI_BUDGET', status: 503, aiClassified: true, retryAt });

async function post(url, body, options) {
  const max = limit();
  let number;
  try {
    number = max > 0 ? await CandidateRepo.takeDailySlot('ai-requests', max) : 1;
  } catch (err) {
    console.error('[ai budget] not sent, count unavailable:', err.message);
    throw refuse('The daily AI limit could not be checked, so nothing was sent to AI.', new Date(Date.now() + 30 * 60000).toISOString());
  }
  if (!(number <= max)) throw refuse('The daily AI limit has been reached. It resets at midnight UTC.', nextReset());
  return axios.post(url, body, options);
}

module.exports = { post };
