import React, { useRef, useState } from 'react';
import { EVENT_LABEL } from '../utils/interviewDisplay';

const SERIOUS = ['multiple_faces', 'tab_hidden', 'window_blur', 'other_voice', 'device_seen'];
const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

// Browser-recorded WebM has no duration in its header, which disables seeking.
// Jumping far past the end once makes the browser work it out.
const fixDuration = (e) => {
  const video = e.currentTarget;
  if (video.duration !== Infinity) return;
  video.addEventListener('timeupdate', () => { video.currentTime = 0; }, { once: true });
  video.currentTime = 1e9;
};

// An answer's video with every warning marked where it happened. Choosing one
// starts the video just before that moment.
const AnswerVideo = ({ src, durationMs, events }) => {
  const videoRef = useRef(null);
  const [now, setNow] = useState(0);
  const marks = events.filter((e) => e.atMs !== null && e.atMs !== undefined).sort((a, b) => a.atMs - b.atMs);
  const total = Math.max(durationMs, ...marks.map((m) => m.atMs), 1);
  const jump = (ms) => {
    const video = videoRef.current;
    video.currentTime = Math.max(0, ms / 1000 - 1);
    video.play().catch(() => {});
  };
  return (
    <div>
      <video ref={videoRef} controls playsInline preload="metadata" src={src} onLoadedMetadata={fixDuration}
        onTimeUpdate={(e) => setNow(e.currentTarget.currentTime * 1000)} className="w-full aspect-[4/3] bg-black rounded-xl" />
      {marks.length > 0 && (
        <>
          <div aria-hidden className="relative h-3 mt-2 rounded-full bg-slate-200 dark:bg-slate-800">
            <span className="absolute inset-y-0 left-0 rounded-full bg-brand-500/30" style={{ width: `${Math.min(100, (now / total) * 100)}%` }} />
            {marks.map((m, i) => (
              <span key={i} className={`absolute inset-y-0 min-w-1.5 rounded-full ${SERIOUS.includes(m.type) ? 'bg-rose-500' : 'bg-amber-500'}`}
                style={{ left: `${Math.min(98, (m.atMs / total) * 100)}%`, width: `${Math.min(100 - (m.atMs / total) * 100, (m.durationMs / total) * 100)}%` }} />
            ))}
          </div>
          <ul aria-label="Warnings in this video" className="flex flex-wrap gap-1.5 mt-2">
            {marks.map((m, i) => (
              <li key={i}>
                <button type="button" onClick={() => jump(m.atMs)} className="px-2 py-1 rounded-lg text-[11px] font-semibold border border-slate-200 dark:border-darkBorder text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 tabular-nums">
                  {clock(m.atMs)} {EVENT_LABEL[m.type] || m.type}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
};

export default AnswerVideo;
