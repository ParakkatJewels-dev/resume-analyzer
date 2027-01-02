const crypto = require('crypto');
const express = require('express');
const worker = require('../services/analysisWorker');
const Reminders = require('../services/reminders');

// Scheduled background work, called by Vercel Cron on the schedules in vercel.json.
// Each call does one bounded pass and returns, so nothing runs (or is billed)
// between calls. This replaces the always-on `analysis` daemon on Vercel;
// worker.js still runs the same jobs as a long-lived process on other hosts.
const router = express.Router();

// Thank-yous go first, as scoring can take the whole pass. If they fail, scoring still runs.
async function thankAndScore() {
  await Reminders.thankOnce().catch((err) => console.error('[interview] thank-you failed:', err.message));
  return worker.interviewsOnce();
}

const TASKS = {
  analysis: () => worker.drainOnce(),
  leads: () => worker.leadPollingOnce(),
  retention: () => worker.retentionOnce(),
  sheets: () => worker.sheetPollingOnce(),
  interviews: () => thankAndScore(),
  reminders: () => Reminders.remindOnce(),
};

// Vercel sends `Authorization: Bearer $CRON_SECRET` with every cron call.
// Without a configured secret of at least 16 characters, refuse every call.
function isVercelCron(req) {
  const secret = process.env.CRON_SECRET || '';
  if (secret.length < 16) return false;
  const given = Buffer.from(req.get('authorization') || '');
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

router.get('/:task', async (req, res) => {
  if (!isVercelCron(req)) return res.status(401).json({ success: false });
  const run = Object.hasOwn(TASKS, req.params.task) ? TASKS[req.params.task] : null;
  if (!run) return res.status(404).json({ success: false });
  try {
    const result = await run();
    return res.json({ success: true, ...(result || {}) });
  } catch (err) {
    console.error(`[cron] ${req.params.task} failed:`, err.message);
    return res.status(500).json({ success: false });
  }
});

module.exports = router;
