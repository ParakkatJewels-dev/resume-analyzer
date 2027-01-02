// Makes the recruiter's mouth follow the voice. Her silent clip keeps playing, and a
// small picture of the mouth is laid over it, chosen from a sheet by how open and how
// wide the mouth should be. Neighbouring pictures are blended, so it glides instead of
// jumping. `track` says where the mouth is in every picture of the clip.
import face from './mouthTrack.json';

const CLIP_FPS = 24;
const RATE = 100; // mouth positions per second of voice
const LEAD = 0.04; // lips move slightly before the sound
const WIDEST = 0.85; // a person talking calmly never opens the mouth fully

// 16-bit WAV → samples. Null for anything else: then the mouth stays closed.
export function readWav(buffer) {
  const view = new DataView(buffer);
  const tag = (at) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
  if (view.byteLength < 44 || tag(0) !== 'RIFF') return null;
  let rate = 0;
  let channels = 1;
  for (let at = 12; at + 8 <= view.byteLength;) {
    const size = view.getUint32(at + 4, true);
    if (tag(at) === 'fmt ') {
      if (view.getUint16(at + 8, true) !== 1 || view.getUint16(at + 22, true) !== 16) return null;
      channels = view.getUint16(at + 10, true);
      rate = view.getUint32(at + 12, true);
    } else if (tag(at) === 'data') {
      const bytes = Math.min(size, view.byteLength - at - 8);
      return rate ? { rate, channels, samples: new Int16Array(buffer.slice(at + 8, at + 8 + bytes - (bytes % 2))) } : null;
    }
    at += 8 + size + (size % 2);
  }
  return null;
}

// Averages each value with those around it, nearer ones counting more.
function soften(list, seconds) {
  const sigma = seconds * RATE;
  const reach = Math.ceil(sigma * 2.5);
  return list.map((_, i) => {
    let sum = 0;
    let weight = 0;
    for (let d = -reach; d <= reach; d++) {
      const w = Math.exp((-d * d) / (2 * sigma * sigma));
      sum += w * (list[i + d] ?? 0);
      weight += w;
    }
    return sum / weight;
  });
}

// How open and how wide the mouth is, 0 to 1, a hundred times a second.
export function planMouth({ rate, channels, samples }) {
  const step = (rate * channels) / RATE;
  const levels = [];
  const hiss = [];
  for (let n = 0; n * step < samples.length; n++) {
    const part = samples.subarray(Math.round(n * step), Math.round((n + 2) * step));
    let sum = 0;
    let crossings = 0;
    for (let i = 0; i < part.length; i++) { sum += part[i] ** 2; if (i && (part[i] < 0) !== (part[i - 1] < 0)) crossings += 1; }
    levels.push(Math.sqrt(sum / (part.length || 1)));
    hiss.push(crossings / (part.length || 1));
  }
  const loud = [...levels].sort((a, b) => a - b)[Math.floor(levels.length * 0.92)] || 1;
  const calm = soften(levels, 0.02);
  const open = calm.map((v, i) => {
    const level = Math.min(1, v / loud);
    if (level < 0.06) return 0;
    // Between syllables the voice only dips, but the lips nearly close: compare each
    // moment with the loudest one around it.
    let peak = 0;
    for (let d = -14; d <= 14; d++) peak = Math.max(peak, calm[i + d] ?? 0);
    return WIDEST * level ** 0.5 * (v / peak) ** 1.2 * (hiss[i] > 0.25 ? 0.4 : 1); // "s" and "f" are loud with the teeth together
  });
  const voiced = hiss.filter((_, i) => open[i] > 0.2).sort((a, b) => a - b);
  const at = (share) => voiced[Math.floor(voiced.length * share)] || 0;
  const low = at(0.1);
  const span = at(0.8) - low || 1;
  return {
    open: soften(open, 0.035),
    wide: soften(hiss.map((v, i) => (open[i] > 0.1 ? Math.max(0, Math.min(1, (v - low) / span)) : 0.6)), 0.07), // dull sounds are round, bright ones wide
  };
}

// The mouth at a moment of the voice, between the two nearest positions.
export function mouthAt(plan, seconds) {
  const t = Math.max(0, (seconds + LEAD) * RATE);
  const i = Math.floor(t);
  const mix = (list, none) => (list[i] ?? none) * (1 - t + i) + (list[i + 1] ?? none) * (t - i);
  return { open: mix(plan.open, 0), wide: mix(plan.wide, 0.6) };
}

// Draws `base` (the clip as it is now, `clipTime` seconds in) with the mouth over it.
export function drawFace(context, base, clipTime, sheet, { open, wide }) {
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalAlpha = 1;
  context.drawImage(base, 0, 0, 960, 540);
  if (open < 0.01) return;
  const { x, y, width, height, opens, widths, track } = face;
  const [a, b, c, d, e, f] = track[Math.min(track.length - 1, Math.max(0, Math.floor(clipTime * CLIP_FPS + 0.01)))];
  context.setTransform(a, d, b, e, c, f);
  const row = Math.min(opens, open * opens); // row 0 is the closed mouth of the clip itself
  const column = Math.min(1, Math.max(0, wide)) * (widths - 1);
  const r = Math.min(opens - 1, Math.floor(row));
  const k = Math.min(widths - 2, Math.floor(column));
  let total = 0;
  const layer = (level, col, weight) => {
    if (weight < 0.004) return;
    total += weight;
    context.globalAlpha = Math.min(1, weight / total); // makes the layers add up to an even blend
    context.drawImage(sheet, col * width, (level - 1) * height, width, height, x, y, width, height);
  };
  if (r === 0) total = 1 - row; // what shows through is the closed mouth
  for (const [level, share] of [[r, 1 - row + r], [r + 1, row - r]]) {
    if (level === 0) continue;
    layer(level, k, share * (1 - column + k));
    layer(level, k + 1, share * (column - k));
  }
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalAlpha = 1;
}
