// Plays the AI interviewer's voice, which the server sends with each question.
// One player is kept for the whole interview, because phones only let a page play
// sound through a player that was first started by a tap.
const SILENCE = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==';
const player = typeof Audio === 'undefined' ? null : new Audio();
let url = '';

export const unlockVoice = () => { if (player) { player.onplay = null; player.src = SILENCE; player.play().catch(() => {}); } };

export const stopVoice = () => { player?.pause(); };

// voice: { mime, data } with base64 audio. onChange(true) while it is speaking.
export function playVoice(voice, onChange) {
  if (!player || !voice) return;
  stopVoice();
  const bytes = Uint8Array.from(atob(voice.data), (c) => c.charCodeAt(0));
  if (url) URL.revokeObjectURL(url);
  url = URL.createObjectURL(new Blob([bytes], { type: voice.mime }));
  player.onplay = () => onChange(true);
  player.onpause = () => onChange(false);
  player.onended = () => onChange(false);
  player.onerror = () => onChange(false);
  player.src = url;
  player.play().catch(() => onChange(false)); // the question is on screen as text
}
