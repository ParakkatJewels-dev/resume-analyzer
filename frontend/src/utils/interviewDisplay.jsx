import React from 'react';

// Shared wording and colours for AI video interviews.
export const STATUS = {
  queued: { label: 'Sending invite', cls: 'bg-brand-500/10 text-brand-700 dark:text-brand-300 border-brand-500/20' },
  invited: { label: 'Invited', cls: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20' },
  in_progress: { label: 'In progress', cls: 'bg-brand-500/10 text-brand-700 dark:text-brand-300 border-brand-500/20' },
  submitted: { label: 'Scoring', cls: 'bg-brand-500/10 text-brand-700 dark:text-brand-300 border-brand-500/20' },
  completed: { label: 'Completed', cls: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20' },
  failed: { label: 'Needs attention', cls: 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20' },
  expired: { label: 'Expired', cls: 'bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-500/20' },
};
const INTEGRITY = {
  clear: { label: 'No flags', cls: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20' },
  review: { label: 'Review', cls: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20' },
  high: { label: 'Check closely', cls: 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20' },
};
export const EVENT_LABEL = {
  tab_hidden: 'Left the page', window_blur: 'Switched window',
  looking_away: 'Looked away', no_face: 'Face not visible', multiple_faces: 'Another face in view',
  camera_lost: 'Camera interrupted', mic_lost: 'Microphone interrupted', tracking_unavailable: 'Eye tracking unavailable', new_link: 'Continued with a new link', left_fullscreen: 'Left full screen', other_voice: 'Another voice?', device_seen: 'Phone or notes?', reading: 'Reading aloud?',
  replaced: 'New question given after an interruption',
};

const Pill = ({ meta, title }) => (
  <span title={title} className={`inline-block whitespace-nowrap text-[11px] font-semibold px-2 py-0.5 rounded-full border ${meta.cls}`}>{meta.label}</span>
);
export const StatusPill = ({ status }) => <Pill meta={STATUS[status] || STATUS.expired} />;
export const IntegrityPill = ({ integrity }) => (integrity?.level
  ? <Pill meta={INTEGRITY[integrity.level]} title={integrity.reasons?.map((r) => r.text).join('\n')} />
  : <span className="text-slate-400">—</span>);

export const scoreColor = (score) => (score >= 80 ? 'text-emerald-700 dark:text-emerald-400' : score >= 60 ? 'text-amber-700 dark:text-amber-400' : 'text-rose-700 dark:text-rose-400');
export const fmtWhen = (d) => (d ? new Date(d).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—');

// Same areas as SCORING_AREAS in backend/utils/interviewRules.js.
export const SCORING_AREAS = [
  { key: 'relevance', label: 'Answers the question' },
  { key: 'evidence', label: 'Real examples' },
  { key: 'knowledge', label: 'Job knowledge' },
  { key: 'clarity', label: 'Clear thinking' },
];
