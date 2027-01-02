import { Columns, FileText, Megaphone, UserCheck, Video } from 'lucide-react';

// The hiring steps, in order. Used by the menu, the home page and each job's page.
export const STEPS = [
  { id: 'waiting', label: 'Waiting for CV', all: '/leads', empty: 'Nobody is waiting to send a CV.' },
  { id: 'cv', label: 'CV results', all: '/candidates', empty: 'No CVs to look at.' },
  { id: 'interview', label: 'Video interviews', all: '/interviews', empty: 'Nobody has been invited to a video interview yet.' },
  { id: 'final', label: 'Final choice', all: '/pipeline', empty: 'Nobody has been chosen for the final round yet.' },
  { id: 'hired', label: 'Hired', empty: 'Nobody has been hired for this job yet.' },
];

// The same icon and colour for a step everywhere.
export const STEP_LOOK = {
  waiting: { icon: Megaphone, color: 'from-amber-500/15 to-orange-500/5 text-amber-700 dark:text-amber-400' },
  cv: { icon: FileText, color: 'from-purple-500/15 to-indigo-500/5 text-purple-600 dark:text-purple-400' },
  interview: { icon: Video, color: 'from-sky-500/15 to-blue-500/5 text-sky-700 dark:text-sky-400' },
  final: { icon: Columns, color: 'from-rose-500/15 to-orange-500/5 text-rose-600 dark:text-rose-400' },
  hired: { icon: UserCheck, color: 'from-emerald-500/15 to-teal-500/5 text-emerald-700 dark:text-emerald-400' },
};

// What staff need to do next. `text` completes "3 people…".
export const TODOS = {
  review: { step: 'interview', action: 'Watch the interview', text: 'finished the video interview' },
  approve_link: { step: 'interview', action: 'Answer the request', text: 'asked for a new interview link' },
  score_failed: { step: 'interview', action: 'Score again', text: 'could not be scored' },
  mark_hired: { step: 'final', action: 'Mark as hired', text: 'accepted the job offer' },
  check_file: { step: 'cv', action: 'Check the file', text: 'sent a file that may not be a CV' },
  cv_failed: { step: 'cv', action: 'Analyse again', text: 'have a CV that could not be read' },
  check_answers: { step: 'cv', action: 'Check the answers', text: 'did not match a must-have check' },
  invite: { step: 'cv', action: 'Invite to interview', text: 'have a CV score and no interview yet' },
  check_contact: { step: 'waiting', action: 'Check whose number it is', text: 'have shared or unclear contact details' },
  ask_cv: { step: 'waiting', action: 'Ask for the CV', text: 'have not been asked for a CV' },
  link_expired: { step: 'interview', action: 'Send a new link', text: 'did not do the interview in time' },
};
export const canSeeStep = (step, role) => step !== 'waiting' || ['Admin', 'Recruiter'].includes(role);
