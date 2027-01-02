import React, { useEffect, useRef, useState } from 'react';
import { Download, ImagePlus, Loader2, Sparkles } from 'lucide-react';
import api from '../services/api';
import { COLORS, SIZES, STYLES, drawMade, drawPoster, loadFonts } from '../utils/posterArt';

const loadImage = (src) => new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = src; });

const field = 'w-full px-3 h-10 border border-slate-200 dark:border-darkBorder rounded-xl bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-200';
const LABELS = { headline: 'Headline', title: 'Job title', location: 'Location', salary: 'Salary', experience: 'Experience', contact: 'How to apply' };

const textOf = (job) => ({
  headline: 'We’re Hiring', sticker: 'Join our team', title: job.title || '', location: job.location || '', salary: job.salaryRange || '', experience: job.experience || '',
  points: (job.requiredSkills || []).slice(0, 4).join('\n'), contact: `Apply: ${window.location.host}/careers`,
});

const MAX_SIDE = 1400;
// Smaller, and without the hidden details a phone adds, such as the place.
const shrink = (img) => new Promise((resolve, reject) => {
  const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * scale), height: Math.round(img.height * scale) });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('empty'))), 'image/jpeg', 0.88);
});
const messageOf = async (err) => { try { return JSON.parse(await err.response.data.text()).message; } catch { return ''; } };

