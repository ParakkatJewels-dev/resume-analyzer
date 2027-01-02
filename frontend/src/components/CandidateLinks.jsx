import React, { useCallback, useEffect, useState } from 'react';
import { Copy, FileText, Loader2, CalendarClock, X } from 'lucide-react';
import api from '../services/api';

const field = 'w-full px-3 h-10 border border-slate-200 dark:border-darkBorder rounded-lg bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-200';
const button = 'flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold disabled:opacity-40 transition';
const when = (d) => new Date(d).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const STATUS = { open: 'Waiting for an answer', accepted: 'Accepted', declined: 'Declined', cancelled: 'Cancelled', expired: 'Expired' };

const letterFor = (candidate) => `Dear ${candidate.name},

We are pleased to offer you the position of ${candidate.jobId?.title || '[job title]'} at Parakkat Jewels.

Start date: [date]
Work location: [location]
Salary: [amount] per month
Working hours: [hours]
Probation: [period]

Please read this offer carefully. To accept it, type your full name below. If you have any questions, contact our HR team before you answer.

Regards,
[name]
Parakkat Jewels`;

// Links the recruiter shares: one to choose a meeting time, one to answer an offer.
const CandidateLinks = ({ candidate, onMessage }) => {
  const [links, setLinks] = useState([]);
  const [form, setForm] = useState(''); // '' | meeting | offer
  const [slots, setSlots] = useState(['']);
  const [meeting, setMeeting] = useState({ stage: 'HR Round', mode: 'Online', place: '' });
  const [letter, setLetter] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setLinks((await api.get('/candidate-links', { params: { candidateId: candidate._id } })).data.data); } catch { /* the card stays empty */ }
  }, [candidate._id]);
  useEffect(() => { load(); }, [load]);

  const act = async (request, done) => {
    setBusy(true);
    try { await request(); setForm(''); onMessage('success', done); await load(); } catch (err) {
      onMessage('error', err.response?.data?.message || 'That did not work. Please try again.');
    } finally { setBusy(false); }
  };
  const create = (e) => {
    e.preventDefault();
    const body = form === 'meeting' ? { ...meeting, slots: slots.filter(Boolean).map((s) => new Date(s).toISOString()) } : { letter };
    act(() => api.post('/candidate-links', { candidateId: candidate._id, kind: form, ...body }), 'Link ready. Copy it and send it to the candidate.');
  };
  const copy = async (url) => { try { await navigator.clipboard.writeText(url); onMessage('success', 'Link copied.'); } catch { window.prompt('Copy this link:', url); } };
  const unfinished = /\[[^\]\n]+\]/.test(letter);

  return (
    <section className="p-4 bg-white dark:bg-darkCard border border-slate-200/60 dark:border-darkBorder rounded-xl shadow-premium dark:shadow-premium-dark space-y-3 text-xs text-slate-700 dark:text-slate-300">
      <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">Meeting and offer</h3>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setForm(form === 'meeting' ? '' : 'meeting')} className={`${button} border border-slate-200 dark:border-darkBorder`}><CalendarClock size={14} /> Let them choose a time</button>
        <button type="button" onClick={() => { setLetter((l) => l || letterFor(candidate)); setForm(form === 'offer' ? '' : 'offer'); }} className={`${button} border border-slate-200 dark:border-darkBorder`}><FileText size={14} /> Offer letter</button>
      </div>
      {form && (
        <form onSubmit={create} className="space-y-2.5">
          {form === 'meeting' ? (
            <>
              {slots.map((slot, i) => (
                <div key={i} className="flex gap-2">
                  <input type="datetime-local" required aria-label={`Time ${i + 1}`} value={slot} onChange={(e) => setSlots((list) => list.map((s, j) => (j === i ? e.target.value : s)))} className={field} />
                  {slots.length > 1 && <button type="button" aria-label={`Remove time ${i + 1}`} onClick={() => setSlots((list) => list.filter((_, j) => j !== i))} className="px-2"><X size={15} /></button>}
                </div>
              ))}
              {slots.length < 20 && <button type="button" onClick={() => setSlots((list) => [...list, ''])} className="font-semibold text-brand-600 dark:text-brand-400 py-1">Add another time</button>}
              <div className="grid sm:grid-cols-2 gap-2">
                <select aria-label="Type of meeting" value={meeting.stage} onChange={(e) => setMeeting((m) => ({ ...m, stage: e.target.value }))} className={field}>{['HR Round', 'Technical Round', 'Interview'].map((s) => <option key={s}>{s}</option>)}</select>
                <select aria-label="Online or in person" value={meeting.mode} onChange={(e) => setMeeting((m) => ({ ...m, mode: e.target.value }))} className={field}><option>Online</option><option>In person</option></select>
              </div>
              <input required maxLength={300} value={meeting.place} onChange={(e) => setMeeting((m) => ({ ...m, place: e.target.value }))} placeholder={meeting.mode === 'Online' ? 'Meeting link' : 'Address'} aria-label={meeting.mode === 'Online' ? 'Meeting link' : 'Address'} className={field} />
            </>
          ) : (
            <>
              <textarea rows="14" required maxLength={8000} value={letter} onChange={(e) => setLetter(e.target.value)} aria-label="Offer letter" className={`${field} !h-auto py-2.5 leading-relaxed resize-y`} />
              {unfinished && <p role="status" className="text-amber-700 dark:text-amber-400">Replace everything in [brackets] before you create the link.</p>}
            </>
          )}
          <button type="submit" disabled={busy || (form === 'offer' && unfinished)} className={`${button} bg-brand-600 hover:bg-brand-700 text-white`}>{busy && <Loader2 size={14} className="animate-spin" />} Create link</button>
          <p className="text-slate-500 dark:text-slate-400">Nothing is sent automatically. You copy the link and send it.</p>
        </form>
      )}
      {links.length > 0 && (
        <ul className="divide-y divide-slate-100 dark:divide-darkBorder">
          {links.map((l) => (
            <li key={l._id} className="py-2.5 flex flex-wrap items-center gap-2">
              <div className="flex-1 min-w-40">
                <p className="font-semibold">{l.kind === 'meeting' ? 'Meeting time' : 'Offer letter'}: {l.kind === 'meeting' && l.status === 'accepted' ? when(l.chosenSlot) : STATUS[l.status]}</p>
                {l.status === 'open' && <p className="text-slate-500 dark:text-slate-400">Works until {when(l.expiresAt)}</p>}
                {l.details.signedName && <p className="text-slate-500 dark:text-slate-400">Signed by {l.details.signedName}, {when(l.answeredAt)}</p>}
              </div>
              {l.status === 'open' && (
                <>
                  <button type="button" onClick={() => copy(l.url)} className={`${button} border border-slate-200 dark:border-darkBorder`}><Copy size={13} /> Copy link</button>
                  <button type="button" disabled={busy} onClick={() => window.confirm('Cancel this link? It will stop working.') && act(() => api.delete(`/candidate-links/${l._id}`), 'Link cancelled.')} className={button}>Cancel</button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

export default CandidateLinks;
