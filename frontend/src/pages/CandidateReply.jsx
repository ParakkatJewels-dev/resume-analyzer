import React, { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import api from '../services/api';
import usePageTitle from '../hooks/usePageTitle';

const when = (d) => new Date(d).toLocaleString([], { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });
const primary = 'w-full min-h-12 px-4 bg-[#7a5f35] hover:bg-[#664f2b] text-white text-sm font-semibold disabled:opacity-50 flex items-center justify-center gap-2';

// Where a candidate chooses a meeting time or answers a job offer.
const CandidateReply = () => {
  usePageTitle('Parakkat Jewels — Recruitment');
  const { token } = useParams();
  const [data, setData] = useState(null);
  const [problem, setProblem] = useState('');
  const [slot, setSlot] = useState('');
  const [name, setName] = useState('');
  const [declining, setDeclining] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try { setData((await api.get(`/public/reply/${token}`)).data.data); } catch (err) { setProblem(err.response?.data?.message || 'Could not load this page. Check your internet connection and refresh.'); }
  }, [token]);
  useEffect(() => { load(); }, [load]);

  const send = async (body) => {
    setBusy(true);
    setError('');
    try {
      const res = await api.post(`/public/reply/${token}`, body);
      setData((d) => ({ ...d, ...res.data.data }));
    } catch (err) {
      setError(err.response?.data?.message || 'Your answer was not saved. Check your connection and try again.');
      if (err.response?.status === 409) { setSlot(''); load(); }
    } finally { setBusy(false); }
  };

  const Message = ({ icon: Icon, title, children }) => <div className="text-center"><Icon className="mx-auto mb-3 text-[#8a6d3f] dark:text-[#c5a880]" size={34} /><h1 className="text-xl font-semibold">{title}</h1><p className="text-sm leading-relaxed mt-2 break-words">{children}</p></div>;
  let body;
  if (problem) body = Message({ icon: AlertCircle, title: 'This page is not available', children: problem });
  else if (!data) body = <Loader2 size={28} className="animate-spin mx-auto text-[#8a6d3f]" aria-label="Loading" />;
  else if (data.kind === 'meeting' && data.status === 'accepted') body = Message({ icon: CheckCircle2, title: 'Your meeting is booked', children: <>{when(data.chosenSlot)}<br />{data.mode}: {data.place}</> });
  else if (data.status === 'accepted') body = Message({ icon: CheckCircle2, title: 'You accepted the offer', children: 'Thank you. Our HR team will contact you about the next steps.' });
  else if (data.status === 'declined') body = Message({ icon: CheckCircle2, title: 'You declined the offer', children: 'Thank you for telling us. We wish you well.' });
  else if (data.kind === 'meeting') {
    body = (
      <form onSubmit={(e) => { e.preventDefault(); send({ slot }); }}>
        <h1 className="text-xl font-semibold">Choose a time for your meeting</h1>
        <p className="text-sm leading-relaxed mt-2">For <strong>{data.jobTitle}</strong>. {data.mode}. Times are shown in your phone’s time zone.</p>
        <fieldset className="mt-5 space-y-2"><legend className="sr-only">Available times</legend>
          {data.slots.map((s) => (
            <label key={s} className={`min-h-12 px-4 flex items-center gap-3 border text-sm cursor-pointer ${slot === s ? 'border-[#8a6d3f] bg-[#8a6d3f]/10 font-semibold' : 'luxury-border-thin'}`}>
              <input type="radio" name="slot" checked={slot === s} onChange={() => setSlot(s)} className="accent-[#8a6d3f]" /> {when(s)}
            </label>
          ))}
        </fieldset>
        {!data.slots.length && <p className="text-sm">All the times are taken. Please reply to the person who sent you this link.</p>}
        {data.slots.length > 0 && <button type="submit" disabled={!slot || busy} className={`${primary} mt-5`}>{busy && <Loader2 size={16} className="animate-spin" />} Book this time</button>}
      </form>
    );
  } else {
    body = (
      <form onSubmit={(e) => { e.preventDefault(); send({ accept: true, name }); }}>
        <h1 className="text-xl font-semibold">Your job offer</h1>
        <div className="mt-4 p-4 border luxury-border-thin text-sm leading-relaxed whitespace-pre-wrap break-words">{data.letter}</div>
        <button type="button" onClick={() => window.print()} className="mt-3 min-h-11 text-sm font-semibold underline underline-offset-4 print:hidden">Print or save as PDF</button>
        <div className="print:hidden">
          <label className="block text-sm font-semibold mt-4">Type your full name to accept
            <input required minLength={2} maxLength={120} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} className="w-full h-12 mt-2 px-4 border text-base font-normal luxury-input focus:outline-none" />
          </label>
          <button type="submit" disabled={busy || name.trim().length < 2} className={`${primary} mt-4`}>{busy && <Loader2 size={16} className="animate-spin" />} Accept the offer</button>
          {declining ? (
            <div className="mt-4 text-sm text-center"><p>Decline this offer? You cannot change this later.</p>
              <div className="grid grid-cols-2 gap-3 mt-3"><button type="button" onClick={() => setDeclining(false)} className="min-h-12 border luxury-border-thin font-semibold">Go back</button><button type="button" disabled={busy} onClick={() => send({ accept: false })} className="min-h-12 border border-current font-semibold">Yes, decline</button></div>
            </div>
          ) : <button type="button" onClick={() => setDeclining(true)} className="w-full min-h-12 mt-2 text-sm font-semibold underline underline-offset-4">Decline</button>}
        </div>
      </form>
    );
  }
  return (
    <div className="min-h-dvh bg-luxury-gradient text-[#1c1c1c] dark:text-[#f5efe9] font-luxury flex flex-col items-center justify-center px-4 py-8">
      <main className="w-full max-w-lg">
        <p className="text-center text-xs font-semibold mb-5 text-[#8a6d3f] dark:text-[#c5a880]">Parakkat Jewels · Recruitment</p>
        <div className="bg-white/85 dark:bg-[#151210]/85 border luxury-border-thin p-5 sm:p-8">{body}{error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-400 mt-4">{error}</p>}</div>
      </main>
    </div>
  );
};

export default CandidateReply;
