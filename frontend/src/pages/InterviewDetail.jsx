import React, { useState, useEffect, useCallback } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ChevronLeft, Loader2, Send, Copy, RefreshCw, Trash2, AlertTriangle, CheckCircle2, AlertCircle } from 'lucide-react';
import api from '../services/api';
import AnswerVideo from '../components/AnswerVideo';
import { useAuth } from '../context/AuthContext';
import { SCORING_AREAS, StatusPill, IntegrityPill, EVENT_LABEL, scoreColor, fmtWhen } from '../utils/interviewDisplay';

const cardCls = 'p-4 bg-white dark:bg-darkCard border border-slate-200/60 dark:border-darkBorder rounded-2xl shadow-premium dark:shadow-premium-dark';
const btnCls = 'flex items-center gap-1.5 px-3 py-2 border border-slate-200 dark:border-darkBorder text-slate-600 dark:text-slate-300 rounded-xl text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800/50 disabled:opacity-40 transition';

const eventText = ({ type, durationMs }) => `${EVENT_LABEL[type] || type}${durationMs >= 1000 ? ` for ${Math.round(durationMs / 1000)}s` : ''}`;

const InterviewDetail = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const canManage = ['Admin', 'Recruiter'].includes(user?.role);
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState('');
  const [busy, setBusy] = useState('');
  const [flash, setFlash] = useState(null);

  const load = useCallback(async () => {
    try {
      const res = await api.get(`/interviews/${id}`);
      setData(res.data.data);
    } catch (err) { setFailed(err.response?.data?.message || 'Could not load this interview.'); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  // Poll only while something is happening in the background: reloading a
  // finished interview would replace the video links mid-playback.
  const waiting = ['queued', 'submitted'].includes(data?.status);
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [waiting, load]);

  const act = async (name, request) => {
    setBusy(name);
    setFlash(null);
    try {
      const res = await request();
      if (res.data.message) setFlash({ ok: true, text: res.data.message });
      return res;
    } catch (err) {
      setFlash({ ok: false, text: err.response?.data?.message || 'That did not work. Please try again.' });
      return null;
    } finally { setBusy(''); }
  };
  const newLink = async () => {
    if (data.status === 'in_progress' && data.linkRequest !== 'pending'
      && !window.confirm('Send a new link? If the candidate is answering right now, their current page will stop working.')) return;
    if (await act('newLink', () => api.post(`/interviews/${id}/new-link`))) load();
  };
  const declineLink = async () => {
    if (!window.confirm('Decline this request? The candidate cannot ask again. Any answers they finished will still be scored.')) return;
    if (await act('decline', () => api.post(`/interviews/${id}/decline-link`))) load();
  };
  const rescore = async () => { if (await act('rescore', () => api.post(`/interviews/${id}/rescore`))) load(); };
  const copyLink = async () => {
    const res = await act('link', () => api.get(`/interviews/${id}/link`));
    if (!res) return;
    const { url } = res.data.data;
    try {
      await navigator.clipboard.writeText(url);
      setFlash({ ok: true, text: 'Link copied. It can be started only once, so send it only to the candidate.' });
    } catch { window.prompt('Copy this link:', url); }
  };
  const remove = async () => {
    if (!window.confirm('Delete this interview and its recordings for good? This cannot be undone. The candidate can then be invited again.')) return;
    if (await act('delete', () => api.delete(`/interviews/${id}`))) navigate('/interviews');
  };

  if (failed) return <div className={`${cardCls} text-center text-sm text-slate-600 dark:text-slate-300 py-12`}>{failed} <Link to="/interviews" className="text-brand-600 font-semibold">Back to interviews</Link></div>;
  if (!data) return <div className="flex justify-center py-24"><Loader2 size={26} className="animate-spin text-brand-500" /></div>;

  const { candidate, evaluation, integrity } = data;
  const started = Boolean(data.startedAt);
  const spin = (name, Icon) => (busy === name ? <Loader2 size={14} className="animate-spin" /> : <Icon size={14} />);

  return (
    <div className="space-y-4 max-w-5xl mx-auto">
      <div className="flex flex-wrap items-center gap-3">
        <Link to="/interviews" aria-label="Back to interviews" className="p-2 text-slate-500 border border-slate-200 dark:border-darkBorder rounded-xl hover:bg-slate-50 dark:hover:bg-slate-900 transition"><ChevronLeft size={16} /></Link>
        <div className="min-w-0">
          <h2 className="text-xl font-extrabold text-slate-800 dark:text-slate-100">{candidate.name}</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">{data.jobTitle} · <Link to={`/candidates/${candidate._id}`} className="text-brand-600 dark:text-brand-400 font-semibold">Open candidate profile</Link></p>
        </div>
        <StatusPill status={data.status} />
        {canManage && (
          <div className="flex flex-wrap gap-2 sm:ml-auto">
            {data.status === 'invited' && <button onClick={copyLink} disabled={!!busy} className={btnCls}>{spin('link', Copy)} Copy link</button>}
            {data.linkRequest !== 'pending' && ['invited', 'in_progress', 'expired'].includes(data.status) && <button onClick={newLink} disabled={!!busy} className={btnCls}>{spin('newLink', Send)} Send new link</button>}
            {['completed', 'failed'].includes(data.status) && <button onClick={rescore} disabled={!!busy} className={btnCls}>{spin('rescore', RefreshCw)} Score again</button>}
            <button onClick={remove} disabled={!!busy} className={`${btnCls} hover:text-rose-600`}>{spin('delete', Trash2)} Delete</button>
          </div>
        )}
      </div>

      {flash && (
        <div role="status" className={`flex items-center gap-2 p-3 rounded-xl text-xs font-medium border ${flash.ok ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20' : 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20'}`}>
          {flash.ok ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />} {flash.text}
        </div>
      )}
      {data.linkRequest === 'pending' && (
        <section className="flex flex-wrap items-center gap-3 p-4 rounded-2xl border bg-amber-500/10 border-amber-500/30 text-xs text-slate-800 dark:text-slate-100">
          <div className="flex-1 min-w-60">
            <h3 className="text-sm font-bold">The candidate asked for a new link</h3>
            <p className="mt-1 leading-relaxed break-words">“{data.linkRequestReason}” · {fmtWhen(data.linkRequestedAt)}</p>
            {started && <p className="mt-1 leading-relaxed">If you approve, finished answers are kept and they continue from the question that was interrupted.</p>}
          </div>
          {canManage && (
            <div className="flex gap-2">
              <button onClick={newLink} disabled={!!busy} className="flex items-center gap-1.5 px-3 py-2 bg-brand-600 hover:bg-brand-700 disabled:opacity-40 text-white rounded-xl text-xs font-semibold transition">{spin('newLink', Send)} Approve and send</button>
              <button onClick={declineLink} disabled={!!busy} className={btnCls}>Decline</button>
            </div>
          )}
        </section>
      )}
      {data.lastError && (
        <div className="flex items-start gap-2 p-3 rounded-xl text-xs border bg-amber-500/10 text-amber-800 dark:text-amber-200 border-amber-500/20"><AlertTriangle size={14} className="shrink-0 mt-0.5" /> {data.lastError}</div>
      )}

      <div className="grid md:grid-cols-3 gap-4">
        <section className={`${cardCls} md:col-span-2 text-slate-700 dark:text-slate-300`}>
          <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">Interview score</p>
              <p className={`text-4xl font-extrabold tabular-nums ${data.score == null ? 'text-slate-400' : scoreColor(data.score)}`}>{data.score ?? '—'}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">Résumé score</p>
              <p className="text-2xl font-bold tabular-nums">{candidate.resumeScore}</p>
            </div>
          </div>
          {evaluation?.summary && <p className="text-sm leading-relaxed mt-4">{evaluation.summary}</p>}
          <div className="grid sm:grid-cols-2 gap-4 mt-4 text-xs leading-relaxed">
            <Points title="Strengths" items={evaluation?.strengths} />
            <Points title="Concerns" items={evaluation?.concerns} />
          </div>
          {!evaluation && !data.lastError && (
            <p className="text-xs mt-3">
              {{
                queued: 'The invite is being sent.',
                invited: `Invited ${fmtWhen(data.invitedAt)}. The link works until ${fmtWhen(data.expiresAt)}.`,
                in_progress: `Started ${fmtWhen(data.startedAt)}.`,
                submitted: 'The answers are being transcribed and scored.',
                expired: `The link expired ${fmtWhen(data.expiresAt)}.`,
              }[data.status]}
            </p>
          )}
        </section>

        <section className={`${cardCls} text-xs text-slate-700 dark:text-slate-300`}>
          <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-bold">Integrity</h3>{started && <IntegrityPill integrity={integrity} />}</div>
          {!started ? <p className="mt-3">Shown once the interview starts.</p> : (
            <>
              <p className="mt-3"><span className={`text-2xl font-extrabold tabular-nums ${scoreColor(integrity.trust)}`}>{integrity.trust}</span> / 100 trust rating</p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">It does not change the interview score.</p>
              <ul className="mt-3 space-y-2">
                {integrity.reasons.map((r) => (
                  <li key={r.text} className="flex gap-2"><AlertTriangle size={14} className={`shrink-0 ${r.severity === 'high' ? 'text-rose-600' : 'text-amber-600'}`} /> {r.text}</li>
                ))}
                {!integrity.reasons.length && <li>Nothing unusual was noticed.</li>}
              </ul>
              <p className="mt-3 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">Eye tracking from a webcam is approximate, and thinking, a disability or poor light can trigger it. Treat these as places to look in the video, not as proof.</p>
            </>
          )}
        </section>
      </div>

      {started && data.answers.map((a) => (
        <section key={a.index} className={`${cardCls} text-slate-700 dark:text-slate-300`}>
          <div className="flex items-start justify-between gap-4">
            <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100 leading-snug">{a.index + 1}. {a.question}</h3>
            {a.score != null && <span className={`text-lg font-extrabold tabular-nums ${scoreColor(a.score)}`}>{a.score}</span>}
          </div>
          <div className="grid md:grid-cols-2 gap-4 mt-3">
            {a.videoUrl
              ? <AnswerVideo src={a.videoUrl} durationMs={a.durationMs} events={a.events} />
              : <div className="w-full aspect-[4/3] rounded-xl bg-slate-100 dark:bg-slate-900 flex items-center justify-center text-xs text-slate-500">No recording</div>}
            <div className="text-xs leading-relaxed space-y-3">
              {a.feedback && <p className="font-medium">{a.feedback}</p>}
              {a.marks && (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
                  {SCORING_AREAS.map(({ key, label }) => (
                    <div key={key} className="flex justify-between gap-2"><dt className="text-slate-500 dark:text-slate-400">{label}</dt><dd className="font-semibold tabular-nums">{a.marks[key]}</dd></div>
                  ))}
                </dl>
              )}
              {a.points.length > 0 && (
                <ul className="space-y-1.5">
                  {a.points.map((p) => (
                    <li key={p.point}>
                      <span className={`font-semibold ${{ yes: 'text-emerald-700 dark:text-emerald-400', partly: 'text-amber-700 dark:text-amber-400' }[p.met] || 'text-rose-700 dark:text-rose-400'}`}>{{ yes: 'Yes', partly: 'Partly' }[p.met] || 'Missing'}:</span> {p.point}
                      {p.quote && <span className="block text-slate-500 dark:text-slate-400">“{p.quote}”</span>}
                    </li>
                  ))}
                </ul>
              )}
              {a.replaced.length > 0 && <p><span className="font-semibold">Replaced after an interruption:</span> {a.replaced.join(' · ')}</p>}
              {a.transcript && <div><p className="font-semibold text-slate-500 dark:text-slate-400">Transcript</p><p className="mt-1 max-h-52 overflow-y-auto">{a.transcript}</p></div>}
              {(a.events.length > 0 || a.late) && (
                <div>
                  <p className="font-semibold text-slate-500 dark:text-slate-400">Flags during this answer</p>
                  <ul className="mt-1 list-disc pl-4">
                    {a.late && <li>Recorded past the time limit</li>}
                    {a.events.map((e, i) => <li key={i}>{eventText(e)}</li>)}
                  </ul>
                </div>
              )}
            </div>
          </div>
        </section>
      ))}
    </div>
  );
};

const Points = ({ title, items }) => (items?.length ? (
  <div><p className="font-semibold text-slate-500 dark:text-slate-400">{title}</p><ul className="mt-1 list-disc pl-4 space-y-1">{items.map((t) => <li key={t}>{t}</li>)}</ul></div>
) : null);

export default InterviewDetail;
