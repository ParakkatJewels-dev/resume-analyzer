import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Mic, Sparkles, Square } from 'lucide-react';
import api from '../services/api';

const MAX_SECONDS = 180;
const FORMATS = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
const messageOf = (err) => err.response?.data?.message || 'Something went wrong. Check your connection and try again.';
const btn = 'flex items-center justify-center gap-2 min-h-11 px-4 text-xs font-semibold rounded-xl transition disabled:opacity-40 disabled:cursor-not-allowed';

// Describe the job by voice or text. The words stay editable, because speech is
// sometimes misheard, and the AI only fills the form: nothing is posted from here.
const JobBrief = ({ value, onChange, onDraft }) => {
  const [state, setState] = useState(''); // '' | recording | listening | drafting
  const [left, setLeft] = useState(MAX_SECONDS);
  const [error, setError] = useState('');
  const [notes, setNotes] = useState(null); // { missing, leftOut } from the last draft
  const recorderRef = useRef(null);

  // Leaving the page switches the microphone off.
  useEffect(() => () => { const r = recorderRef.current; if (r) { r.onstop = null; r.stream.getTracks().forEach((t) => t.stop()); } }, []);

  useEffect(() => {
    if (state !== 'recording') return undefined;
    const ends = Date.now() + MAX_SECONDS * 1000;
    const timer = setInterval(() => {
      const s = Math.ceil((ends - Date.now()) / 1000);
      setLeft(Math.max(0, s));
      if (s <= 0 && recorderRef.current?.state === 'recording') recorderRef.current.stop();
    }, 250);
    return () => clearInterval(timer);
  }, [state]);

  const listen = async (chunks, type) => {
    setState('listening');
    try {
      const form = new FormData();
      form.append('audio', new Blob(chunks, { type }), type.includes('mp4') ? 'brief.mp4' : 'brief.webm');
      const { data } = await api.post('/jobs/brief/voice', form, { headers: { 'Content-Type': 'multipart/form-data' } });
      onChange((current) => `${current.trim()}${current.trim() ? '\n' : ''}${data.data.text}`.slice(0, 5000));
    } catch (err) { setError(messageOf(err)); } finally { setState(''); }
  };

  const record = async () => {
    setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const mimeType = FORMATS.find((f) => MediaRecorder.isTypeSupported(f));
      const recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 48000 });
      const chunks = [];
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        recorderRef.current = null;
        listen(chunks, (recorder.mimeType || mimeType || 'audio/webm').split(';')[0]);
      };
      recorderRef.current = recorder;
      recorder.start(1000);
      setLeft(MAX_SECONDS);
      setState('recording');
    } catch (err) {
      setError(err.name === 'NotAllowedError' ? 'Microphone access is blocked. Allow it for this site in your browser, or type below.' : 'Could not start the microphone. You can type below.');
    }
  };

  const draft = async () => {
    setState('drafting');
    setError('');
    setNotes(null);
    try {
      const { data } = await api.post('/jobs/brief/draft', { brief: value });
      if (await onDraft(data.data.job, data.data.mustHaves)) setNotes(data.data);
    } catch (err) { setError(messageOf(err)); } finally { setState(''); }
  };

  const recording = state === 'recording';
  return (
    <section aria-labelledby="brief-title" className="p-4 bg-white dark:bg-darkCard border border-slate-200/60 dark:border-darkBorder rounded-2xl shadow-premium dark:shadow-premium-dark space-y-3">
      <div>
        <h3 id="brief-title" className="text-sm font-bold text-slate-800 dark:text-slate-100">Tell us who you need</h3>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Speak in Malayalam or English. Say what the job is, how it helps your business, the qualification and the kind of person you want.</p>
      </div>
      <textarea
        rows="4" maxLength={5000} value={value} onChange={(e) => onChange(() => e.target.value)} disabled={state === 'listening' || state === 'drafting'}
        aria-label="Description of the person you need"
        placeholder="Press Speak, or type here. For example: I need a sales executive for our Kochi showroom. They should have one year of jewellery sales experience and speak good Malayalam…"
        className="w-full p-3 border border-slate-200 dark:border-darkBorder rounded-xl bg-slate-50/50 dark:bg-slate-900 text-sm leading-relaxed text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 resize-y disabled:opacity-60"
      />
      <div className="flex flex-wrap items-center gap-2">
        {recording ? (
          <button key="stop" type="button" onClick={() => recorderRef.current?.stop()} className={`${btn} bg-rose-600 hover:bg-rose-700 text-white tabular-nums`}>
            <Square size={13} fill="currentColor" /> Stop ({Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} left)
          </button>
        ) : (
          <button key="speak" type="button" onClick={record} disabled={!!state || !window.MediaRecorder} className={`${btn} border border-slate-300 dark:border-darkBorder text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-900`}>
            {state === 'listening' ? <Loader2 size={15} className="animate-spin" /> : <Mic size={15} />} {state === 'listening' ? 'Writing down what you said…' : value.trim() ? 'Speak more' : 'Speak'}
          </button>
        )}
        <button type="button" onClick={draft} disabled={!!state || value.trim().length < 15} className={`${btn} bg-brand-600 hover:bg-brand-700 text-white`}>
          {state === 'drafting' ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />} {state === 'drafting' ? 'Preparing the job…' : 'Prepare the job'}
        </button>
      </div>
      {error && <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}
      {notes && (
        <div role="status" className="p-3 rounded-xl text-xs leading-relaxed border bg-amber-500/10 text-amber-900 dark:text-amber-100 border-amber-500/20 space-y-2">
          <p className="font-semibold">The form below is filled in. Please check it before you post.</p>
          {notes.missing?.length > 0 && <div><p>You did not mention:</p><ul className="list-disc pl-4">{notes.missing.map((m) => <li key={m}>{m}</li>)}</ul></div>}
          {notes.leftOut?.length > 0 && <div><p>Left out, because a job posting should not ask for it:</p><ul className="list-disc pl-4">{notes.leftOut.map((m) => <li key={m}>{m}</li>)}</ul></div>}
        </div>
      )}
    </section>
  );
};

export default JobBrief;
