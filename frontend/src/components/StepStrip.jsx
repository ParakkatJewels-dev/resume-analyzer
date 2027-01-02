import React from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';

// The hiring steps side by side, with how many people are at each one now.
const StepStrip = ({ steps, counts, current, linkFor }) => (
  <nav aria-label="Hiring steps" className="overflow-x-auto bg-white dark:bg-darkCard border border-slate-200/70 dark:border-darkBorder rounded-2xl">
    <ol className="flex min-w-max sm:min-w-0">
      {steps.map((s, i) => (
        <li key={s.id} className="flex-1 flex items-stretch">
          <Link to={linkFor(s)} aria-current={current === s.id ? 'step' : undefined}
            className={`flex-1 min-w-32 px-4 py-3.5 border-b-2 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 ${current === s.id ? 'border-brand-600 bg-brand-500/5' : 'border-transparent hover:bg-slate-50 dark:hover:bg-slate-800/40'}`}>
            <span className="block text-2xl font-bold tabular-nums text-slate-800 dark:text-slate-100">{counts[s.id] || 0}</span>
            <span className="block text-xs font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap">{s.label}</span>
          </Link>
          {i < steps.length - 1 && <ChevronRight size={16} aria-hidden="true" className="self-center shrink-0 text-slate-300 dark:text-slate-600" />}
        </li>
      ))}
    </ol>
  </nav>
);

export default StepStrip;
