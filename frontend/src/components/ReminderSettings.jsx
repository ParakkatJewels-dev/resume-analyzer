import React, { useState } from 'react';
import { Bell, Loader2 } from 'lucide-react';
import api from '../services/api';

const ReminderSettings = ({ enabled, hours, onSaved }) => {
  const [after, setAfter] = useState(hours || 24);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const save = async (next) => {
    if (next && !enabled && !window.confirm('Switch on WhatsApp reminders? From now on, people who do not reply in time get one automatic message.')) return;
    setBusy(true);
    try {
      const { data } = await api.put('/integrations/reminders', { enabled: next, hours: after });
      setNote(data.message);
      await onSaved();
    } catch (err) { setNote(err.response?.data?.message || 'Could not save. Please try again.'); } finally { setBusy(false); }
  };
  return (
    <div className="p-4 bg-white dark:bg-darkCard border border-slate-200/60 dark:border-darkBorder rounded-2xl shadow-premium dark:shadow-premium-dark">
      <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200 flex items-center gap-2"><Bell size={14} className="text-emerald-500" /> WhatsApp reminders: {enabled ? 'on' : 'off'}</h3>
      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">One reminder to people who have not sent a CV, and one to people who have not started their interview. Sent between 9 am and 8 pm. People messaged before you switch this on never get one.</p>
      <div className="flex flex-wrap items-center gap-2 mt-3 text-xs text-slate-700 dark:text-slate-300">
        <label className="flex items-center gap-2">Send after
          <input type="number" min="6" max="96" value={after} onChange={(e) => setAfter(e.target.value)} className="h-9 w-16 px-2 border border-slate-200 dark:border-darkBorder rounded-lg bg-white dark:bg-slate-900" /> hours
        </label>
        <button type="button" disabled={busy} onClick={() => save(!enabled)} className={`h-9 px-3 rounded-xl font-semibold flex items-center gap-1.5 disabled:opacity-40 ${enabled ? 'border border-slate-200 dark:border-darkBorder' : 'bg-brand-600 hover:bg-brand-700 text-white'}`}>
          {busy && <Loader2 size={13} className="animate-spin" />} {enabled ? 'Switch off' : 'Switch on'}
        </button>
        {enabled && <button type="button" disabled={busy} onClick={() => save(true)} className="h-9 px-3 rounded-xl font-semibold bg-brand-600 hover:bg-brand-700 text-white disabled:opacity-40">Save hours</button>}
        <span role="status">{note}</span>
      </div>
    </div>
  );
};

export default ReminderSettings;
