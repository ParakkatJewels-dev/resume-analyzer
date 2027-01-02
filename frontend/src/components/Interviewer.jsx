import React, { useEffect, useRef, useState } from 'react';
import { mouthNow } from '../utils/interviewerVoice';
import { drawFace } from '../utils/lipSync';

// Someone to talk to, instead of watching one's own face: an AI-made recruiter. Her
// short silent clip repeats all the time, so she keeps nodding and blinking. While she
// speaks, the same clip is drawn with a mouth that follows the voice (see lipSync.js).
// Plainly labelled as AI, so nobody thinks a person is listening live. If the clip
// cannot play, a drawing is shown.
const still = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let mouths = null;
// Called early, so she can speak as soon as the first question appears.
export const loadInterviewer = () => {
  mouths ??= new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = '/interviewer/mouths.webp';
  }).catch(() => { mouths = null; return null; });
  return mouths;
};

const Interviewer = ({ speaking, listening }) => {
  const [failed, setFailed] = useState(false);
  const [drawn, setDrawn] = useState(false); // the picture with the moving mouth is on screen
  const clipRef = useRef(null);
  const canvasRef = useRef(null);
  useEffect(() => {
    if (!still) clipRef.current?.play().catch(() => {}); // the poster stays when a phone refuses
  }, [failed]);
  useEffect(() => {
    const clip = clipRef.current;
    if (!speaking || still || failed || !clip) return undefined;
    let stopped = false;
    let request = 0;
    let watching = 0;
    let time = null; // the exact moment of the clip's picture, where the browser tells
    const watch = (_, frame) => { time = frame.mediaTime; watching = clip.requestVideoFrameCallback(watch); };
    if (clip.requestVideoFrameCallback) watching = clip.requestVideoFrameCallback(watch);
    loadInterviewer().then((sheet) => {
      const context = canvasRef.current?.getContext('2d');
      if (!sheet || !context || stopped) return;
      let shown = false;
      const draw = () => {
        const mouth = mouthNow();
        if (mouth && clip.readyState >= 2) {
          drawFace(context, clip, time ?? clip.currentTime, sheet, mouth);
          if (!shown) { shown = true; setDrawn(true); }
        }
        request = requestAnimationFrame(draw);
      };
      draw();
    });
    return () => {
      stopped = true;
      cancelAnimationFrame(request);
      if (watching) clip.cancelVideoFrameCallback(watching);
      setDrawn(false);
    };
  }, [speaking, failed]);
  return (
  <div className="relative h-[46dvh] min-h-60 sm:h-auto sm:aspect-video bg-[#efe6d8] dark:bg-[#2a231c] flex items-end justify-center overflow-hidden">
    {failed ? <Drawing speaking={speaking} /> : (
      <>
        <video
          ref={clipRef} src="/interviewer/listening.mp4" poster="/interviewer/poster.jpg"
          muted loop playsInline preload="auto" disablePictureInPicture onError={() => setFailed(true)}
          aria-hidden="true" className="absolute inset-0 h-full w-full object-cover"
        />
        <canvas ref={canvasRef} width="960" height="540" aria-hidden="true"
          className={`absolute inset-0 h-full w-full object-cover ${drawn ? '' : 'invisible'}`} />
      </>
    )}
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
