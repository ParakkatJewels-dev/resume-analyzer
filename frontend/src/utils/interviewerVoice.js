// Plays the AI interviewer's voice, which the server sends with each question.
// One player is kept for the whole interview, because phones only let a page play
// sound through a player that was first started by a tap.
import { mouthAt, planMouth, readWav } from './lipSync';

const SILENCE = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==';
const player = typeof Audio === 'undefined' ? null : new Audio();
let url = '';
let mouth = null; // how the mouth moves with this voice
let clock = { at: 0, seconds: 0 };

const bytesOf = (base64) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

// Opens a recording that was sent ahead. Null when the key does not fit.
export async function unlockRecording({ mime, locked }, key) {
  try {
    const body = bytesOf(locked);
    const secret = await crypto.subtle.importKey('raw', bytesOf(key), 'AES-GCM', false, ['decrypt']);
    return { mime, bytes: new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: body.subarray(0, 12) }, secret, body.subarray(12))) };
  } catch { return null; }
}

export const unlockVoice = () => { if (player) { player.onplay = null; player.src = SILENCE; player.play().catch(() => {}); } };

export const stopVoice = () => { player?.pause(); };

// How open and wide the mouth should be right now, or null. Some phones report the
// position of the sound only a few times a second, so the time between is measured here.
export const mouthNow = () => {
  if (!mouth || player.paused) return null;
  const now = performance.now();
  const guess = clock.seconds + (now - clock.at) / 1000;
  const real = player.currentTime;
  const seconds = Math.abs(guess - real) > 0.12 ? real : guess + (real - guess) * 0.05;
  clock = { at: now, seconds };
  return mouthAt(mouth, seconds);
};

// voice: { mime, data } with base64 audio, or { mime, bytes }. onChange(true) while it is speaking.
export function playVoice(voice, onChange) {
  if (!player || !voice) return;
  stopVoice();
  const bytes = voice.bytes || bytesOf(voice.data);
  try {
    const wav = readWav(bytes.slice().buffer);
    mouth = wav && planMouth(wav);
  } catch { mouth = null; } // the voice matters more than the picture
  if (url) URL.revokeObjectURL(url);
  url = URL.createObjectURL(new Blob([bytes], { type: voice.mime }));
  player.onplay = () => onChange(true);
  player.onpause = () => onChange(false);
  player.onended = () => onChange(false);
  player.onerror = () => onChange(false);
  player.src = url;
  player.play().catch(() => onChange(false)); // the question is on screen as text
}
