import React, { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ChevronLeft, Download, ImagePlus } from 'lucide-react';
import api from '../services/api';

const SIZES = {
  post: { label: 'Instagram post', width: 1080, height: 1350 },
  status: { label: 'WhatsApp status', width: 1080, height: 1920 },
  a4: { label: 'A4 print', width: 2480, height: 3508 },
};
const LOOKS = {
  ivory: { label: 'Ivory', paper: '#f8f3ea', ink: '#2a2118', accent: '#8a6d3f' },
  night: { label: 'Dark', paper: '#1d1713', ink: '#f6eee2', accent: '#d3b27a' },
  green: { label: 'Emerald', paper: '#123a33', ink: '#f4efe4', accent: '#dcbf85' },
};
const SERIF = 'Georgia, "Noto Serif Malayalam", "Times New Roman", serif';
const SANS = 'Arial, "Noto Sans Malayalam", Helvetica, sans-serif';

const loadImage = (src) => new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = src; });

const wrap = (ctx, text, width) => {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > width) { lines.push(line); line = word; } else line = next;
  }
  return line ? [...lines, line] : lines;
};

// Everything is drawn as real text, so nothing is misspelled or cut off: each part
// is made smaller until it fits.
function draw(canvas, { size, look, text, logo, photo }) {
  const { width, height } = SIZES[size];
  const { paper, ink, accent } = LOOKS[look];
  Object.assign(canvas, { width, height });
  const ctx = canvas.getContext('2d');
  const u = width / 1080;
  const edge = 84 * u;
  const room = width - 2 * edge;
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, width, height);

  const photoHeight = photo ? height * (size === 'status' ? 0.38 : 0.33) : 0;
  if (photo) {
    const scale = Math.max(width / photo.width, photoHeight / photo.height);
    const w = width / scale;
    const h = photoHeight / scale;
    ctx.drawImage(photo, (photo.width - w) / 2, (photo.height - h) / 3, w, h, 0, 0, width, photoHeight);
  }
  let y = photoHeight + 70 * u;
  const logoSize = 92 * u;
  ctx.drawImage(logo, edge, y, logoSize, logoSize);
  ctx.textBaseline = 'middle';
  ctx.fillStyle = ink;
  ctx.font = `600 ${34 * u}px ${SERIF}`;
  ctx.fillText('Parakkat Jewels', edge + logoSize + 24 * u, y + logoSize / 2);
  y += logoSize + (size === 'status' && !photo ? 190 : 60) * u;

  ctx.textBaseline = 'alphabetic';
  const footer = height - 190 * u;
  const block = (content, font, start, smallest, color, maxHeight, gap = 1.2) => {
    let px = start * u;
    let lines;
    do { ctx.font = font(px); lines = wrap(ctx, content, room); if (lines.length * px * gap <= maxHeight && lines.every((l) => ctx.measureText(l).width <= room)) break; px -= 2 * u; } while (px > smallest * u);
    ctx.fillStyle = color;
    for (const line of lines) { y += px * gap; ctx.fillText(line, edge, y, room); }
  };
  if (text.intro) { block(text.intro, (px) => `600 ${px}px ${SANS}`, 36, 24, accent, 90 * u); y += 6 * u; }
  block(text.title, (px) => `700 ${px}px ${SERIF}`, 124, 54, ink, (size === 'post' && photo ? 250 : 400) * u, 1.08);
  y += 48 * u;

  const v = size === 'status' && !photo ? u * 1.35 : u; // the tall one has room for larger text
  const facts = [['Location', text.location], ['Salary', text.salary], ['Experience', text.experience]].filter(([, v]) => v);
  for (const [label, value] of facts) {
    ctx.font = `400 ${30 * v}px ${SANS}`;
    ctx.fillStyle = accent;
    ctx.fillText(label, edge, y + 30 * v);
    let px = 36 * v;
    do { ctx.font = `600 ${px}px ${SANS}`; px -= 1 * v; } while (ctx.measureText(value).width > room - 200 * v && px > 18 * v);
    ctx.fillStyle = ink;
    ctx.fillText(value, edge + 200 * v, y + 30 * v, room - 200 * v);
    y += 58 * v;
  }
  y += 34 * v;
  ctx.font = `400 ${34 * v}px ${SANS}`;
  for (const point of text.points.split('\n').map((p) => p.trim()).filter(Boolean)) {
    const lines = wrap(ctx, point, room - 44 * v);
    if (y + lines.length * 48 * v > footer - 30 * v) break;
    ctx.fillStyle = accent;
    ctx.fillRect(edge, y + 21 * v, 14 * v, 14 * v);
    ctx.fillStyle = ink;
    for (const line of lines) { ctx.fillText(line, edge + 44 * v, y + 38 * v); y += 48 * v; }
    y += 8 * v;
  }
  ctx.fillStyle = accent;
  ctx.fillRect(0, footer, width, height - footer);
  ctx.fillStyle = look === 'ivory' ? '#ffffff' : '#1d1713';
  let px = 42 * u;
  do { ctx.font = `700 ${px}px ${SANS}`; px -= 1 * u; } while (ctx.measureText(text.contact).width > room && px > 18 * u);
  ctx.textBaseline = 'middle';
  ctx.fillText(text.contact, edge, (footer + height) / 2, room);
}

