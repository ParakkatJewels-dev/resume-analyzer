import React, { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Loader2, Plus, Sparkles, Trash2, Volume2 } from 'lucide-react';
import api from '../services/api';
import { playVoice, stopVoice, unlockVoice } from '../utils/interviewerVoice';
import { SCORING_AREAS } from '../utils/interviewDisplay';

const fieldCls = 'w-full px-3 border border-slate-200 dark:border-darkBorder rounded-xl bg-white dark:bg-slate-900 text-sm text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500';
const inputCls = `${fieldCls} h-10`;
const areaCls = `${fieldCls} py-2.5 resize-y`;
const labelCls = 'text-sm font-semibold text-slate-800 dark:text-slate-100';
const hintCls = 'text-xs text-slate-600 dark:text-slate-400';
const smallBtn = 'flex items-center justify-center gap-1.5 h-9 px-3 text-xs font-semibold rounded-xl transition disabled:opacity-40 disabled:cursor-not-allowed';

// The limits match normalizeConfig() in backend/utils/interviewRules.js.
const MAX_QUESTIONS = 20;
const NUMBERS = [
  { key: 'minScore', label: 'Minimum résumé score', min: 0, max: 100 },
  { key: 'prepSeconds', label: 'Seconds to read', min: 0, max: 60 },
  { key: 'answerSeconds', label: 'Seconds to answer', min: 30, max: 180 },
  { key: 'expiryDays', label: 'Link valid for (days)', min: 1, max: 30 },
];

const SWITCHES = [
  { key: 'interviewer', label: 'AI interviewer on screen', hint: 'Reads each question aloud. Applicants see themselves in a small box.' },
  { key: 'followUp', label: 'One follow-up question', hint: 'AI asks about something they said. Hard to prepare for.' },
  { key: 'shuffle', label: 'Different question order', hint: 'Each applicant gets the shared questions in another order.' },
  { key: 'checkRecording', label: 'Check recordings for cheating signs', hint: 'Other voices, a phone or notes, and reading aloud. Hints for your team only.' },
];

export const defaultInterview = { enabled: false, minScore: 60, questions: [], aiQuestions: 3, prepSeconds: 15, answerSeconds: 90, expiryDays: 5, brief: '', mustHaves: [], language: 'choice', interviewer: true, shuffle: true, followUp: true, checkRecording: true, scoring: { relevance: 5, evidence: 5, knowledge: 5, clarity: 5, notes: '' } };

// `key` only keeps React's list stable while questions are moved around.
export const toRows = (questions) => questions.map((q) => ({ text: '', points: '', seconds: 0, ...q, key: crypto.randomUUID() }));

// How many questions an applicant gets, and how long that can take. With none
// chosen, the server asks 3.
export const interviewLength = (value) => {
  const room = MAX_QUESTIONS - value.questions.length;
  const perCv = Math.min(Number(value.aiQuestions) || 0, room);
  const prep = Number(value.prepSeconds) || 0;
  const answer = Number(value.answerSeconds) || 0;
  const own = value.questions.reduce((sum, q) => sum + prep + (Number(q.seconds) || answer), 0);
  return { room, perCv, minutes: Math.ceil((value.questions.length + perCv ? own + perCv * (prep + answer) : 3 * (prep + answer)) / 60) };
};

