// Makes the recruiter's mouth follow the voice. Her head is a sheet of 48 pictures (two
// seconds of natural movement, played forwards and backwards), and the mouth is a second
// sheet, ordered by how open and how wide it is. Neighbouring mouths are blended, so it
// glides instead of jumping. `track` says where the mouth is in every head picture. Both
// are drawn together from pictures, never over a playing video: a phone that is one
// picture late would show the mouth in the wrong place, which looks like flicker.
import face from './mouthTrack.json';

const HEAD = { columns: 8, x: 331, y: 8, width: 300, height: 336, fps: 24 };
const RATE = 100; // mouth positions per second of voice
const LEAD = 0.03; // lips move slightly before the sound
const WIDEST = 0.95; // a person talking calmly never opens the mouth fully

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

// Loudness of 512 samples in each frequency, by the usual fast method.
const SIZE = 512;
const WINDOW = Float32Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
function spectrum(samples, start, channels) {
  const re = new Float32Array(SIZE);
  const im = new Float32Array(SIZE);
  for (let i = 0, r = 0; i < SIZE; i++) {
    re[r] = (samples[start + i * channels] || 0) * WINDOW[i];
    let bit = SIZE >> 1;
    while (r & bit) { r ^= bit; bit >>= 1; }
    r |= bit;
  }
  for (let len = 2; len <= SIZE; len <<= 1) {
    for (let k = 0; k < len / 2; k++) {
      const c = Math.cos((-2 * Math.PI * k) / len);
      const s = Math.sin((-2 * Math.PI * k) / len);
      for (let a = k; a < SIZE; a += len) {
        const b = a + len / 2;
        const x = re[b] * c - im[b] * s;
        const y = re[b] * s + im[b] * c;
        re[b] = re[a] - x; im[b] = im[a] - y;
        re[a] += x; im[a] += y;
      }
    }
  }
  return (rate, from, to) => {
    let sum = 0;
    for (let i = Math.ceil((from * SIZE) / rate); i < Math.min(SIZE / 2, (to * SIZE) / rate); i++) sum += re[i] ** 2 + im[i] ** 2;
    return sum;
  };
}

// Stretches values so that the `a` and `b` share of the spoken moments become 0 and 1.
function spread(list, spoken, a, b) {
  const sorted = list.filter((_, i) => spoken[i]).sort((x, y) => x - y);
  const low = sorted[Math.floor(sorted.length * a)] || 0;
  const span = (sorted[Math.floor(sorted.length * b)] || 1) - low || 1;
  return list.map((v) => Math.max(0, Math.min(1, (v - low) / span)));
}

// How open and how wide the mouth is, 0 to 1, a hundred times a second. Speech tells
// both: "aa" is strong around 800 Hz, "m" has almost nothing above 400 Hz, "ee" is
// bright and "oo" is dull.
export function planMouth({ rate, channels, samples }) {
  const step = rate / RATE;
  const count = Math.floor(samples.length / channels / step);
  const strength = [];
  const aperture = [];
  const bright = [];
  const hiss = [];
  for (let n = 0; n < count; n++) {
    const band = spectrum(samples, Math.round(n * step - SIZE / 2 + step / 2) * channels, channels);
    const low = band(rate, 90, 420);
    const mid = band(rate, 450, 1250);
    const high = band(rate, 1600, 3200);
    const sharp = band(rate, 4200, 9000);
    strength.push(Math.sqrt(mid + high));
    aperture.push(mid / (mid + low + 1));
    bright.push(high / (high + mid + 1));
    hiss.push(sharp / (sharp + high + mid + low + 1));
  }
  const loud = [...strength].sort((a, b) => a - b)[Math.floor(count * 0.88)] || 1;
  const level = strength.map((v) => Math.min(1, v / loud));
  const spoken = level.map((v) => v > 0.12);
  const wideOpen = spread(aperture, spoken, 0.15, 0.85);
  const open = level.map((v, i) => (v < 0.03 ? 0 : WIDEST * Math.sqrt(v) * (0.35 + 0.65 * wideOpen[i]) * (hiss[i] > 0.5 ? 0.4 : 1)));
  const wide = spread(bright, spoken, 0.1, 0.85).map((v, i) => (spoken[i] ? v : 0.6));
  return { open: soften(open, 0.042), wide: soften(wide, 0.1) };
}

// The mouth at a moment of the voice, between the two nearest positions.
export function mouthAt(plan, seconds) {
  const t = Math.max(0, (seconds + LEAD) * RATE);
  const i = Math.floor(t);
  const mix = (list, none) => (list[i] ?? none) * (1 - t + i) + (list[i + 1] ?? none) * (t - i);
  return { open: mix(plan.open, 0), wide: mix(plan.wide, 0.6) };
}

// Draws her, `seconds` after she began to speak. `art`: { poster, heads, mouths }.
export function drawFace(context, art, seconds, { open, wide }) {
  const { x, y, width, height, opens, widths, track } = face;
  const turn = Math.floor(seconds * HEAD.fps) % (2 * track.length - 2);
  const n = turn < track.length ? turn : 2 * track.length - 2 - turn;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalAlpha = 1;
  context.drawImage(art.poster, 0, 0, 960, 540);
  context.drawImage(art.heads, (n % HEAD.columns) * HEAD.width, Math.floor(n / HEAD.columns) * HEAD.height, HEAD.width, HEAD.height, HEAD.x, HEAD.y, HEAD.width, HEAD.height);
  if (open < 0.004) return;
  const [a, b, c, d, e, f] = track[n];
  context.setTransform(a, d, b, e, c, f);
  const row = Math.min(opens, open * opens); // row 0 is the closed mouth of the head itself
  const column = Math.min(1, Math.max(0, wide)) * (widths - 1);
  const r = Math.min(opens - 1, Math.floor(row));
  const k = Math.min(widths - 2, Math.floor(column));
  let total = 0;
  const layer = (level, col, weight) => {
    if (weight < 0.004) return;
    total += weight;
    context.globalAlpha = Math.min(1, weight / total); // makes the layers add up to an even blend
    context.drawImage(art.mouths, col * width, (level - 1) * height, width, height, x, y, width, height);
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
