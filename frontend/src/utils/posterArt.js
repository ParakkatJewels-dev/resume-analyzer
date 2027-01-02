// Poster styles, drawn as real text and shapes so nothing is misspelled or cut off.
// Measurements are for a 1080-wide poster; `H` is its height in the same units.
export const SIZES = {
  post: { label: 'Instagram post', width: 1080, height: 1350 },
  status: { label: 'WhatsApp status', width: 1080, height: 1920 },
  a4: { label: 'A4 print', width: 2480, height: 3508 },
};
export const STYLES = { silk: 'Silk', stage: 'Spotlight', torn: 'Torn paper', bold: 'Big and bold' };
// deep -> mid -> light are the same cloth in shade, in normal light and where it shines.
export const COLORS = {
  maroon: { label: 'Maroon', deep: '#22030a', mid: '#7a1226', light: '#d9566a', gold: '#f0cf8e', cream: '#fdf3e3' },
  emerald: { label: 'Emerald', deep: '#021a15', mid: '#0b5a48', light: '#4fbf9f', gold: '#f0cf8e', cream: '#f7f3e4' },
  midnight: { label: 'Midnight blue', deep: '#050a1e', mid: '#1b2f6b', light: '#6f8fe0', gold: '#f2d49a', cream: '#f6f2ea' },
  plum: { label: 'Plum', deep: '#16051c', mid: '#5a1f63', light: '#c57fce', gold: '#f3cf9c', cream: '#fbf1ee' },
};

const SERIF = '"Gloock", "Anek Malayalam", Georgia, serif';
const SANS = '"Anek Malayalam", "Arial Narrow", Arial, sans-serif';
const SCRIPT = '"Pinyon Script", "Anek Malayalam", Georgia, serif';
const FONTS = 'https://fonts.googleapis.com/css2?family=Anek+Malayalam:wdth,wght@75..100,400..800&family=Gloock&family=Pinyon+Script&display=swap';

let fonts;
// Without the web fonts the poster still works, in the computer's own fonts.
export const loadFonts = () => {
  fonts ??= new Promise((resolve) => {
    const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: FONTS });
    link.onload = () => Promise.all([
      document.fonts.load('400 40px "Gloock"', 'Hiring'), document.fonts.load('400 40px "Pinyon Script"', 'We’re'),
      ...['condensed 800', '600', '400'].flatMap((w) => [document.fonts.load(`${w} 40px "Anek Malayalam"`, 'Hiring ₹'), document.fonts.load(`${w} 40px "Anek Malayalam"`, 'നിയമനം')]),
    ]).then(resolve, resolve);
    link.onerror = resolve;
    setTimeout(resolve, 6000);
    document.head.append(link);
  });
  return fonts;
};

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const alpha = (hex, a) => `rgba(${rgb(hex).join(',')},${a})`;
const serif = (px) => `400 ${px}px ${SERIF}`;
const sans = (px, weight = 400) => `${weight} ${px}px ${SANS}`;
const heavy = (px) => `condensed 800 ${px}px ${SANS}`;
const script = (px) => `400 ${px}px ${SCRIPT}`;
// The display fonts have no Malayalam letters, so those words use the bold sans.
const malayalam = (text) => /[\u0D00-\u0D7F]/.test(text);
const serifFor = (text) => (malayalam(text) ? (px) => sans(px, 700) : serif);
const scriptFor = (text) => (malayalam(text) ? (px) => sans(px * 0.55, 600) : script);

// The same "random" numbers every time, so a poster never changes by itself.
const randomFrom = (seed) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

const wrap = (ctx, text, width) => {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > width) { lines.push(line); line = word; } else line = next;
  }
  return line ? [...lines, line] : lines;
};
// The largest size at which the text fits.
const fit = (ctx, text, font, { from, to, width, height = Infinity, gap = 1.1, most = 3 }) => {
  for (let px = from; ; px -= 2) {
    ctx.font = font(px);
    const lines = wrap(ctx, text, width);
    if (px <= to || (lines.length <= most && lines.length * px * gap <= height && lines.every((l) => ctx.measureText(l).width <= width))) return { px, lines, height: lines.length * px * gap };
  }
};
const write = (ctx, { px, lines }, x, y, width, gap = 1.1) => { lines.forEach((line, i) => ctx.fillText(line, x, y + px * (0.82 + i * gap), width)); };

