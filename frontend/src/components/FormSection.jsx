import React from 'react';
import { AlertCircle, CheckCircle2, ChevronDown } from 'lucide-react';

// One part of a long form, closed until it is needed. Closed, it still says what it
// is for and what is in it. `need`: what is missing, '' when it is ready, or
// undefined when there is nothing to say.
const FormSection = ({ id, icon: Icon, color, title, purpose, summary, need, busy, open, onToggle, children }) => (
  <details id={id} open={open} onToggle={(e) => { if (e.target === e.currentTarget) onToggle(e.currentTarget.open); }} className="group bg-white dark:bg-darkCard border border-slate-200/60 dark:border-darkBorder rounded-2xl shadow-premium dark:shadow-premium-dark">
    <summary className="flex items-center gap-3.5 p-4 cursor-pointer list-none [&::-webkit-details-marker]:hidden rounded-2xl hover:bg-slate-50 dark:hover:bg-slate-800/40 focus-visible:outline-2 focus-visible:outline-brand-500">
      <span className={`h-11 w-11 shrink-0 flex items-center justify-center rounded-xl bg-gradient-to-br ${color}`}><Icon size={20} aria-hidden="true" /></span>
      <span className="flex-1 min-w-0">
        <span className="block text-base font-bold text-slate-800 dark:text-slate-100">{title}</span>
        <span className="block text-sm text-slate-600 dark:text-slate-400">{purpose}</span>
        {summary && <span className="block text-sm font-medium text-slate-800 dark:text-slate-200 mt-0.5 line-clamp-2 group-open:hidden">{summary}</span>}
      </span>
      {busy ? <span role="status" className="text-sm text-slate-600 dark:text-slate-400">{busy}</span>
        : need ? <span className="flex items-center gap-1.5 text-sm font-semibold text-amber-800 dark:text-amber-300"><AlertCircle size={16} aria-hidden="true" /> {need}</span>
          : need === '' && <CheckCircle2 size={20} className="shrink-0 text-emerald-600 dark:text-emerald-400" role="img" aria-label="Ready" />}
      <ChevronDown size={18} aria-hidden="true" className="shrink-0 text-slate-500 transition-transform group-open:rotate-180" />
    </summary>
    <div className="px-4 pb-5 pt-1">{children}</div>
  </details>
);

export default FormSection;
