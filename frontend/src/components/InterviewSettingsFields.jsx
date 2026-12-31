import React from 'react';
import { Video } from 'lucide-react';

const inputCls = 'w-full h-10 px-3 border border-slate-200 dark:border-darkBorder rounded-xl bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500';
const labelCls = 'text-[10.5px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider';

// The limits match normalizeConfig() in backend/utils/interviewRules.js.
const NUMBERS = [
  { key: 'minScore', label: 'Minimum résumé score', min: 0, max: 100 },
  { key: 'aiQuestions', label: 'Extra AI questions', min: 0, max: 5 },
  { key: 'prepSeconds', label: 'Seconds to prepare', min: 0, max: 60 },
  { key: 'answerSeconds', label: 'Seconds to answer', min: 30, max: 180 },
  { key: 'expiryDays', label: 'Link valid for (days)', min: 1, max: 30 },
];

export const defaultInterview = { enabled: false, minScore: 60, questions: '', aiQuestions: 3, prepSeconds: 15, answerSeconds: 90, expiryDays: 5 };

// AI video interview settings for a job. `questions` is edited as text, one per line.
const InterviewSettingsFields = ({ value, onChange }) => {
  const set = (patch) => onChange({ ...value, ...patch });
  return (
    <div className="space-y-3 pt-3 border-t border-slate-100 dark:border-darkBorder">
      <p className={`${labelCls} flex items-center`}><Video size={13} className="mr-1.5 text-brand-500" /> AI video interview</p>
      <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
        <input type="checkbox" checked={value.enabled} onChange={(e) => set({ enabled: e.target.checked })} className="mt-0.5 h-4 w-4 accent-brand-600" />
        <span>Invite candidates automatically when their résumé reaches the minimum score. The link goes out on WhatsApp and by email. Applies to résumés analysed from now on.</span>
      </label>
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {NUMBERS.map(({ key, label, min, max }) => (
          <label key={key} className="space-y-1 flex flex-col justify-end">
            <span className={labelCls}>{label}</span>
            <input type="number" min={min} max={max} required value={value[key]} onChange={(e) => set({ [key]: e.target.value })} className={inputCls} />
          </label>
        ))}
      </div>
      <label className="block space-y-1">
        <span className={labelCls}>Interview questions (optional, one per line, up to 10)</span>
        <textarea
          rows="3" value={value.questions} onChange={(e) => set({ questions: e.target.value })}
          placeholder={'Tell us about a difficult customer you helped.\nHow would you explain gold purity to a first-time buyer?'}
          className={`${inputCls} h-auto py-2.5 resize-y`}
        />
      </label>
      <p className="text-[11px] text-slate-500 dark:text-slate-400">AI adds its own questions from the job description and each candidate’s résumé.</p>
    </div>
  );
};

export default InterviewSettingsFields;
