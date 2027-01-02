import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeftRight, ChevronLeft, ChevronRight, Edit2, Image as ImageIcon, Loader2 } from 'lucide-react';
import api from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useLiveRefresh } from '../hooks/useLiveRefresh';
import StepCards from '../components/StepCards';
import { STEPS, TODOS, canSeeStep } from '../utils/workflow';
import { IntegrityPill, StatusPill, scoreColor, fmtWhen } from '../utils/interviewDisplay';

const btn = 'h-9 px-3 flex items-center gap-1.5 border border-slate-200 dark:border-darkBorder rounded-xl text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800/50 disabled:opacity-40';
const bannerBtn = 'h-10 px-3.5 flex items-center gap-1.5 bg-white/10 hover:bg-white/20 border border-white/25 rounded-xl text-sm font-semibold transition';
const Score = ({ value }) => (value === null ? '—' : <span className={`font-bold ${scoreColor(value)}`}>{value}</span>);
const ANALYSIS = { pending: 'Reading the CV', processing: 'Reading the CV', failed: 'Could not be read', rejected: 'May not be a CV' };

const COLUMNS = {
  waiting: [['Added', (p) => fmtWhen(p.addedAt)], ['Asked for CV', (p) => (p.askedAt ? fmtWhen(p.askedAt) : 'Not yet')]],
  cv: [['CV score', (p) => ANALYSIS[p.analysisStatus] || <Score value={p.resumeScore} />], ['Added', (p) => fmtWhen(p.addedAt)]],
  interview: [['Interview score', (p) => <Score value={p.interviewScore} />], ['CV score', (p) => <Score value={p.resumeScore} />], ['Interview', (p) => <StatusPill status={p.interviewStatus} />], ['Trust', (p) => <IntegrityPill integrity={{ level: p.integrityLevel }} />]],
  final: [['Interview score', (p) => <Score value={p.interviewScore} />], ['CV score', (p) => <Score value={p.resumeScore} />], ['Round', (p) => p.status]],
  hired: [['Interview score', (p) => <Score value={p.interviewScore} />], ['CV score', (p) => <Score value={p.resumeScore} />]],
};