const gold = (ctx, y0, y1, c) => {
  const g = ctx.createLinearGradient(0, y0, 0, y1);
  g.addColorStop(0, '#fff6dc'); g.addColorStop(0.45, c.gold); g.addColorStop(0.55, '#b98538'); g.addColorStop(1, '#f6dca4');
  return g;
};

// Folds of satin: a height map, lit from one side, coloured from shade to shine.
const clothCache = new Map();
const cloth = (c, H) => {
  const key = c.label + Math.round(H);
  if (clothCache.has(key)) return clothCache.get(key);
  const w = 540;
  const h = Math.round(H / 2);
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const [deep, mid, light] = [c.deep, c.mid, c.light].map(rgb);
  const random = randomFrom(7);
  const fold = (x, y) => {
    const a = x * 0.82 + y * 0.57;
    const b = -x * 0.57 + y * 0.82;
    const bend = 0.55 * Math.sin(b * 1.7 + 0.6) + 0.22 * Math.sin(b * 3.9 + a * 1.3);
    return Math.sin((a + bend) * 5.2) * 0.62 + Math.sin((a + bend * 1.6) * 11.3 + b * 1.1) * 0.24 + Math.sin(a * 2.1 - b * 2.7) * 0.4;
  };
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      const u = x / w * 2;
      const v = y / w * 2;
      const here = fold(u, v);
      const slope = (here - fold(u + 0.012, v + 0.006)) * 15;
      const lit = Math.min(1, Math.max(0, 0.36 + slope * 0.42 + here * 0.13));
      const shine = Math.max(0, lit - 0.66) / 0.34;
      const grain = (random() - 0.5) * 5;
      for (let k = 0; k < 3; k++) {
        const base = lit < 0.5 ? deep[k] + (mid[k] - deep[k]) * lit * 2 : mid[k] + (light[k] - mid[k]) * (lit - 0.5) * 1.25;
        img.data[i + k] = base + shine * shine * 70 + grain;
      }
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  clothCache.set(key, canvas);
  return canvas;
};

const shade = (ctx, y0, y1, color, a0, a1) => {
  const g = ctx.createLinearGradient(0, y0, 0, y1);
  g.addColorStop(0, alpha(color, a0)); g.addColorStop(1, alpha(color, a1));
  ctx.fillStyle = g;
  ctx.fillRect(0, Math.min(y0, y1), 1080, Math.abs(y1 - y0));
};
const cover = (ctx, photo, x, y, w, h) => {
  const s = Math.max(w / photo.width, h / photo.height);
  ctx.drawImage(photo, (photo.width - w / s) / 2, (photo.height - h / s) / 3, w / s, h / s, x, y, w, h);
};
// A scalloped window, as in old jewellery showrooms.
const arch = (x, y, w, h) => {
  const p = new Path2D();
  const r = w / 2;
  p.moveTo(x, y + h);
  p.lineTo(x, y + r);
  p.quadraticCurveTo(x + w * 0.02, y + r * 0.62, x + w * 0.2, y + r * 0.56);
  p.quadraticCurveTo(x + w * 0.24, y + r * 0.2, x + r, y);
  p.quadraticCurveTo(x + w * 0.76, y + r * 0.2, x + w * 0.8, y + r * 0.56);
  p.quadraticCurveTo(x + w * 0.98, y + r * 0.62, x + w, y + r);
  p.lineTo(x + w, y + h);
  p.closePath();
  return p;
};
const sparkle = (ctx, x, y, r, color) => {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    ctx[i ? 'lineTo' : 'moveTo'](x + Math.cos(a) * r, y + Math.sin(a) * r);
    ctx.quadraticCurveTo(x, y, x + Math.cos(a + Math.PI / 2) * r, y + Math.sin(a + Math.PI / 2) * r);
  }
  ctx.fill();
};

const brand = (ctx, logo, x, y, color, align = 'left') => {
  const size = 84;
  ctx.font = serif(34);
  const w = size + 20 + ctx.measureText('Parakkat Jewels').width;
  const left = align === 'center' ? x - w / 2 : x;
  ctx.save();
  ctx.beginPath(); ctx.roundRect(left, y, size, size, 14); ctx.clip();
  ctx.drawImage(logo, left, y, size, size);
  ctx.restore();
  ctx.fillStyle = color;
  ctx.textAlign = 'left';
  ctx.fillText('Parakkat Jewels', left + size + 20, y + size / 2 + 12);
};

