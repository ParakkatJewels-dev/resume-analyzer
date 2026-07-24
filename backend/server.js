const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const path = require('path');
const dotenv = require('dotenv');

// Load environment variables
dotenv.config();

// Fail fast on a missing/weak JWT secret. Tokens are the whole authentication
// story (and SETTINGS_ENC_KEY falls back to this same value to encrypt provider
// credentials), so a blank/default/short secret is a critical misconfiguration —
// refuse to boot rather than run forgeable sessions. Skipped under NODE_ENV=test.
const PLACEHOLDER_SECRETS = new Set([
  'change-me-to-a-long-random-string',
  'your-secret-key',
  'secret',
  'changeme',
]);
if (process.env.NODE_ENV !== 'test') {
  const s = process.env.JWT_SECRET || '';
  if (!s || s.length < 32 || PLACEHOLDER_SECRETS.has(s)) {
    console.error(
      'FATAL: JWT_SECRET is missing, too short (<32 chars), or a known placeholder. ' +
      'Set a long random value (e.g. `openssl rand -base64 48`) before starting.'
    );
    process.exit(1);
  }
  if (!process.env.SETTINGS_ENC_KEY) {
    console.warn(
      'WARNING: SETTINGS_ENC_KEY is not set — provider credentials are encrypted with ' +
      'JWT_SECRET as a fallback. Set a distinct SETTINGS_ENC_KEY so one leak does not ' +
      'compromise both auth and stored secrets.'
    );
  }
}

// Public URL configuration. These are trivially easy to leave blank, and when
// they are the failure is SILENT and total in production:
//   • CLIENT_URL empty -> the CORS allow-list is localhost-only, so every request
//     from the real frontend is rejected. The app looks "down" with no error here.
//   • APP_URL empty    -> password-reset links are built against localhost:5173,
//     so every reset email staff and applicants receive is dead.
// Refuse to boot in production rather than serve a subtly broken deployment.
if (process.env.NODE_ENV === 'production') {
  const missing = [];
  if (!String(process.env.CLIENT_URL || '').trim()) missing.push('CLIENT_URL (frontend origin(s) allowed by CORS, comma-separated)');
  if (!String(process.env.APP_URL || '').trim()) missing.push('APP_URL (public frontend URL used to build password-reset links)');
  if (missing.length) {
    console.error(
      'FATAL: NODE_ENV=production but required public URLs are not set:\n' +
      missing.map((m) => `  - ${m}`).join('\n') +
      '\nSet them in the environment (Render → Environment) and redeploy.'
    );
    process.exit(1);
  }
}

// Resilience: a stray unhandled promise rejection would otherwise crash the
// Node process (Node 15+), which surfaces to clients as a 502 from Render and
// restarts the server. Log it instead and keep serving.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection (kept alive):', reason);
});
// An UNCAUGHT EXCEPTION is different: the stack unwound mid-operation, so state
// is undefined — a half-written record, a released-twice handle, a lock never
// freed. Continuing to serve from here risks corrupting data far more expensively
// than a restart costs. Log it, then exit non-zero so the platform (Render) brings
// up a clean process. The delay lets the log flush before we go.
process.on('uncaughtException', (err) => {
  console.error('FATAL uncaught exception — exiting for a clean restart:', err);
  setTimeout(() => process.exit(1), 100).unref();
});

// Verify the Supabase (Postgres) data layer is configured. Loading the client
// module logs a fatal error if the env vars are missing; queries then throw a
// clear message rather than failing silently.
const { isConfigured } = require('./config/supabase');
if (isConfigured()) {
  console.log('Supabase data layer configured.');
  // Start the background résumé-analysis worker IN-PROCESS unless RUN_WORKER=false.
  // At scale, run the worker as a SEPARATE service (`npm run worker`) and set
  // RUN_WORKER=false here so OCR/AI spikes don't compete with web requests — and
  // so the queue isn't drained by two places at once.
  if (String(process.env.RUN_WORKER).toLowerCase() !== 'false') {
    require('./services/analysisWorker').start().catch((e) => console.error('Worker start failed:', e.message));
  } else {
    console.log('[worker] in-process worker disabled (RUN_WORKER=false) — expecting a separate worker service.');
  }
} else {
  console.warn('WARNING: Supabase is not configured — set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in backend/.env.');
}

const app = express();

// Behind Render/Vercel/other proxies, trust the first proxy hop so the client's
// real IP (X-Forwarded-For) is used for rate limiting and logging.
app.set('trust proxy', 1);

// Middlewares
// Restrict CORS to known frontend origins. Extra origins can be supplied via
// CLIENT_URL in .env as a comma-separated list.
const defaultOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:3000',
];
const allowedOrigins = [
  ...defaultOrigins,
  // Strip trailing slashes: an Origin header never carries one, so
  // "https://site.com/" in CLIENT_URL would otherwise never match anything.
  ...(process.env.CLIENT_URL ? process.env.CLIENT_URL.split(',').map((o) => o.trim().replace(/\/+$/, '')) : []),
];

// Allow the exact configured origins, plus (unless disabled) any Vercel
// deployment, since production + preview URLs are all *.vercel.app. Set
// ALLOW_VERCEL_PREVIEWS=false and pin CLIENT_URL to lock this down to your exact
// production domain(s) once previews aren't needed.
const allowVercel = String(process.env.ALLOW_VERCEL_PREVIEWS ?? 'true').toLowerCase() !== 'false';
const isAllowedOrigin = (origin) => {
  if (allowedOrigins.includes(origin)) return true;
  if (!allowVercel) return false;
  try {
    return /\.vercel\.app$/i.test(new URL(origin).hostname);
  } catch (_) {
    return false;
  }
};

