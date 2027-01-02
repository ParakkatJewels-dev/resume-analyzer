import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Loader2, Plus } from 'lucide-react';
import api from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useLiveRefresh } from '../hooks/useLiveRefresh';
import StepStrip from '../components/StepStrip';
import { STEPS, TODOS, canSeeStep } from '../utils/workflow';

const card = 'bg-white dark:bg-darkCard border border-slate-200/70 dark:border-darkBorder rounded-2xl';
const people = (n) => `${n} ${n === 1 ? 'person' : 'people'}`;

// What needs doing now, then where everyone is, job by job.
const Home = () => {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { setData((await api.get('/workflow')).data.data); setError(''); } catch { setError('Could not load the latest numbers. Check your connection; this page tries again by itself.'); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useLiveRefresh(load, { pollMs: 30000 });

  if (!data) return error ? <p role="alert" className="p-6 text-sm text-rose-700 dark:text-rose-400">{error}</p> : <Loader2 size={24} aria-label="Loading" className="animate-spin text-brand-500 mx-auto mt-20" />;

  const canManage = ['Admin', 'Recruiter'].includes(user?.role);
  const steps = STEPS.filter((s) => canSeeStep(s.id, user?.role));
  const open = data.jobs.filter((j) => j.status === 'Active');
  const totals = Object.fromEntries(steps.map((s) => [s.id, open.reduce((sum, j) => sum + (j.steps[s.id] || 0), 0)]));
  const todos = Object.entries(TODOS).flatMap(([id, t]) => open.filter((j) => j.todos[id]).map((j) => ({
    key: id + j._id, count: j.todos[id], text: t.text, job: j.title, action: t.action, to: `/jobs/${j._id}?step=${t.step}`,
  })));
  if (data.chatFiles) todos.unshift({ key: 'files', label: `${data.chatFiles} ${data.chatFiles === 1 ? 'file' : 'files'} sent on WhatsApp`, text: 'waiting for you to say whose it is', action: 'Check the files', to: '/leads' });

  return (
    <div className="max-w-5xl mx-auto space-y-8 py-3 px-1 text-slate-700 dark:text-slate-300">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-slate-800 dark:text-slate-100">Hiring today</h1>
        {canManage && <Link to="/jobs/new" className="h-10 px-4 flex items-center gap-1.5 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-sm font-semibold"><Plus size={16} /> New job</Link>}
      </div>
      {error && <p role="status" className="text-sm text-amber-700 dark:text-amber-400">{error}</p>}

      <StepStrip steps={steps} counts={totals} linkFor={(s) => s.all || '/candidates?status=Hired'} />

      <section aria-labelledby="todo">
        <h2 id="todo" className="text-base font-semibold text-slate-800 dark:text-slate-100 mb-3">Needs you</h2>
        {todos.length ? (
          <ul className={`${card} divide-y divide-slate-100 dark:divide-darkBorder`}>
            {todos.map((t) => (
              <li key={t.key}>
                <Link to={t.to} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3.5 text-sm hover:bg-slate-50 dark:hover:bg-slate-800/40 rounded-2xl">
                  <span className="flex-1 min-w-60"><strong className="text-slate-800 dark:text-slate-100">{t.label || people(t.count)}</strong> {t.text}{t.job && <span className="block text-xs text-slate-500 dark:text-slate-400 mt-0.5">{t.job}</span>}</span>
                  <span className="flex items-center gap-1 font-semibold text-brand-600 dark:text-brand-400">{t.action} <ArrowRight size={15} /></span>
                </Link>
              </li>
            ))}
          </ul>
        ) : <p className={`${card} px-4 py-5 text-sm flex items-center gap-2`}><CheckCircle2 size={17} className="text-emerald-600" /> Nothing needs you right now.</p>}
      </section>

      <section aria-labelledby="jobs">
        <div className="flex items-center justify-between mb-3">
          <h2 id="jobs" className="text-base font-semibold text-slate-800 dark:text-slate-100">Open jobs</h2>
          <Link to="/jobs" className="text-sm font-semibold text-brand-600 dark:text-brand-400">All jobs</Link>
        </div>
        {open.length ? (
          <div className={`${card} overflow-x-auto`}>
            <table className="w-full text-sm">
              <thead><tr className="text-xs text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-darkBorder">
                <th className="text-left font-medium px-4 py-3">Job</th>
                {steps.map((s) => <th key={s.id} className="text-right font-medium px-4 py-3 whitespace-nowrap">{s.label}</th>)}
              </tr></thead>
              <tbody className="divide-y divide-slate-100 dark:divide-darkBorder">
                {open.map((j) => (
                  <tr key={j._id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3.5 min-w-48"><Link to={`/jobs/${j._id}`} className="font-semibold text-slate-800 dark:text-slate-100 hover:text-brand-600">{j.title}</Link><span className="block text-xs text-slate-500 dark:text-slate-400">{j.location}</span></td>
                    {steps.map((s) => <td key={s.id} className="text-right px-4 py-3.5 tabular-nums"><Link to={`/jobs/${j._id}?step=${s.id}`} aria-label={`${j.title}, ${s.label}: ${j.steps[s.id] || 0}`} className={j.steps[s.id] ? 'font-semibold text-slate-800 dark:text-slate-100 hover:text-brand-600' : 'text-slate-400'}>{j.steps[s.id] || 0}</Link></td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className={`${card} px-4 py-5 text-sm`}>No open jobs. Create one to start receiving applicants.</p>}
      </section>
    </div>
  );
};

export default Home;