const button = (ctx, text, { x, y, width, fill, ink, align }) => {
  const f = fit(ctx, text, (px) => sans(px, 700), { from: 40, to: 20, width: width - 90, most: 1 });
  const w = Math.min(width, ctx.measureText(text).width + 90);
  const left = align === 'center' ? x + (width - w) / 2 : x;
  ctx.fillStyle = fill;
  ctx.beginPath(); ctx.roundRect(left, y, w, 88, 44); ctx.fill();
  ctx.fillStyle = ink;
  ctx.textAlign = 'center';
  ctx.fillText(text, left + w / 2, y + 44 + f.px * 0.33, w - 60);
};

// Job title, then the facts side by side, then as many points as there is room for.
const details = (ctx, text, { x = 84, y, width = 912, bottom, title, ink, soft, align = 'left', titleFrom = 104, titleHeight = 220 }) => {
  const center = align === 'center';
  const at = center ? x + width / 2 : x;
  ctx.textAlign = align;
  const name = fit(ctx, text.title || ' ', heavy, { from: titleFrom, to: 44, width, height: titleHeight, gap: 0.98, most: 3 });
  ctx.fillStyle = title;
  ctx.font = heavy(name.px);
  write(ctx, name, at, y, width, 0.98);
  y += name.height + 30;

  const names = malayalam(text.headline + text.title) ? ['സ്ഥലം', 'ശമ്പളം', 'പരിചയം'] : ['Location', 'Salary', 'Experience'];
  const facts = [[names[0], text.location], [names[1], text.salary], [names[2], text.experience]].filter(([, v]) => v);
  if (width < 600) { // beside a photo: one under the other
    for (const [label, value] of facts) {
      ctx.textAlign = 'left';
      ctx.fillStyle = soft; ctx.font = sans(27, 500); ctx.fillText(label, x, y + 26, 150);
      const v = fit(ctx, value, (px) => sans(px, 600), { from: 32, to: 24, width: width - 160, most: 2, height: 80 });
      ctx.fillStyle = ink; ctx.font = sans(v.px, 600); write(ctx, v, x + 160, y, width - 160);
      y += Math.max(44, v.height + 12);
    }
    y += 16;
  } else if (facts.length) {
    const col = width / facts.length;
    const px = Math.min(...facts.map(([, v]) => fit(ctx, v, (size) => sans(size, 600), { from: 38, to: 27, width: col - 40, height: 100, most: 3, gap: 1.08 }).px));
    ctx.font = sans(px, 600);
    const lines = facts.map(([, v]) => wrap(ctx, v, col - 40).slice(0, 3));
    const tall = 44 + Math.max(...lines.map((l) => l.length)) * px * 1.08;
    facts.forEach(([label], i) => {
      const fx = center ? x + (i + 0.5) * col : x + i * col + (i ? 24 : 0);
      if (i) { ctx.fillStyle = soft; ctx.globalAlpha = 0.45; ctx.fillRect(x + i * col - 1, y + 4, 2, tall); ctx.globalAlpha = 1; }
      ctx.fillStyle = soft; ctx.font = sans(27, 500); ctx.fillText(label, fx, y + 26, col - 30);
      ctx.fillStyle = ink; ctx.font = sans(px, 600);
      lines[i].forEach((l, n) => ctx.fillText(l, fx, y + 44 + px * (0.85 + n * 1.08), col - 30));
    });
    y += tall + 34;
  }

  // Short points share a line; a point that does not fit is left out whole.
  const size = bottom - y > 420 ? 42 : 34;
  const mark = size * 1.15;
  const gapX = size * 0.9;
  ctx.font = sans(size, 500);
  const rows = [];
  for (const point of text.points.split('\n').map((p) => p.trim()).filter(Boolean)) {
    wrap(ctx, point, width - mark).forEach((words, n) => {
      const w = ctx.measureText(words).width + mark;
      const last = rows.at(-1);
      if (n === 0 && last && !last.full && last.w + gapX + w <= width) { last.items.push({ words, n, w }); last.w += gapX + w; } else rows.push({ items: [{ words, n, w }], w, full: n > 0 });
    });
  }
  for (const [i, row] of rows.entries()) {
    let more = 0;
    while (rows[i + 1 + more]?.items[0].n) more++;
    if (y + size * (1.3 + 1.48 * more) > bottom && !row.items[0].n) break;
    let left = center ? at - row.w / 2 : x;
    for (const { words, n, w } of row.items) {
      if (!n) sparkle(ctx, left + size * 0.42, y + size * 0.62, size * 0.38, title);
      ctx.fillStyle = ink; ctx.textAlign = 'left'; ctx.font = sans(size, 500);
      ctx.fillText(words, left + mark, y + size * 0.95);
      left += w + gapX;
    }
    y += size * 1.48;
  }
};

