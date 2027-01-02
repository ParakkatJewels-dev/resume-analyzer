import React, { useEffect, useRef, useState } from 'react';
import { Download, ImagePlus } from 'lucide-react';
import { COLORS, SIZES, STYLES, drawPoster, loadFonts } from '../utils/posterArt';

const loadImage = (src) => new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = src; });

const field = 'w-full px-3 h-10 border border-slate-200 dark:border-darkBorder rounded-xl bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-200';
const LABELS = { headline: 'Headline', title: 'Job title', location: 'Location', salary: 'Salary', experience: 'Experience', contact: 'How to apply' };

const textOf = (job) => ({
  headline: 'We’re Hiring', sticker: 'Join our team', title: job.title || '', location: job.location || '', salary: job.salaryRange || '', experience: job.experience || '',
  points: (job.requiredSkills || []).slice(0, 4).join('\n'), contact: `Apply: ${window.location.host}/careers`,
});

// The poster follows the job's details, except for the lines changed here.
const PosterMaker = ({ job }) => {
  const canvasRef = useRef(null);
  const [edits, setEdits] = useState({});
  const [size, setSize] = useState('post');
  const [style, setStyle] = useState('silk');
  const [color, setColor] = useState('maroon');
  const [logo, setLogo] = useState(null);
  const [photo, setPhoto] = useState(null);
  const [error, setError] = useState('');
  const text = { ...textOf(job), ...edits };
  const words = JSON.stringify(text);

  useEffect(() => { Promise.all([loadImage('/brand-logo-512.png'), loadFonts()]).then(([img]) => setLogo(img), () => setError('The poster could not be made. Refresh the page and try again.')); }, []);
  useEffect(() => { if (logo) drawPoster(canvasRef.current, { size, style, color, text: JSON.parse(words), logo, photo }); }, [words, logo, photo, size, style, color]);

  const choosePhoto = async (file) => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    try { setPhoto(await loadImage(url)); setError(''); } catch { setError('This picture could not be opened. Try a JPG or PNG.'); } finally { URL.revokeObjectURL(url); }
  };
  const download = () => canvasRef.current.toBlob((blob) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${text.title.replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase()}-${style}-${size}.png`;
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
          <fieldset className="space-y-1"><legend>Style</legend>
            <div className="grid grid-cols-2 gap-2">
              {Object.entries(STYLES).map(([k, label]) => <button key={k} type="button" aria-pressed={style === k} onClick={() => setStyle(k)} className={`min-h-11 px-3 rounded-xl border font-semibold transition ${style === k ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-200 dark:border-darkBorder hover:bg-slate-50 dark:hover:bg-slate-800/50'}`}>{label}</button>)}
            </div>
          </fieldset>
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">Colour<select value={color} onChange={(e) => setColor(e.target.value)} className={field}>{Object.entries(COLORS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></label>
            <label className="space-y-1">Size<select value={size} onChange={(e) => setSize(e.target.value)} className={field}>{Object.entries(SIZES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></label>
          </div>
          {Object.entries(LABELS).map(([key, label]) => (
            <label key={key} className="block space-y-1">{label}<input value={text[key]} maxLength={120} onChange={(e) => setEdits((t) => ({ ...t, [key]: e.target.value }))} className={field} /></label>
          ))}
          <label className="block space-y-1">Points, one per line (those that do not fit are left out)<textarea rows="5" value={text.points} maxLength={600} onChange={(e) => setEdits((t) => ({ ...t, points: e.target.value }))} className={`${field} !h-auto py-2.5 resize-y`} /></label>
          <div className="flex flex-wrap gap-2 pt-1">
            <label className="h-10 px-3 flex items-center gap-1.5 border border-slate-200 dark:border-darkBorder rounded-xl font-semibold cursor-pointer focus-within:ring-2 focus-within:ring-brand-500/40"><ImagePlus size={14} /> {photo ? 'Change photo' : 'Add a photo'}<input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => choosePhoto(e.target.files[0])} className="sr-only" /></label>
            {photo && <button type="button" onClick={() => setPhoto(null)} className="h-10 px-3 font-semibold">Remove photo</button>}
            <button type="button" onClick={download} className="h-10 px-4 flex items-center gap-1.5 bg-brand-600 hover:bg-brand-700 text-white rounded-xl font-semibold"><Download size={14} /> Download</button>
          </div>
        </div>
        <canvas ref={canvasRef} role="img" aria-label={`Poster preview for ${text.title}`} className="w-full max-h-[80vh] object-contain border border-slate-200 dark:border-darkBorder" />
      </div>
    </div>
  );
};

export default PosterMaker;
