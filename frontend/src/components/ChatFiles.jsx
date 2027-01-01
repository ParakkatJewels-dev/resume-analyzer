import React, { useState, useEffect, useCallback } from 'react';
import api from '../services/api';
import { Loader2, FileText, MessageCircle, Trash2, UserCheck } from 'lucide-react';

const btn = 'inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg transition disabled:opacity-50';
const errorText = (err, fallback) => err.response?.data?.message || fallback;

// One file someone sent on WhatsApp. Nothing is chosen for the recruiter: a phone
// number can be shared, so they open the file and pick the applicant themselves.
const ChatFile = ({ file, onDone }) => {
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState((file.phone || '').slice(-10));
  const [people, setPeople] = useState([]);
  const [chosen, setChosen] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!opened) return undefined;
    let current = true;
    const t = setTimeout(async () => {
      try {
        const res = await api.get('/candidates/leads', { params: { search: search.trim(), pageSize: 50 } });
        if (!current) return;
        setPeople((res.data.data || []).filter((p) => !p.hasResume));
        setChosen('');
      } catch { if (current) setError('Could not load applicants.'); }
    }, 300);
    return () => { current = false; clearTimeout(t); };
  }, [opened, search]);

  const run = async (work, fallback) => {
    setBusy(true); setError('');
    try { await work(); } catch (err) { setError(errorText(err, fallback)); } finally { setBusy(false); }
  };

  const open = () => {
    const tab = window.open('', '_blank'); // before the request, or the browser blocks it
    if (tab) tab.opener = null;
    return run(async () => {
      try {
        const res = await api.get(`/chat-files/${file._id}/url`);
        if (!tab) throw new Error('blocked');
        tab.location.replace(res.data.url);
        setOpened(true);
      } catch (err) { tab?.close(); throw err; }
    }, 'Could not open the file. Allow pop-ups for this site and try again.');
  };

  const attach = () => {
    const person = people.find((p) => p._id === chosen);
    if (!person || !window.confirm(`Is this really ${person.name || 'this applicant'}’s résumé, for ${person.job?.title || 'this job'}?\n\nIt will be added to their application and sent for AI analysis.`)) return;
    run(async () => {
      const res = await api.post(`/chat-files/${file._id}/attach`, { candidateId: chosen, confirmed: true });
      onDone('success', res.data.message);
    }, 'Could not add the file.');
  };

  const discard = () => {
    if (!window.confirm('Delete this file? This cannot be undone.')) return;
    run(async () => {
      const res = await api.delete(`/chat-files/${file._id}`);
      onDone('success', res.data.message);
    }, 'Could not delete the file.');
  };

  return (
    <li className="p-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex-1 min-w-[180px]">
          <p className="text-xs font-semibold text-slate-700 dark:text-slate-200 break-all">{file.fileName || 'File without a name'}</p>
          <p className="text-[11px] text-slate-500">From +{file.phone} · {new Date(file.receivedAt).toLocaleString()}</p>
        </div>
        {file.hasFile
          ? <button type="button" onClick={open} disabled={busy} className={`${btn} bg-brand-500/10 text-brand-600 dark:text-brand-400 hover:bg-brand-500/20`}><FileText size={12} /> Open file</button>
          : <span className="text-[11px] text-amber-700 dark:text-amber-400">The file did not arrive. Ask them to send it again.</span>}
        <button type="button" onClick={discard} disabled={busy} className={`${btn} text-rose-600 hover:bg-rose-500/10`}><Trash2 size={12} /> Delete</button>
      </div>
      {opened && (
        <div className="flex flex-col sm:flex-row gap-2">
          <input aria-label="Find the applicant" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, email or phone"
            className="h-9 px-3 text-xs rounded-lg border border-slate-200 dark:border-darkBorder bg-white dark:bg-darkCard text-slate-700 dark:text-slate-200" />
          <select aria-label="Applicant" value={chosen} onChange={(e) => setChosen(e.target.value)}
            className="h-9 px-2 flex-1 min-w-0 text-xs rounded-lg border border-slate-200 dark:border-darkBorder bg-white dark:bg-darkCard text-slate-700 dark:text-slate-200">
            <option value="">{people.length ? 'Choose whose résumé this is…' : 'No applicant without a résumé matches'}</option>
            {people.map((p) => <option key={p._id} value={p._id}>{[p.name || 'No name', p.job?.title, p.email || p.phone].filter(Boolean).join(' · ')}</option>)}
          </select>
          <button type="button" onClick={attach} disabled={busy || !chosen} className={`${btn} justify-center bg-emerald-600 hover:bg-emerald-700 text-white`}>
            {busy ? <Loader2 size={12} className="animate-spin" /> : <UserCheck size={12} />} Add to application
          </button>
        </div>
      )}
      {error && <p role="alert" className="text-[11px] text-rose-600">{error}</p>}
    </li>
  );
};

const ChatFiles = ({ onChange }) => {
  const [files, setFiles] = useState([]);
  const [total, setTotal] = useState(0);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get('/chat-files');
      setFiles(res.data.data || []); setTotal(res.data.total || 0); setFailed(false);
    } catch { setFailed(true); }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (failed) return <p className="text-[11px] text-rose-600">Could not load the files sent on WhatsApp. <button type="button" onClick={load} className="underline">Try again</button></p>;
  if (!total) return null;
  return (
    <section className="bg-white dark:bg-darkCard border border-amber-500/30 rounded-2xl overflow-hidden">
      <div className="p-3 bg-amber-500/5 border-b border-amber-500/20">
        <h3 className="text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5"><MessageCircle size={14} /> Files sent on WhatsApp ({total})</h3>
        <p className="text-[11px] text-slate-500 mt-0.5">Open each file, then choose whose it is. A matching phone number is not proof, because numbers can be shared.</p>
      </div>
      <ul className="divide-y divide-slate-100 dark:divide-darkBorder/60">
        {files.map((f) => <ChatFile key={f._id} file={f} onDone={(type, text) => { onChange(type, text); load(); }} />)}
      </ul>
      {total > files.length && <p className="p-3 text-[11px] text-slate-500">Showing the oldest {files.length}. More appear as you clear these.</p>}
    </section>
  );
};

export default ChatFiles;