// The poster follows the job's details, except for the lines changed here.
const PosterMaker = ({ job }) => {
  const canvasRef = useRef(null);
  const [edits, setEdits] = useState({});
  const [size, setSize] = useState('post');
  const [style, setStyle] = useState('silk');
  const [color, setColor] = useState('maroon');
  const [logo, setLogo] = useState(null);
  const [photo, setPhoto] = useState(null);
  const [reference, setReference] = useState(null);
  const [wish, setWish] = useState('');
  const [made, setMade] = useState(null); // { picture, size, words, check }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const text = { ...textOf(job), ...edits };
  const words = JSON.stringify(text);

  useEffect(() => { Promise.all([loadImage('/brand-logo-512.png'), loadFonts()]).then(([img]) => setLogo(img), () => setError('The poster could not be made. Refresh the page and try again.')); }, []);
  useEffect(() => {
    if (!logo) return;
    if (made) drawMade(canvasRef.current, { size: made.size, picture: made.picture, logo });
    else drawPoster(canvasRef.current, { size, style, color, text: JSON.parse(words), logo, photo });
  }, [words, logo, photo, size, style, color, made]);

  const choose = async (file, set) => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    try { const img = await loadImage(url); await img.decode(); set(img); setError(''); } catch { URL.revokeObjectURL(url); setError('This picture could not be opened. Try a JPG or PNG.'); }
  };
  const make = async () => {
    setBusy(true); setError('');
    try {
      const form = new FormData();
      Object.entries({ ...text, size, wish }).forEach(([key, value]) => form.append(key, value));
      form.append('reference', await shrink(reference), 'reference.jpg');
      if (photo) form.append('photo', await shrink(photo), 'photo.jpg');
      const res = await api.post('/jobs/poster', form, { headers: { 'Content-Type': 'multipart/form-data' }, responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const picture = await loadImage(url);
      await picture.decode();
      URL.revokeObjectURL(url);
      setMade({ picture, size, words, check: res.headers['x-poster-check'] || 'unknown' });
    } catch (err) {
      setError(await messageOf(err) || 'The poster could not be made. Please try again.');
    } finally { setBusy(false); }
  };
  const wrong = made ? made.check.split(',').map((key) => (key === 'points' ? 'Points' : LABELS[key])).filter(Boolean) : [];
  const download = () => canvasRef.current.toBlob((blob) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${text.title.replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase()}-${made ? 'poster' : style}-${made ? made.size : size}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }, 'image/png');

  return (
    // Pressing Enter in a poster box must not post the job it sits in.
    <div className="space-y-3 text-slate-700 dark:text-slate-300" onKeyDown={(e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.preventDefault(); }}>
      {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
      {!logo && !error && <p role="status" className="text-xs">Preparing your poster…</p>}
      <div className="grid md:grid-cols-[1fr_1.1fr] gap-5 items-start">
        <div className="p-4 bg-white dark:bg-darkCard border border-slate-200/60 dark:border-darkBorder rounded-2xl space-y-3 text-xs">
          <section className="p-3 space-y-3 rounded-xl border border-brand-600/40 bg-brand-50/50 dark:bg-slate-900" aria-label="Poster from a reference">
            <div className="flex gap-3 items-start">
              {reference && <img src={reference.src} alt="Your reference" className="w-16 max-h-24 object-cover rounded-lg" />}
              <div className="space-y-1">
                <h3 className="text-sm font-semibold">Make it like a poster you love</h3>
                <p>Save a poster from Pinterest or anywhere, then add it here. AI makes yours in the same style, with your job details and logo.</p>
              </div>
            </div>
            <label className="min-h-11 px-3 flex items-center justify-center gap-1.5 border border-dashed border-brand-600/60 rounded-xl font-semibold cursor-pointer focus-within:ring-2 focus-within:ring-brand-500/40"><ImagePlus size={14} /> {reference ? 'Change reference' : 'Add reference poster'}<input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={(e) => choose(e.target.files[0], setReference)} className="sr-only" /></label>
            {reference && <>
              <label className="block space-y-1">Anything to change? (optional)<input value={wish} maxLength={300} placeholder="Use green, show a gold necklace" onChange={(e) => setWish(e.target.value)} className={field} /></label>
              <button type="button" onClick={make} disabled={busy || !text.title.trim()} className="w-full min-h-11 px-4 flex items-center justify-center gap-1.5 bg-brand-600 hover:bg-brand-700 disabled:opacity-60 text-white rounded-xl font-semibold">{busy ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />} {busy ? 'Making your poster…' : made ? 'Make another' : 'Make my poster'}</button>
              <p>{busy ? 'This can take up to 2 minutes. Please keep this page open.' : 'Each poster costs about ₹6 of Google AI.'}</p>
            </>}
          </section>
          <label className="block space-y-1">Size<select value={size} onChange={(e) => setSize(e.target.value)} className={field}>{Object.entries(SIZES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></label>
          {Object.entries(LABELS).map(([key, label]) => (
            <label key={key} className="block space-y-1">{label}<input value={text[key]} maxLength={120} onChange={(e) => setEdits((t) => ({ ...t, [key]: e.target.value }))} className={field} /></label>
          ))}
          <label className="block space-y-1">Points, one per line (those that do not fit are left out)<textarea rows="5" value={text.points} maxLength={600} onChange={(e) => setEdits((t) => ({ ...t, points: e.target.value }))} className={`${field} !h-auto py-2.5 resize-y`} /></label>
          <div className="flex flex-wrap gap-2 pt-1">
            <label className="h-10 px-3 flex items-center gap-1.5 border border-slate-200 dark:border-darkBorder rounded-xl font-semibold cursor-pointer focus-within:ring-2 focus-within:ring-brand-500/40"><ImagePlus size={14} /> {photo ? 'Change photo' : 'Add a photo'}<input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => choose(e.target.files[0], setPhoto)} className="sr-only" /></label>
            {photo && <button type="button" onClick={() => setPhoto(null)} className="h-10 px-3 font-semibold">Remove photo</button>}
            <button type="button" onClick={download} className="h-10 px-4 flex items-center gap-1.5 bg-brand-600 hover:bg-brand-700 text-white rounded-xl font-semibold"><Download size={14} /> Download</button>
          </div>
          <details className="pt-2 border-t border-slate-200 dark:border-darkBorder">
            <summary className="min-h-11 flex items-center font-semibold cursor-pointer">Use a ready-made style instead (free)</summary>
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2" role="group" aria-label="Style">
                {Object.entries(STYLES).map(([k, label]) => <button key={k} type="button" aria-pressed={!made && style === k} onClick={() => { setStyle(k); setMade(null); }} className={`min-h-11 px-3 rounded-xl border font-semibold transition ${!made && style === k ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-200 dark:border-darkBorder hover:bg-slate-50 dark:hover:bg-slate-800/50'}`}>{label}</button>)}
              </div>
              <label className="block space-y-1">Colour<select value={color} onChange={(e) => { setColor(e.target.value); setMade(null); }} className={field}>{Object.entries(COLORS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></label>
            </div>
          </details>
        </div>
        <div className="space-y-2">
          {made && <div role="status" className="text-xs space-y-1">
            {wrong.length > 0 ? <p className="text-rose-600 font-semibold">Check these words before you share it: {wrong.join(', ')}. If they are wrong, press Make another.</p>
              : <p>{made.check === 'ok' ? 'The words match your job details. Please read it once before you share it.' : 'The words could not be checked. Please read them before you share it.'}</p>}
            {(made.words !== words || made.size !== size) && <p className="font-semibold">You changed something. Press Make another to update the poster.</p>}
          </div>}
        <canvas ref={canvasRef} role="img" aria-label={`Poster preview for ${text.title}`} className="w-full max-h-[80vh] object-contain border border-slate-200 dark:border-darkBorder" />
        </div>
      </div>
    </div>
  );
};

export default PosterMaker;
