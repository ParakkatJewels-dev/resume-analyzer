import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Briefcase, CheckCircle2, Loader2, Plus } from 'lucide-react';
import api from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useLiveRefresh } from '../hooks/useLiveRefresh';
import StepCards, { StatCard } from '../components/StepCards';
import { Panel, SkillsChart, StepsDonut, TrendChart } from '../components/HomeCharts';
import { STEPS, TODOS, canSeeStep } from '../utils/workflow';

const DONUT = { waiting: '#f59e0b', cv: '#8b5cf6', interview: '#0ea5e9', final: '#f43f5e', hired: '#10b981' };
const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const people = (n) => `${n} ${n === 1 ? 'person' : 'people'}`;

// What needs doing now, then where everyone is, job by job.
const Home = () => {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [stats, setStats] = useState(null); // the charts; the page works without them
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    api.get('/candidates/dashboard/stats').then((res) => setStats(res.data.data)).catch(() => {});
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

  const waitingForYou = todos.reduce((sum, t) => sum + (t.count || data.chatFiles), 0);

  return (
    <div className="space-y-3 text-slate-700 dark:text-slate-300">
      <div className="p-5 lg:p-6 bg-gradient-to-r from-brand-600 to-indigo-700 text-white rounded-2xl shadow-md flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight">{greeting()}{user?.name ? `, ${user.name.split(' ')[0]}` : ''}</h1>
          <p className="text-sm text-white/90">{waitingForYou ? `${waitingForYou} ${waitingForYou === 1 ? 'thing needs' : 'things need'} you today.` : 'Nothing needs you right now.'} {open.length} open {open.length === 1 ? 'job' : 'jobs'}.</p>
        </div>
        <div className="flex gap-2">
          <Link to="/candidates" className="h-11 px-4 flex items-center bg-white/10 hover:bg-white/20 border border-white/25 rounded-xl text-sm font-semibold transition">See applicants</Link>
          {canManage && <Link to="/jobs/new" className="h-11 px-4 flex items-center gap-1.5 bg-white text-brand-700 hover:bg-slate-100 rounded-xl text-sm font-semibold transition"><Plus size={16} /> New job</Link>}
        </div>
      </div>
      {error && <p role="status" className="text-sm text-amber-700 dark:text-amber-400">{error}</p>}

      <StepCards steps={steps} counts={totals} notes={{ waiting: 'Asked to send a CV', cv: 'Scored by AI', interview: 'Invited or finished', final: 'Meeting and offer', hired: 'For open jobs' }} linkFor={(s) => s.all || '/candidates?status=Hired'}>
        <StatCard title="Open jobs" value={open.length} note={`${data.jobs.length} in total`} icon={Briefcase} color="from-blue-500/15 to-indigo-500/5 text-blue-600 dark:text-blue-400" to="/jobs" />
      </StepCards>

      <div className="grid lg:grid-cols-3 gap-3">
        <Panel title="Needs you" note="The next things to do." className="lg:col-span-2">
          {todos.length ? (
            <ul className="divide-y divide-slate-100 dark:divide-darkBorder -mx-2 lg:max-h-80 overflow-y-auto">
              {todos.map((t) => (
                <li key={t.key}>
                  <Link to={t.to} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-2 py-3 text-sm hover:bg-slate-50 dark:hover:bg-slate-800/40 rounded-xl">
                    <span className="flex-1 min-w-52"><strong className="text-slate-800 dark:text-slate-100">{t.label || people(t.count)}</strong> {t.text}{t.job && <span className="block text-xs text-slate-600 dark:text-slate-400 mt-0.5">{t.job}</span>}</span>
                    <span className="flex items-center gap-1 font-semibold text-brand-600 dark:text-brand-300">{t.action} <ArrowRight size={15} /></span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : <p className="py-8 text-sm flex items-center justify-center gap-2"><CheckCircle2 size={17} className="text-emerald-600" /> You are all caught up.</p>}
        </Panel>
        <Panel title="Where people are" note="Everyone in your open jobs."><StepsDonut data={steps.map((s) => ({ name: s.label, value: totals[s.id], color: DONUT[s.id] }))} /></Panel>
      </div>

      <Panel title="Open jobs" note="Click a number to see those people." action={<Link to="/jobs" className="text-sm font-semibold text-brand-600 dark:text-brand-300">All jobs</Link>}>
        {open.length ? (
          <div className="overflow-x-auto -mx-4">
            <table className="w-full text-sm">
              <thead><tr className="text-xs text-slate-600 dark:text-slate-400 border-b border-slate-100 dark:border-darkBorder">
                <th className="text-left font-medium px-4 py-2.5">Job</th>
                {steps.map((s) => <th key={s.id} className="text-right font-medium px-4 py-2.5 whitespace-nowrap">{s.label}</th>)}
              </tr></thead>
              <tbody className="divide-y divide-slate-100 dark:divide-darkBorder">
                {open.map((j) => (
                  <tr key={j._id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3 min-w-48"><Link to={`/jobs/${j._id}`} className="font-semibold text-slate-800 dark:text-slate-100 hover:text-brand-600">{j.title}</Link><span className="block text-xs text-slate-600 dark:text-slate-400">{j.location}</span></td>
                    {steps.map((s) => <td key={s.id} className="text-right px-4 py-3 tabular-nums"><Link to={`/jobs/${j._id}?step=${s.id}`} aria-label={`${j.title}, ${s.label}: ${j.steps[s.id] || 0}`} className={j.steps[s.id] ? 'inline-block min-w-8 px-2 py-1 text-center rounded-lg bg-brand-500/10 font-semibold text-brand-700 dark:text-brand-300 hover:bg-brand-500/20' : 'inline-block min-w-8 px-2 py-1 text-center text-slate-500'}>{j.steps[s.id] || 0}</Link></td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="py-5 text-sm">No open jobs. Create one to start receiving applicants.</p>}
      </Panel>

      {stats && (
        <div className="grid lg:grid-cols-3 gap-3">
          <Panel title="Applications by month" note="People who applied, and people you hired." className="lg:col-span-2"><TrendChart data={stats.monthlyActivity || []} /></Panel>
          <Panel title="Top skills in the CVs" note="How many people have each skill."><SkillsChart data={(stats.skillDistribution || []).slice(0, 8)} /></Panel>
        </div>
      )}
    </div>
  );
};

export default Home;