const splitHeadline = (headline) => {
  const words = headline.trim().split(/\s+/).filter(Boolean);
  return { big: words.at(-1) || ' ', small: words.slice(0, -1).join(' ') };
};

const draws = {
  silk(ctx, { H, c, text, logo, photo }) {
    const { big, small } = splitHeadline(text.headline);
    const tall = H > 1700;
    ctx.drawImage(cloth(c, H), 0, 0, 1080, H);
    if (photo) {
      const w = tall ? 640 : 470;
      const h = tall ? 640 : 390;
      const x = tall ? 220 : 540;
      const y = tall ? 190 : 70;
      const window = arch(x, y, w, h);
      ctx.save(); ctx.shadowColor = alpha(c.deep, 0.9); ctx.shadowBlur = 60; ctx.fillStyle = c.deep; ctx.fill(window); ctx.restore();
      ctx.save(); ctx.clip(window); cover(ctx, photo, x, y, w, h); ctx.restore();
      ctx.strokeStyle = gold(ctx, y, y + h, c); ctx.lineWidth = 6; ctx.stroke(window);
    }
    const dim = ctx.createLinearGradient(0, H * 0.3, 0, H * 0.62);
    dim.addColorStop(0, alpha(c.deep, 0)); dim.addColorStop(1, alpha(c.deep, 0.86));
    ctx.fillStyle = dim; ctx.fillRect(0, 0, 1080, H);
    shade(ctx, 0, 260, c.deep, 0.55, 0);
    brand(ctx, logo, photo && !tall ? 84 : 540, 64, c.cream, photo && !tall ? 'left' : 'center');
    const top = tall ? (photo ? 850 : 430) : (photo ? 430 : 275);
    const word = fit(ctx, big, serifFor(big), { from: tall ? 380 : 320, to: 90, width: 920, most: 1 });
    ctx.textAlign = 'center';
    ctx.save();
    ctx.shadowColor = alpha(c.deep, 0.75); ctx.shadowBlur = 40; ctx.shadowOffsetY = 8;
    ctx.fillStyle = c.cream; ctx.font = serifFor(big)(word.px);
    const peak = top + word.px * 0.86 - ctx.measureText(big).actualBoundingBoxAscent;
    ctx.fillText(big, 540, top + word.px * 0.86, 940);
    if (small) {
      const font = scriptFor(small);
      const s = fit(ctx, small, font, { from: 170, to: 60, width: 460, most: 1 });
      const at = peak + (malayalam(small) ? -26 : 8);
      ctx.fillStyle = gold(ctx, at - 120, at + 30, c); ctx.font = font(s.px);
      ctx.fillText(small, photo && !tall ? 260 : 310, at, 460);
    }
    ctx.restore();
    const y = top + word.px * 1.12 + 20;
    button(ctx, text.contact, { x: 84, y: H - 160, width: 912, fill: c.gold, ink: c.deep, align: 'center' });
    details(ctx, text, { y, bottom: H - 190, title: c.gold, ink: c.cream, soft: alpha(c.cream, 0.8), align: 'center', ...(tall && { titleFrom: 124, titleHeight: 260 }) });
  },

  stage(ctx, { H, c, text, logo, photo }) {
    const { big, small } = splitHeadline(text.headline);
    const tall = H > 1700;
    const floor = tall ? 1010 : 640;
    const wall = ctx.createRadialGradient(540, floor - 260, 60, 540, floor - 200, 980);
    wall.addColorStop(0, c.mid); wall.addColorStop(0.55, c.deep); wall.addColorStop(1, '#050304');
    ctx.fillStyle = wall; ctx.fillRect(0, 0, 1080, H);
    // Light falling from above, softened at its edges.
    ctx.save(); ctx.filter = 'blur(26px)';
    for (const [half, a] of [[470, 0.2], [330, 0.22], [200, 0.2]]) {
      const beam = ctx.createLinearGradient(0, -60, 0, floor + 40);
      beam.addColorStop(0, alpha('#fff3d6', a * 2)); beam.addColorStop(1, alpha('#fff3d6', a * 0.5));
      ctx.fillStyle = beam; ctx.beginPath(); ctx.moveTo(500, -60); ctx.lineTo(580, -60); ctx.lineTo(540 + half, floor + 20); ctx.lineTo(540 - half, floor + 20); ctx.fill();
    }
    ctx.restore();
    const random = randomFrom(21);
    for (let i = 0; i < 46; i++) { const y = random() * (floor - 120) + 110; const spread = 90 + (y / floor) * 380; ctx.fillStyle = alpha('#fff0cc', 0.15 + random() * 0.5); ctx.beginPath(); ctx.arc(540 + (random() - 0.5) * 2 * spread, y, 1 + random() * 2.6, 0, 7); ctx.fill(); }
    // The round stage.
    const step = (rx, y, h) => {
      const side = ctx.createLinearGradient(540 - rx, 0, 540 + rx, 0);
      side.addColorStop(0, c.deep); side.addColorStop(0.35, c.mid); side.addColorStop(0.5, c.light); side.addColorStop(0.65, c.mid); side.addColorStop(1, c.deep);
      ctx.fillStyle = side; ctx.beginPath(); ctx.ellipse(540, y + h, rx, rx * 0.13, 0, 0, Math.PI); ctx.lineTo(540 - rx, y); ctx.ellipse(540, y, rx, rx * 0.13, 0, Math.PI, 0, true); ctx.fill();
      const disc = ctx.createRadialGradient(540, y, 20, 540, y, rx);
      disc.addColorStop(0, '#fff1cf'); disc.addColorStop(0.35, c.light); disc.addColorStop(1, c.mid);
      ctx.fillStyle = disc; ctx.beginPath(); ctx.ellipse(540, y, rx, rx * 0.13, 0, 0, 7); ctx.fill();
      ctx.strokeStyle = c.gold; ctx.lineWidth = 3; ctx.stroke();
    };
    step(560, floor + 38, 44); step(470, floor, 34);
    brand(ctx, logo, 540, 56, c.cream, 'center');
    if (photo) {
      const w = tall ? 560 : 360;
      const h = tall ? 560 : 262;
      const y = tall ? 190 : 150;
      const window = arch(540 - w / 2, y, w, h);
      ctx.save(); ctx.clip(window); cover(ctx, photo, 540 - w / 2, y, w, h); ctx.restore();
      ctx.strokeStyle = gold(ctx, y, y + h, c); ctx.lineWidth = 7; ctx.stroke(window);
    }
    const word = fit(ctx, big.toUpperCase(), heavy, { from: photo ? 230 : tall ? 470 : 370, to: 90, width: photo ? 820 : 900, most: 1 });
    ctx.textAlign = 'center';
    ctx.font = heavy(word.px);
    const m = ctx.measureText(big.toUpperCase());
    const base = floor + 14 - Math.min(0, m.actualBoundingBoxDescent) - Math.max(0, m.actualBoundingBoxDescent);
    const rise = m.actualBoundingBoxAscent;
    // Depth: the same letters behind, darker, then the gold face.
    for (let i = 14; i > 0; i--) { ctx.fillStyle = i > 11 ? 'rgba(0,0,0,0.35)' : '#7a5320'; ctx.fillText(big.toUpperCase(), 540 + i * 0.7, base + i * 0.55 - 7, 900); }
    ctx.fillStyle = gold(ctx, base - rise, base, c); ctx.fillText(big.toUpperCase(), 540, base - 7, 900);
    if (small) { const s = fit(ctx, small, serifFor(small), { from: photo ? 62 : 118, to: 40, width: 800, most: 1 }); ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 24; ctx.fillStyle = c.cream; ctx.font = serifFor(small)(s.px); ctx.fillText(small, 540, base - rise - (photo ? 22 : 44), 800); ctx.restore(); }
    button(ctx, text.contact, { x: 84, y: H - 150, width: 912, fill: c.gold, ink: c.deep, align: 'center' });
    details(ctx, text, { y: floor + 186, bottom: H - 176, title: c.cream, ink: c.cream, soft: c.gold, align: 'center', titleHeight: tall ? 250 : 176, titleFrom: tall ? 120 : 96 });
  },

  torn(ctx, { H, c, text, logo, photo }) {
    const { big, small } = splitHeadline(text.headline);
    const tall = H > 1700;
    ctx.drawImage(cloth(c, H), 0, 0, 1080, H);
    ctx.fillStyle = alpha(c.mid, 0.72); ctx.fillRect(0, 0, 1080, H);
    shade(ctx, H * 0.55, H, c.deep, 0, 0.7);
    brand(ctx, logo, 84, 64, c.cream);
    const y0 = tall ? 470 : 310;
    const y1 = y0 + (tall ? 560 : 320);
    const random = randomFrom(11);
    const edge = (y, rough) => { const pts = []; let drift = 0; for (let x = -20; x <= 1100; x += 9) { drift = drift * 0.9 + (random() - 0.5) * rough; pts.push([x, y + drift + (random() - 0.5) * 5 - (x - 540) * 0.05]); } return pts; };
    const top = edge(y0, 20);
    const low = edge(y1, 20);
    const shape = (up, down) => { const p = new Path2D(); top.forEach(([x, y], i) => p[i ? 'lineTo' : 'moveTo'](x, y - up - (i * 7 % 5))); [...low].reverse().forEach(([x, y], i) => p.lineTo(x, y + down + (i * 11 % 6))); p.closePath(); return p; };
    // The white fibres of the torn sheet, then what shows through.
    ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 34; ctx.shadowOffsetY = 10; ctx.fillStyle = '#fffaf0'; ctx.fill(shape(15, 17)); ctx.restore();
    const hole = shape(0, 0);
    ctx.save(); ctx.clip(hole);
    const paper = ctx.createLinearGradient(0, y0 - 40, 0, y1 + 40);
    paper.addColorStop(0, '#dccdb2'); paper.addColorStop(0.18, '#f6ebd6'); paper.addColorStop(0.85, '#f2e5cd'); paper.addColorStop(1, '#e3d4b8');
    ctx.fillStyle = paper; ctx.fillRect(0, y0 - 80, 1080, y1 - y0 + 160);
    if (photo) { cover(ctx, photo, 0, y0 - 50, 1080, y1 - y0 + 100);  }
    ctx.restore();
    ctx.textAlign = 'left';
    const above = photo ? text.headline : small; // never write across a face
    if (above) { const font = serifFor(above); const s = fit(ctx, above, font, { from: tall ? (photo ? 168 : 190) : photo ? 122 : 138, to: 60, width: 912, most: 1 }); ctx.fillStyle = c.cream; ctx.font = font(s.px); ctx.fillText(above, 84, y0 - (photo ? 48 : 34), 912); }
    if (!photo) {
      const font = serifFor(big);
      const word = fit(ctx, big, font, { from: tall ? 430 : 310, to: 90, width: 920, most: 1 });
      ctx.save(); ctx.translate(540, (y0 + y1) / 2 + word.px * 0.27); ctx.rotate(-0.05);
      ctx.textAlign = 'center'; ctx.font = font(word.px); ctx.fillStyle = c.mid; ctx.fillText(big, 0, 0, 920);
      ctx.restore();
    }
    button(ctx, text.contact, { x: 84, y: H - 156, width: 912, fill: c.cream, ink: c.mid });
    details(ctx, text, { y: y1 + 72, bottom: H - 184, title: c.gold, ink: c.cream, soft: alpha(c.cream, 0.82), ...(tall && { titleFrom: 128, titleHeight: 280 }) });
  },

  bold(ctx, { H, c, text, logo, photo }) {
    const { big, small } = splitHeadline(text.headline);
    const tall = H > 1700;
    ctx.fillStyle = c.cream; ctx.fillRect(0, 0, 1080, H);
    const block = tall ? 890 : 640;
    brand(ctx, logo, 64, 56, c.deep);
    // One word as wide as the poster, standing on the block of cloth.
    ctx.font = heavy(200);
    const upper = big.toUpperCase();
    const probe = ctx.measureText(upper);
    const room = (block - (small ? 300 : 190)) * (malayalam(upper) ? 0.72 : 1);
    const px = Math.min((200 * 952) / probe.width, (200 * room) / probe.actualBoundingBoxAscent);
    ctx.font = heavy(px);
    const size = ctx.measureText(upper);
    const stretch = Math.min(1.7, room / size.actualBoundingBoxAscent);
    const lift = malayalam(upper) ? size.actualBoundingBoxDescent * stretch + 14 : -6; // keep the tails of Malayalam letters
    ctx.save(); ctx.translate(540, block - lift); ctx.scale(Math.min(952 / size.width, 1.6), stretch); ctx.textAlign = 'center'; ctx.fillStyle = c.mid; ctx.fillText(upper, 0, 0); ctx.restore();
    if (small) { const s = fit(ctx, small, serifFor(small), { from: 104, to: 44, width: 640, most: 1 }); ctx.textAlign = 'left'; ctx.fillStyle = c.deep; ctx.font = serifFor(small)(s.px); ctx.fillText(small, 64, block - lift - size.actualBoundingBoxAscent * stretch - 30, 800); }
    ctx.save(); ctx.beginPath(); ctx.rect(0, block, 1080, H - block); ctx.clip(); ctx.drawImage(cloth(c, H), 0, 0, 1080, H); ctx.fillStyle = alpha(c.deep, 0.56); ctx.fillRect(0, block, 1080, H); ctx.restore();
    let width = 952;
    if (photo) {
      const w = tall ? 440 : 380;
      const h = tall ? 560 : 440;
      const x = 1016 - w;
      const y = block - (tall ? 190 : 130);
      const window = arch(x, y, w, h);
      ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = 40; ctx.fillStyle = c.cream; ctx.fill(window); ctx.restore();
      ctx.save(); ctx.clip(window); cover(ctx, photo, x, y, w, h); ctx.restore();
      ctx.strokeStyle = c.cream; ctx.lineWidth = 12; ctx.stroke(window);
      width = 952 - w - 40;
    }
    const sticker = text.sticker;
    if (sticker) {
      ctx.save(); ctx.translate(...(malayalam(upper) ? [800, 104] : [photo ? 330 : 720, block - (tall ? 210 : 150)])); ctx.rotate(-0.09);
      const s = fit(ctx, sticker, (p) => sans(p, 700), { from: 46, to: 26, width: 460, most: 1 });
      const w = ctx.measureText(sticker).width + 72;
      ctx.shadowColor = 'rgba(0,0,0,0.3)'; ctx.shadowBlur = 22; ctx.shadowOffsetY = 8;
      ctx.fillStyle = c.gold; ctx.beginPath(); ctx.roundRect(-w / 2, -42, w, 84, 42); ctx.fill();
      ctx.shadowColor = 'transparent'; ctx.fillStyle = c.deep; ctx.textAlign = 'center'; ctx.fillText(sticker, 0, s.px * 0.33);
      ctx.restore();
    }
    button(ctx, text.contact, { x: 64, y: H - 150, width: 952, fill: c.cream, ink: c.mid });
    details(ctx, text, { x: 64, width, y: block + 62, bottom: H - 180, title: c.gold, ink: c.cream, soft: alpha(c.cream, 0.82), titleFrom: 110 });
  },
};

// A poster made by AI from a reference, with our real logo placed on top.
export function drawMade(canvas, { size, picture, logo }) {
  const { width, height } = SIZES[size];
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  const scale = Math.max(width / picture.width, height / picture.height);
  ctx.drawImage(picture, (width - picture.width * scale) / 2, (height - picture.height * scale) / 2, picture.width * scale, picture.height * scale);
  const side = width * 0.11;
  const top = width * 0.035;
  ctx.beginPath();
  ctx.roundRect((width - side) / 2, top, side, side, side * 0.16);
  ctx.clip();
  ctx.drawImage(logo, (width - side) / 2, top, side, side);
}

export function drawPoster(canvas, { size, style, color, text, logo, photo }) {
  const { width, height } = SIZES[size];
  Object.assign(canvas, { width, height });
  const ctx = canvas.getContext('2d');
  const unit = width / 1080;
  ctx.scale(unit, unit);
  ctx.imageSmoothingQuality = 'high';
  ctx.textBaseline = 'alphabetic';
  draws[style](ctx, { H: height / unit, c: COLORS[color], text, logo, photo });
}