const field = 'w-full px-3 h-10 border border-slate-200 dark:border-darkBorder rounded-xl bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-200';
const LABELS = { intro: 'Small line on top', title: 'Job title', location: 'Location', salary: 'Salary', experience: 'Experience', contact: 'How to apply' };

const JobPoster = () => {
  const { id } = useParams();
  const canvasRef = useRef(null);
  const [text, setText] = useState(null);
  const [size, setSize] = useState('post');
  const [look, setLook] = useState('ivory');
  const [logo, setLogo] = useState(null);
  const [photo, setPhoto] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([api.get(`/jobs/${id}`), loadImage('/brand-logo-512.png')]).then(([res, img]) => {
      const job = res.data.data;
      setLogo(img);
      setText({
        intro: 'We are hiring', title: job.title, location: job.location || '', salary: job.salaryRange || '', experience: job.experience || '',
        points: (job.requiredSkills || []).slice(0, 5).join('\n'), contact: `Apply: ${window.location.host}/careers`,
      });
    }).catch(() => setError('Could not load this job.'));
  }, [id]);
  useEffect(() => { if (text && logo) draw(canvasRef.current, { size, look, text, logo, photo }); }, [text, logo, photo, size, look]);

  const choosePhoto = async (file) => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    try { setPhoto(await loadImage(url)); setError(''); } catch { setError('This picture could not be opened. Try a JPG or PNG.'); } finally { URL.revokeObjectURL(url); }
  };
  const download = () => canvasRef.current.toBlob((blob) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${text.title.replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase()}-${size}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }, 'image/png');

  return (
    <div className="space-y-4 max-w-5xl mx-auto text-slate-700 dark:text-slate-300">
      <div className="flex items-center gap-3">
        <Link to="/jobs" aria-label="Back to jobs" className="p-2 border border-slate-200 dark:border-darkBorder rounded-xl"><ChevronLeft size={16} /></Link>
        <h2 className="text-xl font-extrabold text-slate-800 dark:text-slate-100">Job poster</h2>
      </div>
      {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
      {text && (
        <div className="grid md:grid-cols-[1fr_1.1fr] gap-5 items-start">
          <div className="p-4 bg-white dark:bg-darkCard border border-slate-200/60 dark:border-darkBorder rounded-2xl space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">Size<select value={size} onChange={(e) => setSize(e.target.value)} className={field}>{Object.entries(SIZES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></label>
              <label className="space-y-1">Colours<select value={look} onChange={(e) => setLook(e.target.value)} className={field}>{Object.entries(LOOKS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></label>
            </div>
            {Object.entries(LABELS).map(([key, label]) => (
              <label key={key} className="block space-y-1">{label}<input value={text[key]} maxLength={120} onChange={(e) => setText((t) => ({ ...t, [key]: e.target.value }))} className={field} /></label>
            ))}
            <label className="block space-y-1">Points, one per line<textarea rows="5" value={text.points} maxLength={600} onChange={(e) => setText((t) => ({ ...t, points: e.target.value }))} className={`${field} !h-auto py-2.5 resize-y`} /></label>
            <div className="flex flex-wrap gap-2 pt-1">
              <label className="h-10 px-3 flex items-center gap-1.5 border border-slate-200 dark:border-darkBorder rounded-xl font-semibold cursor-pointer focus-within:ring-2 focus-within:ring-brand-500/40"><ImagePlus size={14} /> {photo ? 'Change photo' : 'Add a photo'}<input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => choosePhoto(e.target.files[0])} className="sr-only" /></label>
              {photo && <button type="button" onClick={() => setPhoto(null)} className="h-10 px-3 font-semibold">Remove photo</button>}
              <button type="button" onClick={download} className="h-10 px-4 flex items-center gap-1.5 bg-brand-600 hover:bg-brand-700 text-white rounded-xl font-semibold"><Download size={14} /> Download</button>
            </div>
          </div>
          <canvas ref={canvasRef} role="img" aria-label={`Poster preview for ${text.title}`} className="w-full max-h-[80vh] object-contain border border-slate-200 dark:border-darkBorder" />
        </div>
      )}
    </div>
  );
};

export default JobPoster;
