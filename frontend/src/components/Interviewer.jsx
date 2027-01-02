import React, { useEffect, useRef, useState } from 'react';

// Someone to talk to, instead of watching one's own face: two short silent clips of
// an AI-made recruiter, one talking and one listening. Plainly labelled as AI, so
// nobody thinks a person is listening live. If a clip cannot play, a drawing is shown.
const CLIPS = ['listening', 'talking'];
const still = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const Interviewer = ({ speaking, listening }) => {
  const [failed, setFailed] = useState(false);
  const clipRefs = useRef({});
  const shown = speaking ? 'talking' : 'listening';
  // Only the clip on screen plays, to leave the phone free for the recording.
  useEffect(() => {
    for (const name of CLIPS) {
      const clip = clipRefs.current[name];
      if (!clip) continue;
      if (name === shown && !still) clip.play().catch(() => {}); // the poster stays when a phone refuses
      else clip.pause();
    }
  }, [shown, failed]);
  return (
  <div className="relative h-[46dvh] min-h-60 sm:h-auto sm:aspect-video bg-[#efe6d8] dark:bg-[#2a231c] flex items-end justify-center overflow-hidden">
    {failed ? <Drawing speaking={speaking} /> : CLIPS.map((name) => (
      <video
        key={name} ref={(el) => { clipRefs.current[name] = el; }} src={`/interviewer/${name}.mp4`} poster="/interviewer/poster.jpg"
        muted loop playsInline preload="auto" disablePictureInPicture onError={() => setFailed(true)}
        aria-hidden="true" className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${name === shown ? 'opacity-100' : 'opacity-0'}`}
      />
    ))}
    <p className="absolute left-0 bottom-0 bg-black/70 text-white text-xs font-semibold px-3 py-1.5">
      AI interviewer{speaking ? ' · speaking' : listening ? ' · listening' : ''}
    </p>
  </div>
  );
};

const Drawing = ({ speaking }) => (
  <svg viewBox="0 0 320 240" preserveAspectRatio="xMidYMax slice" className="h-full w-full sm:w-auto" role="img" aria-label="AI interviewer">
    <path d="M62 240c4-46 40-66 98-66s94 20 98 66z" fill="#6f5730" />
    <path d="M138 172h44v22c0 12-10 20-22 20s-22-8-22-20z" fill="#c98f68" />
    <path d="M128 182l32 36 32-36 14 8-46 50-46-50z" fill="#f7f1e8" />
    <path d="M104 112c0-46 24-72 56-72s56 26 56 72c0 30-6 56-14 70H118c-8-14-14-40-14-70z" fill="#2b1d16" />
    <ellipse cx="160" cy="118" rx="42" ry="52" fill="#dba27a" />
    <path d="M117 112c2-34 20-52 43-52s41 18 43 52c-14-8-24-20-30-34-10 18-30 30-56 34z" fill="#2b1d16" />
    <g transform="translate(0 6)">
    <path d="M137 106q7-5 14 -1M169 105q7-4 14 1" stroke="#2b1d16" strokeWidth="3" fill="none" strokeLinecap="round" />
    <g fill="#2b1d16">
      {[143, 177].map((cx) => (
        <ellipse key={cx} cx={cx} cy="117" rx="4" ry="4">
          {!still && <animate attributeName="ry" values="4;4;0.5;4" keyTimes="0;0.95;0.975;1" dur="4.2s" repeatCount="indefinite" />}
        </ellipse>
      ))}
    </g>
    <path d="M160 120v14l-5 3" stroke="#b97f59" strokeWidth="2.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    {speaking
      ? (
        <ellipse cx="160" cy="149" rx="11" ry="5" fill="#8c3b34">
          {!still && <animate attributeName="ry" values="2;7;3;6;2" dur="0.7s" repeatCount="indefinite" />}
        </ellipse>
      )
      : <path d="M144 145q16 14 32 0" stroke="#8c3b34" strokeWidth="3.5" fill="none" strokeLinecap="round" />}
    </g>
    <g fill="#c9a24b"><circle cx="117" cy="134" r="3.5" /><circle cx="203" cy="134" r="3.5" /></g>
  </svg>
);

export default Interviewer;
