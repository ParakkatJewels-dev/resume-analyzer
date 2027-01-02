import React from 'react';
import { Link } from 'react-router-dom';
import { STEP_LOOK } from '../utils/workflow';

// The hiring steps as cards, with how many people are at each one now.
const StepCards = ({ steps, counts, notes = {}, current, linkFor, children }) => (
  <nav aria-label="Hiring steps" className="grid grid-cols-2 md:grid-cols-3 xl:flex gap-3">
    {children}
    {steps.map((s) => <StatCard key={s.id} {...STEP_LOOK[s.id]} title={s.label} value={counts[s.id] || 0} note={notes[s.id]} to={linkFor(s)} active={current === s.id} />)}
  </nav>
);

export const StatCard = ({ title, value, note, icon: Icon, color, to, active }) => (
  <Link
    to={to} aria-current={active ? 'step' : undefined}
    className={`flex-1 p-4 bg-white dark:bg-darkCard border rounded-2xl shadow-premium dark:shadow-premium-dark flex flex-col justify-between transition focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${active ? 'border-brand-500 ring-1 ring-brand-500' : 'border-slate-200/60 dark:border-darkBorder hover:border-brand-300 dark:hover:border-brand-700'}`}
  >
    <span className="flex items-start justify-between gap-2">
      <span className="text-sm font-semibold text-slate-600 dark:text-slate-300">{title}</span>
      <span className={`p-2 rounded-xl bg-gradient-to-br ${color}`}><Icon size={17} aria-hidden="true" /></span>
    </span>
    <span className="mt-3">
      <span className="block text-3xl font-bold text-slate-800 dark:text-slate-100 tracking-tight tabular-nums">{value}</span>
      {note && <span className="block text-xs text-slate-600 dark:text-slate-400 mt-1">{note}</span>}
    </span>
  </Link>
);

export default StepCards;
