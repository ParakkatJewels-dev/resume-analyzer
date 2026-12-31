import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { Video, Loader2, RefreshCw, Send, CheckCircle2, AlertCircle, ChevronLeft, ChevronRight } from 'lucide-react';
import api from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useLiveRefresh } from '../hooks/useLiveRefresh';
import { STATUS, StatusPill, IntegrityPill, scoreColor, fmtWhen } from '../utils/interviewDisplay';

const selectCls = 'h-10 px-3 text-xs bg-white dark:bg-darkCard border border-slate-200 dark:border-darkBorder rounded-xl text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-brand-500/30';
const cardCls = 'bg-white dark:bg-darkCard border border-slate-200/60 dark:border-darkBorder rounded-2xl shadow-premium dark:shadow-premium-dark';
const Score = ({ value }) => (value == null
  ? <span className="text-slate-400">—</span>
  : <span className={`font-bold tabular-nums ${scoreColor(value)}`}>{value}</span>);

// AI video interviews, best interview score first.
const Interviews = () => {
  const { user } = useAuth();
  const canManage = ['Admin', 'Recruiter'].includes(user?.role);
  const [jobs, setJobs] = useState([]);
  const [data, setData] = useState({ rows: [], total: 0, pageSize: 25 });
  const [filters, setFilters] = useState({ jobId: '', status: '', page: 1 });
  const [topCount, setTopCount] = useState(10);
  const [loading, setLoading] = useState(true);
  const [inviting, setInviting] = useState(false);
  const [flash, setFlash] = useState(null);

  useEffect(() => {
    api.get('/jobs').then((res) => setJobs(res.data.data || [])).catch(() => {});
  }, []);

  const load = useCallback(async () => {
    try {
      const params = Object.fromEntries(Object.entries(filters).filter(([, v]) => v));
      const res = await api.get('/interviews', { params });
      setData({ rows: res.data.data, total: res.data.total, pageSize: res.data.pageSize });
    } catch {
      setFlash({ type: 'error', text: 'Could not load interviews.' });
    } finally { setLoading(false); }
  }, [filters]);
  useEffect(() => { load(); }, [load]);
  useLiveRefresh(load, { pollMs: 20000 });

  const setFilter = (patch) => { setLoading(true); setFilters((f) => ({ ...f, page: 1, ...patch })); };

  const inviteTop = async () => {
    const job = jobs.find((j) => j._id === filters.jobId);
    if (!window.confirm(`Send a video interview link to the top ${topCount} candidate(s) for "${job?.title}" who have not been invited yet? They are messaged on WhatsApp and by email.`)) return;
    setInviting(true);
    try {
      const res = await api.post('/interviews/invite-top', { jobId: filters.jobId, count: topCount });
      setFlash({ type: 'success', text: res.data.message });
      await load();
    } catch (err) {
      setFlash({ type: 'error', text: err.response?.data?.message || 'Could not send the invites.' });
    } finally { setInviting(false); }
  };

  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));

  return (
    <div className="space-y-4 max-w-7xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-extrabold text-slate-800 dark:text-slate-100 flex items-center gap-2"><Video size={20} className="text-brand-500" /> Video interviews</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">Ranked by interview score. Integrity flags never change the score; watch the recording before you decide.</p>
        </div>
        <button onClick={() => { setLoading(true); load(); }} className="self-start flex items-center gap-1.5 px-3 py-2 border border-slate-200 dark:border-darkBorder text-slate-600 dark:text-slate-300 rounded-xl text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800/50 transition">
          {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} Refresh
        </button>
      </div>

      {flash && (
        <div role="status" className={`flex items-center gap-2 p-3 rounded-xl text-xs font-medium border ${flash.type === 'success' ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20' : 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20'}`}>
          {flash.type === 'success' ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />} {flash.text}
        </div>
      )}

      <div className={`${cardCls} p-3 flex flex-wrap items-center gap-2`}>
        <select aria-label="Job" value={filters.jobId} onChange={(e) => setFilter({ jobId: e.target.value })} className={`${selectCls} w-full sm:w-64`}>
          <option value="">All jobs</option>
          {jobs.map((j) => <option key={j._id} value={j._id}>{j.title}</option>)}
        </select>
        <select aria-label="Status" value={filters.status} onChange={(e) => setFilter({ status: e.target.value })} className={`${selectCls} w-full sm:w-44`}>
          <option value="">Any status</option>
          <option value="link_request">New link requested</option>
          {Object.entries(STATUS).map(([value, s]) => <option key={value} value={value}>{s.label}</option>)}
        </select>
        {canManage && (
          <div className="flex items-center gap-2 sm:ml-auto w-full sm:w-auto">
            <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              Invite top
              <input type="number" min="1" max="200" value={topCount} onChange={(e) => setTopCount(e.target.value)} className={`${selectCls} w-16`} />
            </label>
            <button
              onClick={inviteTop} disabled={!filters.jobId || inviting || !(topCount >= 1)}
              title={filters.jobId ? undefined : 'Choose a job first'}
              className="flex items-center gap-1.5 h-10 px-4 bg-brand-600 hover:bg-brand-700 disabled:opacity-40 text-white rounded-xl text-xs font-semibold transition"
            >
              {inviting ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} {filters.jobId ? 'Send invites' : 'Choose a job first'}
            </button>
          </div>
        )}
      </div>

      <div className={`${cardCls} overflow-x-auto`}>
        {!data.rows.length ? (
          <div className="py-16 text-center text-xs text-slate-500 dark:text-slate-400">
            {loading ? <Loader2 size={24} className="animate-spin text-brand-500 mx-auto" /> : 'No interviews yet. Turn on video interviews in a job’s settings, or choose a job above and invite its top candidates.'}
          </div>
        ) : (
          <table className="w-full text-xs text-left">
            <thead className="text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200/60 dark:border-darkBorder">
              <tr>{['Candidate', 'Status', 'Interview', 'Résumé', 'Integrity', 'Invited'].map((h) => <th key={h} className="px-4 py-3 font-semibold whitespace-nowrap">{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-darkBorder">
              {data.rows.map((r) => (
                <tr key={r._id} className="hover:bg-slate-50 dark:hover:bg-slate-800/30 text-slate-700 dark:text-slate-200">
                  <td className="px-4 py-3 min-w-48">
                    <Link to={`/interviews/${r._id}`} className="font-semibold text-slate-800 dark:text-slate-100 hover:text-brand-600">{r.candidateName || 'Unnamed'}</Link>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">{r.jobTitle}</p>
                  </td>
                  <td className="px-4 py-3">
                    <StatusPill status={r.status} />
                    {r.linkRequest === 'pending' && <p className="mt-1 text-[11px] font-semibold text-amber-700 dark:text-amber-300 whitespace-nowrap">New link requested</p>}
                  </td>
                  <td className="px-4 py-3"><Score value={r.score} /></td>
                  <td className="px-4 py-3"><Score value={r.resumeScore} /></td>
                  <td className="px-4 py-3"><IntegrityPill integrity={r.integrity} /></td>
                  <td className="px-4 py-3 whitespace-nowrap text-slate-500 dark:text-slate-400">{fmtWhen(r.invitedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {pages > 1 && (
        <div className="flex items-center justify-end gap-3 text-xs text-slate-500 dark:text-slate-400">
          <button aria-label="Previous page" disabled={filters.page <= 1} onClick={() => setFilter({ page: filters.page - 1 })} className="p-2 rounded-lg border border-slate-200 dark:border-darkBorder disabled:opacity-40"><ChevronLeft size={14} /></button>
          Page {filters.page} of {pages}
          <button aria-label="Next page" disabled={filters.page >= pages} onClick={() => setFilter({ page: filters.page + 1 })} className="p-2 rounded-lg border border-slate-200 dark:border-darkBorder disabled:opacity-40"><ChevronRight size={14} /></button>
        </div>
      )}
    </div>
  );
};

export default Interviews;
