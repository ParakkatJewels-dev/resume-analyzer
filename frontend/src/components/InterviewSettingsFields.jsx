import React from 'react';
import { Video } from 'lucide-react';
import { SCORING_AREAS } from '../utils/interviewDisplay';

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

export const defaultInterview = { enabled: false, minScore: 60, questions: '', aiQuestions: 3, prepSeconds: 15, answerSeconds: 90, expiryDays: 5, scoring: { relevance: 5, evidence: 5, knowledge: 5, clarity: 5, notes: '' } };

// AI video interview settings for a job. `questions` is edited as text, one per line.
const InterviewSettingsFields = ({ value, onChange }) => {
  const set = (patch) => onChange({ ...value, ...patch });
  const setScoring = (patch) => set({ scoring: { ...value.scoring, ...patch } });
  const total = SCORING_AREAS.reduce((sum, { key }) => sum + (Number(value.scoring[key]) || 0), 0);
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
      <fieldset className="space-y-2 pt-2">
        <legend className={labelCls}>How answers are scored</legend>
        <p className="text-[11px] text-slate-500 dark:text-slate-400">How important is each part, from 0 (ignore) to 10 (most important)?</p>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {SCORING_AREAS.map(({ key, label }) => (
            <label key={key} className="space-y-1 flex flex-col justify-end">
              <span className={labelCls}>{label}</span>
              <input type="number" min="0" max="10" required value={value.scoring[key]} onChange={(e) => setScoring({ [key]: e.target.value })} className={inputCls} />
              <span className="text-[11px] text-slate-500 dark:text-slate-400">{total ? Math.round(((Number(value.scoring[key]) || 0) / total) * 100) : 25}% of the score</span>
            </label>
          ))}
        </div>
        <label className="block space-y-1">
          <span className={labelCls}>What does a good answer include? (optional)</span>
          <textarea
            rows="3" maxLength={1000} value={value.scoring.notes} onChange={(e) => setScoring({ notes: e.target.value })}
            placeholder="Stays polite with an angry customer. Explains the price before offering a discount."
            className={`${inputCls} h-auto py-2.5 resize-y`}
          />
        </label>
        <p className="text-[11px] text-slate-500 dark:text-slate-400">Used for interviews scored from now on. To apply it to an older interview, open it and choose Score again.</p>
      </fieldset>
    </div>
  );
};

export default InterviewSettingsFields;