// AI video interview settings for a job. `job` is the form as it stands, so that
// the AI can write questions before the job is saved.
const InterviewSettingsFields = ({ value, onChange, job, writer }) => {
  const { writing, error, write } = writer;
  const [count, setCount] = useState(3);
  const set = (patch) => onChange((current) => ({ ...current, ...patch }));
  const setScoring = (patch) => set({ scoring: { ...value.scoring, ...patch } });
  const setQuestions = (change) => onChange((current) => ({ ...current, questions: change(current.questions) }));
  const edit = (key, patch) => setQuestions((list) => list.map((q) => (q.key === key ? { ...q, ...patch } : q)));
  const move = (i, by) => setQuestions((list) => {
    const next = [...list];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    return next;
  });
  const total = SCORING_AREAS.reduce((sum, { key }) => sum + (Number(value.scoring[key]) || 0), 0);

  const { questions } = value;
  const { room, perCv, minutes } = interviewLength(value);

  return (
    <div className="space-y-5">
      <fieldset className="space-y-2.5">
        <legend className={labelCls}>Questions everyone is asked</legend>
        <p className={hintCls}>Write your own, or let AI write them from your description and the job. You can change every one.</p>
        {questions.map((q, i) => (
          <div key={q.key} className="p-3 border border-slate-200 dark:border-darkBorder rounded-xl space-y-2">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-bold text-slate-500 dark:text-slate-400 w-5 shrink-0 tabular-nums">{i + 1}.</span>
              <input value={q.text} maxLength={500} onChange={(e) => edit(q.key, { text: e.target.value })} placeholder="How would you explain gold purity to a first-time buyer?" aria-label={`Question ${i + 1}`} className={inputCls} />
              <IconButton label={`Move question ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={15} /></IconButton>
              <IconButton label={`Move question ${i + 1} down`} disabled={i === questions.length - 1} onClick={() => move(i, 1)}><ArrowDown size={15} /></IconButton>
              <IconButton label={`Remove question ${i + 1}`} onClick={() => setQuestions((list) => list.filter((x) => x.key !== q.key))}><Trash2 size={15} /></IconButton>
            </div>
            <div className="grid sm:grid-cols-[1fr_9rem] gap-2 sm:pl-6">
              <label className="space-y-1">
                <span className={hintCls}>A good answer includes (used for scoring)</span>
                <input value={q.points} maxLength={600} onChange={(e) => edit(q.key, { points: e.target.value })} placeholder="Explains 22 and 24 carat; mentions hallmark" className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className={hintCls}>Seconds to answer</span>
                <input type="number" min="30" max="180" value={q.seconds || ''} onChange={(e) => edit(q.key, { seconds: e.target.value })} placeholder={String(value.answerSeconds)} className={inputCls} />
              </label>
            </div>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={room < 1} onClick={() => setQuestions((list) => [...list, ...toRows([{}])])} className={`${smallBtn} border border-slate-200 dark:border-darkBorder text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-900`}>
            <Plus size={14} /> Add my own
          </button>
          <button type="button" disabled={writing || room < 1 || !job.title} onClick={() => write(job, value, count)} className={`${smallBtn} bg-brand-600 hover:bg-brand-700 text-white`}>
            {writing ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />} {writing ? 'Writing…' : 'Write with AI'}
          </button>
          <label className={`${hintCls} flex items-center gap-2`}>
            <input type="number" min="1" max={Math.max(1, room)} value={count} onChange={(e) => setCount(e.target.value)} className={`${inputCls} !h-9 !w-16`} /> questions
          </label>
        </div>
        {error && <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}
      </fieldset>

      <label className="block space-y-1">
        <span className={labelCls}>Extra questions from each person’s CV</span>
        <input type="number" min="0" max={room} required value={value.aiQuestions} onChange={(e) => set({ aiQuestions: e.target.value })} className={`${inputCls} !w-24 block`} />
        <span className={`${hintCls} block`}>AI writes these for each applicant from their CV, this job and your description.</span>
      </label>
      <p role="status" className={`text-xs font-semibold ${minutes > 15 ? 'text-amber-700 dark:text-amber-400' : 'text-slate-700 dark:text-slate-300'}`}>
        {questions.length + perCv || 3} questions, up to {minutes} minutes.
        {minutes > 15 && ' Many applicants may stop before the end of a long interview.'}
      </p>

        <label className="block space-y-1 max-w-xs">
          <span className={hintCls}>Question language</span>
          <select value={value.language} onChange={(e) => set({ language: e.target.value })} className={inputCls}>
            <option value="choice">Applicant chooses English or Malayalam first</option>
            <option value="en">English only</option>
            <option value="ml">Malayalam only</option>
          </select>
        </label>
      <label className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
        <input type="checkbox" checked={value.enabled} onChange={(e) => set({ enabled: e.target.checked })} className="mt-0.5 h-4 w-4 accent-brand-600" />
        <span><span className="font-semibold">Invite people automatically</span><span className={`${hintCls} block`}>When someone’s CV scores {value.minScore || 0} or more, they get the interview link on WhatsApp and by email. For CVs analysed from now on.</span></span>
      </label>
      <Fold title="How answers are scored" hint="Choose what matters most for this job.">
      <fieldset className="space-y-2 pt-1">
        <p className={hintCls}>How important is each part, from 0 (ignore) to 10 (most important)?</p>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {SCORING_AREAS.map(({ key, label }) => (
            <label key={key} className="space-y-1 flex flex-col justify-end">
              <span className={labelCls}>{label}</span>
              <input type="number" min="0" max="10" required value={value.scoring[key]} onChange={(e) => setScoring({ [key]: e.target.value })} className={inputCls} />
              <span className={hintCls}>{total ? Math.round(((Number(value.scoring[key]) || 0) / total) * 100) : 25}% of the score</span>
            </label>
          ))}
        </div>
        <label className="block space-y-1">
          <span className={labelCls}>What should every good answer show? (optional)</span>
          <textarea
            rows="3" maxLength={1000} value={value.scoring.notes} onChange={(e) => setScoring({ notes: e.target.value })}
            placeholder="Stays polite with an angry customer. Explains the price before offering a discount."
            className={areaCls}
          />
        </label>
        <p className={hintCls}>Used for interviews scored from now on. To apply it to an older interview, open it and choose Score again.</p>
      </fieldset>
      </Fold>
      <Fold title="More options" hint="Time limits, minimum CV score, the interviewer and cheating checks.">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {NUMBERS.map(({ key, label, min, max }) => (
          <label key={key} className="space-y-1 flex flex-col justify-end">
            <span className={labelCls}>{label}</span>
            <input type="number" min={min} max={max} required value={value[key]} onChange={(e) => set({ [key]: e.target.value })} className={inputCls} />
          </label>
        ))}
      </div>

      <fieldset className="space-y-2.5">
        <legend className={labelCls}>Interview style</legend>
        <div className="grid sm:grid-cols-2 gap-3">
          {SWITCHES.map(({ key, label, hint }) => (
            <label key={key} className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
              <input type="checkbox" checked={value[key]} onChange={(e) => set({ [key]: e.target.checked })} className="mt-0.5 h-4 w-4 accent-brand-600" />
              <span><span className="font-semibold">{label}</span><span className={`${hintCls} block`}>{hint}</span></span>
            </label>
          ))}
        </div>
        {value.interviewer && <VoiceSample language={value.language} />}
      </fieldset>

      </Fold>
    </div>
  );
};

const Fold = ({ title, hint, children }) => (
  <details className="border-t border-slate-200 dark:border-darkBorder pt-1">
    <summary className="min-h-11 py-2.5 cursor-pointer text-sm"><span className="font-semibold text-slate-800 dark:text-slate-100">{title}</span> <span className={hintCls}>{hint}</span></summary>
    <div className="space-y-4 pt-2">{children}</div>
  </details>
);

// Asked together with the CV, before any interview.
export const MustHaveFields = ({ value, onChange }) => {
  const set = (patch) => onChange((current) => ({ ...current, ...patch }));
  return (
      <fieldset className="space-y-2.5">
        <legend className={labelCls}>Must-have checks</legend>
        <p className={hintCls}>Every applicant answers these with their CV. Someone who does not match is not invited automatically. They are never rejected; you decide.</p>
        {value.mustHaves.map((m, i) => {
          const change = (patch) => set({ mustHaves: value.mustHaves.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
          return (
            <div key={i} className="grid grid-cols-[1fr_auto] sm:grid-cols-[1fr_10rem_7rem_auto] gap-2 items-center">
              <input required maxLength={300} value={m.question} onChange={(e) => change({ question: e.target.value })} aria-label={`Check ${i + 1}`} placeholder="Can you work in our Kochi showroom?" className={`${inputCls} col-span-2 sm:col-span-1`} />
              <select value={m.type} onChange={(e) => change({ type: e.target.value })} aria-label={`Needed answer ${i + 1}`} className={inputCls}>
                <option value="yes">Must say yes</option><option value="max">Number, at most</option><option value="min">Number, at least</option>
              </select>
              {m.type === 'yes' ? <span className="hidden sm:block" /> : <input type="number" min="0" required value={m.value} onChange={(e) => change({ value: e.target.value })} aria-label={`Number ${i + 1}`} className={inputCls} />}
              <IconButton label={`Remove check ${i + 1}`} onClick={() => set({ mustHaves: value.mustHaves.filter((_, j) => j !== i) })}><Trash2 size={15} /></IconButton>
            </div>
          );
        })}
        {value.mustHaves.length < 8 && (
          <button type="button" onClick={() => set({ mustHaves: [...value.mustHaves, { question: '', type: 'yes', value: 0 }] })} className={`${smallBtn} border border-slate-200 dark:border-darkBorder text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-900`}><Plus size={14} /> Add a check</button>
        )}
      </fieldset>
  );
};

// Hear the interviewer without doing an interview.
const VoiceSample = ({ language }) => {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  useEffect(() => stopVoice, []);
  const hear = async (lang) => {
    unlockVoice();
    setBusy(lang);
    setError('');
    try {
      const { data } = await api.post('/interviews/voice-sample', { language: lang });
      playVoice(data.data, () => {});
    } catch (err) { setError(err.response?.data?.message || 'Could not get the voice. Please try again.'); } finally { setBusy(''); }
  };
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <span className={hintCls}>Hear the voice:</span>
        {[['en', 'English'], ['ml', 'മലയാളം']].filter(([lang]) => language === 'choice' || lang === 'en' || lang === language).map(([lang, label]) => (
          <button key={lang} type="button" disabled={!!busy} onClick={() => hear(lang)} className={`${smallBtn} border border-slate-200 dark:border-darkBorder text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-900`}>
            {busy === lang ? <Loader2 size={14} className="animate-spin" /> : <Volume2 size={14} />} {label}
          </button>
        ))}
      </div>
      {error && <p role="alert" className="text-xs text-rose-600 dark:text-rose-400 mt-1">{error}</p>}
    </div>
  );
};

const IconButton = ({ label, children, ...props }) => (
  <button type="button" aria-label={label} title={label} {...props} className="h-9 w-9 shrink-0 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 disabled:cursor-not-allowed transition">{children}</button>
);

export default InterviewSettingsFields;
