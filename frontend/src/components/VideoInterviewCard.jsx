import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Video, Loader2, Send } from 'lucide-react';
import api from '../services/api';
import { StatusPill, IntegrityPill, scoreColor } from '../utils/interviewDisplay';

// The AI video interview on a candidate's profile: its result, or a button to invite.
const VideoInterviewCard = ({ candidate, canManage, onMessage }) => {
  const [interview, setInterview] = useState(undefined); // undefined = loading, null = none
  const [busy, setBusy] = useState(false);
  const { _id: id, jobId } = candidate;

  const load = async () => {
    const res = await api.get('/interviews', { params: { candidateId: id } });
    setInterview(res.data.data[0] || null);
  };
  useEffect(() => { load().catch(() => setInterview(null)); }, [id]);

  const invite = async () => {
    if (!window.confirm(`Send ${candidate.name || 'this candidate'} a video interview link on WhatsApp and by email?`)) return;
    setBusy(true);
    try {
      const res = await api.post('/interviews', { candidateId: id });
      onMessage('success', res.data.message);
      await load();
    } catch (err) {
      onMessage('error', err.response?.data?.message || 'Could not send the invite.');
    } finally { setBusy(false); }
  };

  if (interview === undefined || (!interview && (!canManage || !jobId))) return null;
  return (
    <div className="p-4 bg-white dark:bg-darkCard border border-slate-200/60 dark:border-darkBorder rounded-xl shadow-premium dark:shadow-premium-dark">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-xs font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest flex items-center"><Video size={14} className="mr-2" /> AI Video Interview</h3>
        {interview ? (
          <Link to={`/interviews/${interview._id}`} className="text-xs font-semibold text-brand-600 dark:text-brand-400">Open interview</Link>
        ) : (
          <button onClick={invite} disabled={busy} className="flex items-center gap-1.5 px-3 py-2 bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold transition">
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />} Send interview link
          </button>
        )}
      </div>
      {interview && (
        <div className="flex flex-wrap items-center gap-3 mt-3 text-xs text-slate-600 dark:text-slate-300">
          <StatusPill status={interview.status} />
          {interview.score != null && <span>Score <strong className={`text-base ${scoreColor(interview.score)}`}>{interview.score}</strong></span>}
          {interview.integrity?.level && <IntegrityPill integrity={interview.integrity} />}
          {interview.summary && <p className="w-full leading-relaxed">{interview.summary}</p>}
        </div>
      )}
    </div>
  );
};

export default VideoInterviewCard;
