const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { waitUntil } = require('@vercel/functions');
const CandidateRepo = require('../models/candidateRepo');
const JobRepo = require('../models/jobRepo');
const SettingsRepo = require('../models/settingsRepo');
const AuditRepo = require('../models/auditRepo');
const WhatsApp = require('./whatsappService');
const LeadIngestion = require('./leadIngestion');
const ContactGuard = require('./contactGuard');

// Eight sequential sends with the provider's 15-second timeout fit in a
// 300-second invocation. The next page is published only after this one finishes.
const PAGE_SIZE = 8;
const TOPIC = 'whatsapp-resume-requests';

async function enqueue(batch) {
  const { send } = require('@vercel/queue');
  await send(TOPIC, batch, {
    idempotencyKey: `${batch.id}-${batch.page}`,
    retentionSeconds: 7 * 24 * 60 * 60,
  });
}

async function processPage(batch) {
  const { leads } = await CandidateRepo.listBulkRequestPage(batch, PAGE_SIZE + 1);
  const settings = await SettingsRepo.get();
  const titles = new Map();
  const appBaseUrl = LeadIngestion._appBaseUrl();
  let sent = batch.sent;
  let held = batch.held || 0;
  const page = leads.slice(0, PAGE_SIZE);
  for (const lead of page) {
    // A redelivered page can include completed sends from its first attempt.
    // An earlier bulk request can still be re-sent by explicitly starting a new one.
    if (lead.resume_requested_at && Date.parse(lead.resume_requested_at) >= Date.parse(batch.startedAt)) {
      sent++;
      continue;
    }
    // Checked just before each send: someone else may have applied since. If it
    // throws, the queue retries the page, skipping those already sent.
    const [reason] = await ContactGuard.review([{ ...lead, _id: lead.id }]);
    if (reason) { held++; continue; }
    if (!titles.has(lead.job_id)) {
      try {
        const job = await JobRepo.findById(lead.job_id);
        titles.set(lead.job_id, job?.title || 'the role');
      } catch (err) {
        console.error('Bulk résumé request job lookup failed:', err.message);
        continue;
      }
    }
    const result = await WhatsApp.sendResumeRequest(settings, {
      toPhone: lead.phone, name: lead.name, jobTitle: titles.get(lead.job_id),
      uploadUrl: `${appBaseUrl}/u/${lead.resume_upload_token}`,
    });
    if (result.sent) {
      await CandidateRepo.markResumeRequested(lead.id);
      sent++;
    }
    await delay(120);
  }
  if (leads.length > PAGE_SIZE) {
    const last = leads[PAGE_SIZE - 1];
    return { ...batch, sent, held, page: batch.page + 1, cursor: { createdAt: last.created_at, id: last.id } };
  }
  await AuditRepo.log(batch.actor, 'lead.bulk_request', {
    eventId: batch.id, entityType: 'settings', summary: `Bulk résumé requests: sent ${sent}/${batch.total}${held ? `, ${held} held for review` : ''}`,
  });
  return null;
}

async function handleQueuedPage(batch) {
  const next = await processPage(batch);
  if (next) await enqueue(next);
}

async function runStandalone(batch) {
  while (batch) batch = await processPage(batch);
}

async function start(jobId, actor) {
  const batch = {
    id: randomUUID(), startedAt: new Date().toISOString(), jobId: jobId || null,
    actor: { id: actor.id, name: actor.name, role: actor.role },
    cursor: null, page: 0, sent: 0, held: 0,
  };
  const { count } = await CandidateRepo.listBulkRequestPage(batch, 1, true);
  if (!count) return 0;
  batch.total = count;
  if (process.env.VERCEL === '1') {
    await enqueue(batch);
  } else {
    waitUntil(runStandalone(batch).catch((err) => console.error('Bulk résumé requests failed:', err.message)));
  }
  return count;
}

module.exports = { start, handleQueuedPage };
