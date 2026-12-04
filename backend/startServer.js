// Process lifecycle for npm start and the Render web service. Vercel imports
// the Express application and manages its own listeners and function lifetime.
module.exports = function startServer(app) {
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
};