// Security headers. This is a cross-origin JSON API (consumed by the Vercel
// frontend), so relax CORP to cross-origin; the rest (nosniff, frameguard, HSTS,
// referrer-policy) apply as defense-in-depth. CSP is left off here because this
// service serves JSON/files, not the HTML app (the SPA is served by Vercel).
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow non-browser tools (curl/Postman) that send no Origin header.
      if (!origin || isAllowedOrigin(origin)) {
        return callback(null, true);
      }
      // 403 (not the default 500) so the rejection reason reaches the response
      // body — the global handler forwards 4xx messages but masks 5xx ones.
      return callback(Object.assign(new Error(`Origin ${origin} not allowed by CORS`), { status: 403 }));
    },
    credentials: true,
  })
);
// Cap request bodies — no legitimate JSON payload here is large, and an
// unbounded body is a cheap memory-pressure vector. Stash the RAW bytes ONLY for
// the WhatsApp webhook so its X-Hub-Signature-256 HMAC can be verified against
// exactly what Meta signed (parsed+re-stringified JSON would not match).
app.use(express.json({
  limit: '1mb',
  verify: (req, res, buf) => {
    if ((req.originalUrl || req.url || '').includes('/whatsapp/webhook')) req.rawBody = buf;
  },
}));

// Simple request logger
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl}`);
  next();
});

// Serve uploads statically (LOCAL DEV FALLBACK only — in production résumés live
// in Supabase Storage and are reached through the authenticated /resume-url
// endpoints, never this path). Force download + nosniff so a stored file can't
// be rendered as active content in the browser.
app.use(
  '/uploads',
  (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'attachment');
    next();
  },
  express.static(path.join(__dirname, 'uploads'))
);

// Routes
app.use('/api/public', require('./routes/publicRoutes'));
app.use('/api/portal', require('./routes/portalRoutes'));
app.use('/api/auth', require('./routes/authRoutes'));
app.use('/api/jobs', require('./routes/jobRoutes'));
app.use('/api/candidates', require('./routes/candidateRoutes'));
app.use('/api/analytics', require('./routes/analyticsRoutes'));
app.use('/api/applicants', require('./routes/applicantsRoutes'));
app.use('/api/settings', require('./routes/settingsRoutes'));
app.use('/api/integrations', require('./routes/integrationsRoutes'));
app.use('/api/notifications', require('./routes/notificationRoutes'));
app.use('/api/audit', require('./routes/auditRoutes'));

// API status check
app.get('/', (req, res) => {
  res.json({ message: 'Enterprise ATS API is running...' });
});

// Liveness + real database status. Public (no auth) so uptime monitors and the
// Settings "system status" cards can read it. Reports whether Supabase is
// configured AND actually reachable via a cheap head-count probe on the
// single-row settings table. Always responds 200 so the client can read the
// body on one success path; `ok` reflects real DB reachability.
app.get('/api/health', async (req, res) => {
  const { isConfigured, getClient } = require('./config/supabase');
  const database = { type: 'Supabase (Postgres)', configured: isConfigured(), connected: false };

  if (database.configured) {
    try {
      const probe = getClient().from('settings').select('id', { count: 'exact', head: true });
      const timeout = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('db probe timeout')), 3000)
      );
      const { error } = await Promise.race([probe, timeout]);
      if (error) throw error;
      database.connected = true;
    } catch (_) {
      database.connected = false;
    }
  }

  res.json({ ok: database.connected, uptime: Math.round(process.uptime()), database });
});

// Global Error Handler
app.use((err, req, res, next) => {
  console.error('Server error:', err);

  // Check for Multer errors
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ success: false, message: 'File is too large. Maximum size allowed is 10MB.' });
  }

  if (err.message && err.message.includes('Unsupported file type')) {
    return res.status(400).json({ success: false, message: err.message });
  }

  const status = err.status || 500;
  // Never echo raw error text for 5xx — an uncaught Postgres/validation error
  // reaching here could leak column names, SQL, or internal paths. 4xx messages
  // are ones we set deliberately, so they're safe to return.
  const message = status < 500 ? (err.message || 'Request error') : 'Internal Server Error';
  return res.status(status).json({ success: false, message });
});

const PORT = process.env.PORT || 5000;

// A failed bind must be LOUD. On macOS, AirPlay Receiver squats on port 5000,
// and on recent Node the listen callback can fire (with a null address) before
// the async EADDRINUSE surfaces — without this handler the process prints
// "Server running" and then exits 0 having never served a request.
const server = app.listen(PORT, () => {
  if (server.address()) {
    console.log(`Server running on port ${PORT}`);
    // Self-ping to dodge Render free-tier spin-down (no-op outside Render
    // unless KEEPALIVE_URL is set — see keepalive.js).
    require('./keepalive').start();
  }
});
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `FATAL: port ${PORT} is already in use. On macOS, AirPlay Receiver claims port 5000 ` +
      '(System Settings → General → AirDrop & Handoff → AirPlay Receiver). ' +
      'Free the port or change PORT in backend/.env.'
    );
  } else {
    console.error('FATAL: server failed to start:', err);
  }
  process.exit(1);
});