// One job from first contact to hired: a list for each step, best score first.
const JobFlow = () => {
  const { id } = useParams();
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const canManage = ['Admin', 'Recruiter'].includes(user?.role);
  const steps = STEPS.filter((s) => canSeeStep(s.id, user?.role));
  const step = steps.some((s) => s.id === params.get('step')) ? params.get('step') : 'cv';
  const page = Math.max(1, Number(params.get('page')) || 1);

  const load = useCallback(async () => {
    try { setData((await api.get(`/workflow/${id}`, { params: { step, page } })).data.data); setError(''); } catch (err) { setError(err.response?.data?.message || 'Could not load this job. Check your connection and refresh.'); }
  }, [id, step, page]);
  useEffect(() => { setPicked([]); load(); }, [load]);
  useLiveRefresh(load, { pollMs: 20000 });

  const move = async (person, status, question) => {
    if (!window.confirm(question)) return;
    setBusy(person._id);
    try { await api.put(`/candidates/${person._id}/status`, { status }); await load(); } catch (err) { setError(err.response?.data?.message || 'That did not work. Please try again.'); } finally { setBusy(''); }
  };

  if (!data) return error ? <p role="alert" className="p-6 text-sm text-rose-700 dark:text-rose-400">{error}</p> : <Loader2 size={24} aria-label="Loading" className="animate-spin text-brand-500 mx-auto mt-20" />;
  const shown = data.step === step ? data.people : null; // null while the next step loads
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const profile = (p) => (p.interviewId && step === 'interview' ? `/interviews/${p.interviewId}` : `/candidates/${p._id}`);
  const next = (p) => {
    if (canManage && p.todo === 'review') return <><Link to={profile(p)} className={btn}>Watch</Link><button type="button" disabled={busy === p._id} onClick={() => move(p, 'HR Round', `Choose ${p.name || 'this person'} for the final round? Nobody is messaged.`)} className={btn}>Choose for final</button></>;
    if (canManage && p.todo === 'mark_hired') return <button type="button" disabled={busy === p._id} onClick={() => move(p, 'Hired', `Mark ${p.name || 'this person'} as hired?`)} className={btn}>Mark as hired</button>;
    const label = TODOS[p.todo]?.action || (step === 'final' ? 'Meeting and offer' : 'Open');
    return <Link to={profile(p)} className={btn}>{label}</Link>;
  };

  return (
    <div className="space-y-3 text-slate-700 dark:text-slate-300">
      <div className="p-5 bg-gradient-to-r from-brand-600 to-indigo-700 text-white rounded-2xl shadow-md flex flex-wrap items-center gap-3">
        <Link to="/jobs" aria-label="All jobs" className="h-10 w-10 flex items-center justify-center bg-white/10 hover:bg-white/20 border border-white/25 rounded-xl"><ChevronLeft size={17} /></Link>
        <div className="flex-1 min-w-48">
          <h1 className="text-2xl font-bold tracking-tight">{data.job.title}</h1>
          <p className="text-sm text-white/90">{[data.job.location, data.job.status === 'Active' ? 'Open' : data.job.status, data.job.autoInvite ? 'Good CVs are invited automatically' : 'You choose who is invited'].filter(Boolean).join(' · ')}</p>
        </div>
        {canManage && <><Link to={`/jobs/${id}/poster`} className={bannerBtn}><ImageIcon size={15} /> Make a poster</Link><Link to={`/jobs/${id}/edit`} className={bannerBtn}><Edit2 size={15} /> Edit job</Link></>}
      </div>
      {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-400">{error}</p>}

      <StepCards steps={steps} counts={data.steps} current={step} linkFor={(s) => `/jobs/${id}?step=${s.id}`} />

      <section aria-label={STEPS.find((s) => s.id === step).label}>
        {step !== 'waiting' && shown?.length > 1 && (
          <div className="flex items-center justify-between gap-3 mb-2 text-xs">
            <span>Best score first</span>
            <Link to={`/compare?ids=${picked.join(',')}`} aria-disabled={picked.length < 2} className={`${btn} ${picked.length < 2 ? 'pointer-events-none opacity-40' : ''}`} tabIndex={picked.length < 2 ? -1 : undefined}><ArrowLeftRight size={14} /> {picked.length < 2 ? 'Tick 2 or more to compare' : `Compare ${picked.length}`}</Link>
          </div>
        )}
        {!shown ? <Loader2 size={22} aria-label="Loading" className="animate-spin text-brand-500 mx-auto my-12" /> : !shown.length ? (
          <p className="bg-white dark:bg-darkCard border border-slate-200/70 dark:border-darkBorder rounded-2xl px-4 py-8 text-sm text-center">{STEPS.find((s) => s.id === step).empty}</p>
        ) : (
          <div className="bg-white dark:bg-darkCard border border-slate-200/70 dark:border-darkBorder rounded-2xl shadow-premium dark:shadow-premium-dark overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-xs text-left text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-darkBorder">
                <th className="font-medium px-4 py-3">Person</th>
                {COLUMNS[step].map(([label]) => <th key={label} className="font-medium px-4 py-3 whitespace-nowrap">{label}</th>)}
                <th className="hidden sm:table-cell font-medium px-4 py-3">Next</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-100 dark:divide-darkBorder">
                {shown.map((p) => (
                  <tr key={p._id}>
                    <td className="px-4 py-3 min-w-52"><span className="flex items-center gap-3">
                      {step !== 'waiting' && shown.length > 1 && <input type="checkbox" aria-label={`Compare ${p.name}`} checked={picked.includes(p._id)} disabled={!picked.includes(p._id) && picked.length >= 4} onChange={() => setPicked((list) => (list.includes(p._id) ? list.filter((x) => x !== p._id) : [...list, p._id]))} className="w-4 h-4 accent-brand-600" />}
                      <Link to={profile(p)} className="font-semibold text-slate-800 dark:text-slate-100 hover:text-brand-600">{p.name || 'No name'}</Link>
                    </span><span className="sm:hidden flex flex-wrap gap-2 mt-2.5">{next(p)}</span></td>
                    {COLUMNS[step].map(([label, show]) => <td key={label} className="px-4 py-3 whitespace-nowrap tabular-nums">{show(p)}</td>)}
                    <td className="hidden sm:table-cell px-4 py-3 whitespace-nowrap"><span className="inline-flex gap-2">{next(p)}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pages > 1 && (
          <div className="flex items-center justify-end gap-3 mt-3 text-xs">
            <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => setParams({ step, page: page - 1 })} className={btn}><ChevronLeft size={14} /></button>
            Page {page} of {pages}
            <button type="button" aria-label="Next page" disabled={page >= pages} onClick={() => setParams({ step, page: page + 1 })} className={btn}><ChevronRight size={14} /></button>
          </div>
        )}
      </section>
      {data.steps.closed > 0 && <p className="text-xs text-slate-500 dark:text-slate-400">{data.steps.closed} not selected or withdrawn. Find them in <Link to="/candidates" className="font-semibold underline">CV results</Link>.</p>}
    </div>
  );
};

export default JobFlow;
