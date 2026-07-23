/*
 * Keep-alive self-pinger for Render's free tier.
 *
 * A free Render web service spins down after ~15 minutes without INBOUND
 * HTTP traffic, and the next visitor pays a ~50 s cold start. A request to
 * our own public URL counts as inbound traffic, so pinging ourselves every
 * 10 minutes keeps the instance warm around the clock.
 *
 * Scope and limits:
 *   - Runs only when a public URL is known: RENDER_EXTERNAL_URL (injected by
 *     Render automatically) or an explicit KEEPALIVE_URL. Local dev has
 *     neither, so nothing happens there. Set KEEPALIVE=false to opt out.
 *   - A self-ping cannot WAKE a service that is already asleep (nothing is
 *     running to send it) — it only prevents ever going idle. The process is
 *     awake right after every deploy, so in practice that is enough. If you
 *     need wake-from-sleep too, point an external pinger (UptimeRobot,
 *     cron-job.org) at /api/health instead.
 *   - Budget note: free tier includes 750 instance-hours/month; ONE service
 *     kept warm 24/7 uses ~730. Two always-on free services will not fit.
 *
 * Pings hit "/" (static JSON) rather than /api/health so the warmth probe
 * doesn't run a database query every 10 minutes.
 */

// 10 min: comfortably inside Render's ~15-minute idle window, without
// hammering the service. KEEPALIVE_INTERVAL_MS exists for testing/tuning.
const INTERVAL_MS = Number(process.env.KEEPALIVE_INTERVAL_MS) || 10 * 60 * 1000;

function resolveTarget() {
  if (String(process.env.KEEPALIVE).toLowerCase() === 'false') return null;
  const base = process.env.KEEPALIVE_URL || process.env.RENDER_EXTERNAL_URL;
  if (!base) return null;
  try {
    return new URL('/', base).toString();
  } catch (_) {
    console.warn('[keepalive] invalid KEEPALIVE_URL/RENDER_EXTERNAL_URL, skipping:', base);
    return null;
  }
}

function start() {
  const target = resolveTarget();
  if (!target) return; // local dev, or explicitly disabled — stay silent

  console.log(`[keepalive] pinging ${target} every ${Math.round(INTERVAL_MS / 60000)} min to prevent free-tier spin-down`);

  const tick = async () => {
    try {
      // 30 s cap: a warm service answers in milliseconds; anything slower is
      // worth a log line, and an abandoned request must never pile up.
      const res = await fetch(target, { signal: AbortSignal.timeout(30000) });
      if (!res.ok) console.warn('[keepalive] ping returned HTTP', res.status);
    } catch (e) {
      // Never let a failed ping affect the server — log and try again next tick.
      console.warn('[keepalive] ping failed:', e.message);
    }
  };

  // unref: the pinger must never be what keeps the process alive.
  const timer = setInterval(tick, INTERVAL_MS);
  if (timer.unref) timer.unref();
}

module.exports = { start };
