// Shows words while someone is speaking, using the browser's own free speech
// service (in Chrome, the sound goes to Google). It is only a rough preview: the
// recording is what gets written down properly. Phones are left out, because there
// it can take the microphone away from the recording.
const Recognition = typeof window === 'undefined' ? null : window.SpeechRecognition || window.webkitSpeechRecognition;
export const canPreview = Boolean(Recognition) && !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);

// Calls onWords({ sure, guess }) as words arrive, and onLost() if it cannot go on.
// Returns a function that stops it.
export function startPreview(lang, { onWords, onLost }) {
  let active = true;
  let earlier = ''; // words from before the service last paused
  let current = '';
  let quickEnds = 0;
  const recognition = new Recognition();
  Object.assign(recognition, { lang, continuous: true, interimResults: true });
  recognition.onresult = (e) => {
    if (!active) return;
    quickEnds = 0;
    const parts = [...e.results];
    const text = (final) => parts.filter((r) => r.isFinal === final).map((r) => r[0].transcript.trim()).join(' ');
    current = text(true);
    onWords({ sure: `${earlier} ${current}`.trim(), guess: text(false) });
  };
  const lose = () => { if (active) { active = false; onLost(); } };
  recognition.onerror = (e) => { if (!['no-speech', 'aborted'].includes(e.error)) lose(); };
  // The service stops by itself after a silence, so it is started again.
  recognition.onend = () => {
    if (!active) return;
    earlier = `${earlier} ${current}`.trim();
    current = '';
    quickEnds += 1;
    if (quickEnds > 20) { lose(); return; }
    setTimeout(() => { if (active) { try { recognition.start(); } catch { lose(); } } }, 200);
  };
  try { recognition.start(); } catch { lose(); }
  return () => { active = false; try { recognition.abort(); } catch { /* already stopped */ } };
}

// Reports how loud the microphone is, 0 to 1. Returns a function that stops it.
export function watchLevel(stream, onLevel) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return () => {};
  const ctx = new Ctx();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  ctx.createMediaStreamSource(stream).connect(analyser);
  const data = new Uint8Array(analyser.fftSize);
  const timer = setInterval(() => {
    analyser.getByteTimeDomainData(data);
    onLevel(Math.min(1, Math.max(...data.map((v) => Math.abs(v - 128))) / 50));
  }, 100);
  return () => { clearInterval(timer); ctx.close().catch(() => {}); };
}
