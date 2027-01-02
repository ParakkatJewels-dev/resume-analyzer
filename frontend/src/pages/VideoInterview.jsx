import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams } from 'react-router-dom';
import {
  Loader2, CheckCircle2, AlertCircle, Clock, Mic, Video, Volume2, Eye, ShieldCheck, RefreshCw, Square, Check,
} from 'lucide-react';
import api from '../services/api';
import usePageTitle from '../hooks/usePageTitle';
import { Proctor } from '../utils/proctor';
import Interviewer, { loadInterviewer } from '../components/Interviewer';
import { playVoice, stopVoice, unlockRecording, unlockVoice } from '../utils/interviewerVoice';

// Candidate-facing video interview. The signed link (sent by WhatsApp or email)
// is the credential. Questions are revealed one at a time by the server, which
// also keeps the clock. A link can be started once: after a refresh or on another
// device the candidate has to ask for a new link, which a recruiter approves.
// Recordings go from the browser straight to storage.

// VP8 first: cheap to encode on low-end phones. Safari only offers MP4.
const FORMATS = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4'];
const SOUND_FORMATS = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
const VIDEO_BEHIND_MS = 3000; // the video stopped this long before the sound did
const COUNTDOWN_MS = 5000; // the big numbers before a recording
const MIN_ANSWER_MS = 3000; // less than this left = time is up
const STOP_WAIT_MS = 4000; // how long the browser may take to close a recording
const FIRST_DATA_MS = 3000; // a healthy recorder delivers its first part within this
const EARLY_MS = 8000; // lost this soon, the same answer can simply be started again
const MIN_BYTES = 4000; // less than half a second of sound: a broken recorder can still send a few bytes
const INTERRUPTED_MS = 4000; // silence this long is a call or another app, not a hiccup
const RECOVER_MIN_MS = 10000; // less time left than this is not worth a second try

const canRecord = () => Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
// Phones can cut off the microphone mid-interview (a call, another app). The
// browser then records silence, or nothing at all, without reporting an error.
const micWorks = (stream) => stream?.getAudioTracks().some((t) => t.readyState === 'live' && !t.muted) || false;
const openCamera = async () => {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 20, max: 30 } },
    audio: { echoCancellation: true, noiseSuppression: true },
  });
  // Some phones report a new microphone as muted for a moment.
  for (let i = 0; i < 15 && !micWorks(stream); i++) await new Promise((done) => setTimeout(done, 100));
  return stream;
};
// Computers only: phones have no useful full screen for a web page.
const goFullscreen = () => {
  if (window.matchMedia('(pointer: fine)').matches && !document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
};
const messageOf = (err, fallback) => err.response?.data?.message || fallback;
const clock = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// Plain XHR because fetch cannot report upload progress.
const putVideo = (url, blob, type, onProgress) => new Promise((resolve, reject) => {
  const xhr = new XMLHttpRequest();
  xhr.open('PUT', url);
  xhr.setRequestHeader('content-type', type);
  xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
  xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`)));
  xhr.onerror = () => reject(new Error('Upload failed'));
  xhr.send(blob);
});

const VideoInterview = () => {
  usePageTitle('Video interview — Parakkat Jewels');
  const { token } = useParams();
  const base = `/public/interview/${token}`;
  // Identifies this one page load. Never stored, so a refresh is a new session.
  const [sessionId] = useState(() => crypto.randomUUID());
  const send = useCallback((path, body = {}) => api.post(`${base}${path}`, { ...body, sessionId }), [base, sessionId]);

  // loading | invalid | offline | used | expired | done | language | welcome | check | ready | prep | recording | saving | saveError | replacing | replaceError
  const [phase, setPhase] = useState('loading');
  const [info, setInfo] = useState(null);
  const [index, setIndex] = useState(0);
  const [question, setQuestion] = useState('');
  const [language, setLanguage] = useState('en'); // which wording of each question to show
  // Everything on the page follows the chosen language, not only the questions.
  const T = useCallback((english, malayalam) => (language === 'ml' ? malayalam : english), [language]);
  const [speaking, setSpeaking] = useState(false);
  const [voice, setVoice] = useState(null); // the question read aloud, when there is a voice
  const [left, setLeft] = useState(0);
  const [progress, setProgress] = useState(0);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [camera, setCamera] = useState('off'); // off | starting | on
  const [heard, setHeard] = useState(false);
  const [waited, setWaited] = useState(false);
  const [tracking, setTracking] = useState('loading');
  const [finishing, setFinishing] = useState(false);
  const [confirming, setConfirming] = useState(false); // asked to finish, not yet sure
  const [again, setAgain] = useState(false); // this answer had to be started again
  const [swapped, setSwapped] = useState(-1); // the question number that was just replaced
  const [live, setLive] = useState(false); // the recorder has delivered something

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const proctorRef = useRef(null);
  const recordingRef = useRef(null); // { stop } while an answer is being recorded
  const recoveredRef = useRef(-1); // the question that already had its second try
  const formatRef = useRef(0); // which video format to try first
  const replacedRef = useRef(0); // questions swapped after an interruption, as this page knows
  const hearingRef = useRef({ tick: 0, lostAt: null }); // when the microphone was last known to work
  const heldRef = useRef(''); // the last good picture of the camera, shown while it restarts
  const phaseRef = useRef(phase);
  const reopeningRef = useRef(null); // the camera being opened again, if it is
  const preparedRef = useRef(new Map()); // voices made ahead, by question and wording
  const answerRef = useRef(null); // { blob, type, durationMs } kept until it is saved

  const load = useCallback(async () => {
    setPhase('loading');
    try {
      const { data } = await api.get(base);
      const d = data.data;
      setInfo(d);
      setLanguage(d.language === 'ml' ? 'ml' : 'en');
      setIndex(d.currentQuestion);
      setPhase({ done: 'done', expired: 'expired', used: 'used' }[d.state] || (d.language === 'choice' ? 'language' : 'welcome'));
    } catch (err) {
      setPhase(err.response?.status === 404 ? 'invalid' : 'offline');
    }
  }, [base]);

  useEffect(() => { load(); }, [load]);

  // Release the camera when leaving the page.
  useEffect(() => () => {
    stopVoice();
    proctorRef.current?.destroy();
    recordingRef.current?.stop();
    streamRef.current?.getTracks().forEach((t) => t.stop());
  }, []);

  const active = ['prep', 'recording', 'saving', 'saveError', 'replacing', 'replaceError'].includes(phase);
  useEffect(() => {
    if (!active) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);

  // The <video> element is remounted between screens; keep the stream attached.
  const attachVideo = useCallback((el) => {
    videoRef.current = el;
    if (!el || !streamRef.current) return;
    el.srcObject = streamRef.current;
    el.play().catch(() => {});
    if (proctorRef.current) proctorRef.current.video = el;
  }, []);

  const closeStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null; // shows the held picture instead of black
  }, []);

  // ------------------------------------------------------------ camera check
  // The camera or microphone went away: save what we have, then check both again.
  const deviceLost = useCallback((type) => {
    proctorRef.current?.add(type, 0);
    closeStream();
    setCamera('off');
    setHeard(false);
    setWaited(false);
    if (recordingRef.current) recordingRef.current.stop(true);
    else setPhase((p) => (p === 'ready' ? 'check' : p));
  }, [closeStream]);

  const takeStream = useCallback((stream) => {
    streamRef.current?.getTracks().forEach((t) => t.stop()); // does not fire `ended`
    streamRef.current = stream;
    for (const track of stream.getTracks()) {
      track.addEventListener('ended', () => {
        if (streamRef.current !== stream) return;
        // Some phones close the microphone while the interviewer speaks. Nothing is
        // being recorded yet, so it is simply opened again (see below).
        if (phaseRef.current === 'prep' && !recordingRef.current) closeStream();
        else deviceLost(track.kind === 'audio' ? 'mic_lost' : 'camera_lost');
      });
    }
    // A phone call mutes the microphone, and may freeze the page until it is over.
    const mic = stream.getAudioTracks()[0];
    mic?.addEventListener('mute', () => { hearingRef.current.lostAt ??= hearingRef.current.tick; });
    mic?.addEventListener('unmute', () => {
      const { lostAt } = hearingRef.current;
      if (recordingRef.current && streamRef.current === stream && lostAt && performance.now() - lostAt >= INTERRUPTED_MS) deviceLost('mic_lost');
      else hearingRef.current.lostAt = null;
    });
    attachVideo(videoRef.current);
  }, [attachVideo, closeStream, deviceLost]);

  // Close the old camera and microphone before opening new ones. Opened the other
  // way round, some phones cut off the new microphone together with the old one.
  const reopen = useCallback(() => {
    reopeningRef.current ??= (async () => {
      try {
        closeStream();
        takeStream(await openCamera());
      } finally { reopeningRef.current = null; }
    })();
    return reopeningRef.current;
  }, [closeStream, takeStream]);

  // A microphone lost while the question is read comes back before the recording
  // starts. Not while the interviewer speaks: opening it could cut her off.
  useEffect(() => {
    if (phase !== 'prep' || speaking) return undefined;
    let silent = 0;
    const timer = setInterval(() => {
      silent = micWorks(streamRef.current) ? 0 : silent + 1;
      if (silent === 2) reopen().catch(() => {}); // tried once more when the recording starts
    }, 250);
    return () => clearInterval(timer);
  }, [phase, speaking, reopen]);

  const startCamera = useCallback(async () => {
    setError('');
    setCamera('starting');
    try {
      await reopen();
      proctorRef.current ??= new Proctor({
        send: (events) => send('/events', { events }),
        onStatus: setTracking,
      });
      attachVideo(videoRef.current);
      proctorRef.current.start(videoRef.current);
      setCamera('on');
    } catch (err) {
      setCamera('off');
      setError({
        NotAllowedError: T('Camera and microphone access is blocked. Allow both for this site in your browser settings, then try again.', 'ക്യാമറയ്ക്കും മൈക്കിനും അനുമതി ഇല്ല. ബ്രൗസർ സെറ്റിങ്സിൽ ഈ സൈറ്റിന് രണ്ടും അനുവദിച്ച ശേഷം വീണ്ടും ശ്രമിക്കുക.'),
        NotFoundError: T('No camera or microphone was found on this device.', 'ഈ ഫോണിലോ കമ്പ്യൂട്ടറിലോ ക്യാമറയോ മൈക്കോ കണ്ടെത്താനായില്ല.'),
        NotReadableError: T('Your camera is being used by another app. Close it and try again.', 'നിങ്ങളുടെ ക്യാമറ മറ്റൊരു ആപ്പ് ഉപയോഗിക്കുന്നു. അത് അടച്ച ശേഷം വീണ്ടും ശ്രമിക്കുക.'),
      }[err.name] || T('Could not start the camera. Please try again.', 'ക്യാമറ ഓണാക്കാൻ കഴിഞ്ഞില്ല. വീണ്ടും ശ്രമിക്കുക.'));
    }
  }, [send, attachVideo, reopen, T]);

  // Microphone test, plus a way forward if a check never passes on this device.
  useEffect(() => {
    if (phase !== 'check' || camera !== 'on') return undefined;
    const timeout = setTimeout(() => setWaited(true), 12000);
    const context = new (window.AudioContext || window.webkitAudioContext)();
    const analyser = context.createAnalyser();
    context.createMediaStreamSource(streamRef.current).connect(analyser);
    context.resume?.();
    const samples = new Uint8Array(analyser.fftSize);
    const poll = setInterval(() => {
      analyser.getByteTimeDomainData(samples);
      if (samples.some((v) => Math.abs(v - 128) > 12)) setHeard(true);
    }, 150);
    return () => { clearTimeout(timeout); clearInterval(poll); context.close(); };
  }, [phase, camera]);

  const begin = async () => {
    goFullscreen();
    setBusy(true);
    setError('');
    try {
      const { data } = await send('/start', { consent: true });
      proctorRef.current?.calibrate();
      setIndex(data.data.currentQuestion);
      setPhase('ready');
    } catch (err) {
      if ([409, 410].includes(err.response?.status)) load();
      else setError(T(messageOf(err, 'Could not start. Check your connection and try again.'), 'തുടങ്ങാൻ കഴിഞ്ഞില്ല. ഇന്റർനെറ്റ് കണക്ഷൻ നോക്കി വീണ്ടും ശ്രമിക്കുക.'));
    } finally { setBusy(false); }
  };

  // --------------------------------------------------------------- questions
  const goNext = (result) => {
    answerRef.current = null;
    setQuestion('');
    if (result.finished) {
      proctorRef.current?.destroy();
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      setPhase('done');
      return;
    }
    setIndex(result.currentQuestion);
    setPhase(streamRef.current ? 'ready' : 'check');
  };

  const complete = async (i, body) => (await send(`/questions/${i}/complete`, body)).data.data;

  // A call or another app cut the answer off: drop this question and ask another.
  const replace = async () => {
    setPhase('replacing');
    setError('');
    try {
      await proctorRef.current?.stop(); // what happened belongs to the old question
      const { data } = await send(`/questions/${index}/replace`, { seen: replacedRef.current });
      replacedRef.current = data.data.replaced;
      answerRef.current = null;
      setQuestion('');
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setCamera('off');
      setHeard(false);
      setWaited(false);
      setSwapped(index);
      setPhase('check');
    } catch (err) {
      if (err.response?.status === 410) load();
      else if (err.response?.status === 409) retryOrSave(); // no other question left
      else setPhase('replaceError');
    }
  };

  const save = async () => {
    setPhase('saving');
    setProgress(0);
    setError('');
    const answer = answerRef.current;
    try {
      await proctorRef.current?.stop(); // events must arrive before the interview closes
      if (answer) {
        const { data } = await send(`/questions/${index}/upload`, { mimeType: answer.type, durationMs: answer.durationMs });
        await putVideo(data.data.uploadUrl, answer.blob, answer.type, setProgress);
        goNext(await complete(index, {}));
      } else {
        // No recording, because the time ran out or the camera went away. An
        // earlier upload may still have arrived; if not, move on without one.
        goNext(await complete(index, {}).catch((err) => {
          if (err.response?.status === 409) return complete(index, { skipped: true });
          throw err;
        }));
      }
    } catch (err) {
      if (err.response?.status === 410) {
        answerRef.current = null;
        load();
        return;
      }
      setError(T(messageOf(err, 'Your answer has not been saved yet. Check your connection and try again. Your recording is safe as long as this page stays open.'), 'നിങ്ങളുടെ ഉത്തരം ഇതുവരെ സേവ് ആയിട്ടില്ല. ഇന്റർനെറ്റ് കണക്ഷൻ നോക്കി വീണ്ടും ശ്രമിക്കുക. ഈ പേജ് അടയ്ക്കാത്തിടത്തോളം റെക്കോർഡിങ് സുരക്ഷിതമാണ്.'));
      setPhase('saveError');
    }
  };

  // The recording is over. With nothing usable in it and time left, the person
  // gets one more try at the same question, after checking the microphone.
  const retryOrSave = () => {
    const canRetry = !answerRef.current && recoveredRef.current !== index
      && timing.current.ends - performance.now() > RECOVER_MIN_MS;
    if (!canRetry) { saveRef.current(); return; }
    recoveredRef.current = index;
    proctorRef.current?.stop().catch(() => {});
    setQuestion('');
    setError(T('We could not hear you. Close other apps that may be using the microphone, turn it on again and continue. You will get the same question, and its time is still running.', 'നിങ്ങളുടെ ശബ്ദം കേൾക്കാൻ കഴിഞ്ഞില്ല. മൈക്ക് ഉപയോഗിക്കുന്ന മറ്റ് ആപ്പുകൾ അടയ്ക്കുക, മൈക്ക് വീണ്ടും ഓണാക്കി തുടരുക. അതേ ചോദ്യം വീണ്ടും കിട്ടും. അതിന്റെ സമയം ഓടിക്കൊണ്ടിരിക്കുന്നു.'));
    setPhase('check');
  };

  // `heardMs`: how long the person could be heard before an interruption. Someone
  // who was nearly done keeps the answer.
  const saveOrRetry = (interrupted = false, heardMs = 0) => {
    if (!answerRef.current || (interrupted && heardMs < 0.8 * limitRef.current)) replaceRef.current();
    else retryOrSave();
  };

  // One recording of some tracks. `last` is when it last delivered anything.
  const startPart = (tracks, formats, options, onData) => {
    const type = formats.find((f) => MediaRecorder.isTypeSupported(f));
    const recorder = new MediaRecorder(new MediaStream(tracks), { ...(type ? { mimeType: type } : {}), ...options });
    const part = { recorder, chunks: [], bytes: 0, last: 0, stopped: false };
    recorder.ondataavailable = (e) => {
      if (!e.data.size) return;
      part.chunks.push(e.data);
      part.bytes += e.data.size;
      part.last = performance.now();
      onData();
    };
    // Storage knows only the two containers; sound alone uses the same ones.
    part.type = () => ((recorder.mimeType || type || '').includes('mp4') ? 'video/mp4' : 'video/webm');
    recorder.start(500);
    return part;
  };

  // The video with sound, plus the sound alone as a safety net: on some phones
  // the video recorder starts but never delivers anything, or stops halfway.
  const record = (attempt = 1) => {
    const stream = streamRef.current;
    const began = performance.now();
    let endedAt = null;
    let interrupted = false;
    hearingRef.current = { tick: began, lostAt: null };
    let waiting = null;
    let finished = false;
    const hasData = () => parts.some((part) => part.bytes >= MIN_BYTES);
    const onData = () => { if (!finished && hasData()) setLive(true); };
    // After a failure, try another video format first.
    const formats = [...FORMATS.slice(formatRef.current), ...FORMATS];
    const video = startPart(stream.getTracks(), formats, { videoBitsPerSecond: 400000, audioBitsPerSecond: 64000 }, onData);
    let sound = null;
    try { sound = startPart(stream.getAudioTracks(), SOUND_FORMATS, { audioBitsPerSecond: 64000 }, onData); } catch { /* the video alone, then */ }
    const parts = [video, sound].filter(Boolean);

    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(waiting);
      clearTimeout(firstData);
      recordingRef.current = null;
      const videoFailed = video.bytes < MIN_BYTES || (sound && sound.last - video.last > VIDEO_BEHIND_MS);
      const best = videoFailed && sound?.bytes >= MIN_BYTES ? sound : video;
      const type = best.type();
      const blob = new Blob(best.chunks, { type });
      if (best.bytes >= MIN_BYTES) answerRef.current = { blob, type, durationMs: Math.round((endedAt ?? performance.now()) - began) };
      if (videoFailed) formatRef.current = (formatRef.current + 1) % FORMATS.length;
      if (streamRef.current && (videoFailed || !micWorks(streamRef.current))) { // tell the reviewer why
        proctorRef.current?.add(micWorks(streamRef.current) ? 'camera_lost' : 'mic_lost', 0);
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null; // the next question starts with a new check
        setCamera('off');
        setHeard(false);
        setWaited(false);
      }
      saveOrRetry(interrupted, (hearingRef.current.lostAt ?? endedAt ?? performance.now()) - began);
    };
    const stopParts = () => parts.forEach(({ recorder }) => {
      try { if (recorder.state !== 'inactive') recorder.stop(); } catch { /* the timeout saves it */ }
    });
    // A recorder can be paused by the browser, or never confirm that it stopped.
    // The answer is saved from the parts received so far, whatever it does.
    // `lost`: the camera or microphone went away, rather than the person finishing.
    const stop = (lost = false) => {
      if (finished || waiting) return;
      // Some phones close the microphone just after a recording starts, or never
      // turn it on. A few seconds of silence in the middle is a call: see finish.
      const now = performance.now();
      const { tick } = hearingRef.current; // when the microphone last worked
      if (lost && attempt === 1 && !document.hidden && now - began < EARLY_MS && (now - tick < 1000 || tick - began < 1500)) { startAgain(); return; }
      interrupted = lost;
      endedAt = performance.now();
      setFinishing(true);
      waiting = setTimeout(finish, STOP_WAIT_MS);
      stopParts();
    };
    // Once per question: the same answer from the beginning, with a newly opened
    // camera and microphone, and the lost time given back. During a call the new
    // microphone stays silent, and the question is replaced as usual.
    const startAgain = async () => {
      finished = true;
      clearTimeout(firstData);
      recordingRef.current = null;
      setLive(false);
      setConfirming(false);
      stopParts();
      try {
        await reopen();
        if (!micWorks(streamRef.current)) throw new Error('The microphone is still silent.');
        setCamera('on');
        timing.current.ends += performance.now() - began;
        setAgain(true);
        recordRef.current(attempt + 1);
      } catch { deviceLost('mic_lost'); saveOrRetry(); }
    };
    // Nothing arrives from either recorder.
    const firstData = setTimeout(() => {
      if (finished || waiting || hasData()) return;
      if (attempt > 1) { stop(true); return; }
      formatRef.current = (formatRef.current + 1) % FORMATS.length;
      startAgain();
    }, FIRST_DATA_MS);
    for (const part of parts) {
      // One of them ending by itself does not end the answer.
      part.recorder.onstop = () => { part.stopped = true; if (parts.every((x) => x.stopped)) finish(); };
    }
    recordingRef.current = { stop };
    setFinishing(false);
    setConfirming(false);
    setLive(false);
    proctorRef.current?.setRecording(true);
    setPhase('recording');
  };

  // After the time to prepare. The camera or microphone may have gone meanwhile.
  const beginRecording = async () => {
    stopVoice(); // never in the recording
    setSpeaking(false);
    try {
      if (!micWorks(streamRef.current)) {
        const began = performance.now();
        await reopen();
        setCamera('on');
        timing.current.ends += performance.now() - began;
      }
      record();
    } catch { // no camera or microphone, or this browser refused to record
      deviceLost(micWorks(streamRef.current) ? 'camera_lost' : 'mic_lost');
      saveOrRetry();
    }
  };

  // Timers and recorder callbacks outlive the render that created them.
  const saveRef = useRef(save);
  const recordRef = useRef(record);
  const beginRef = useRef(beginRecording);
  const replaceRef = useRef(replace);
  useEffect(() => { phaseRef.current = phase; saveRef.current = save; replaceRef.current = replace; recordRef.current = record; beginRef.current = beginRecording; });

  const timing = useRef({ prepEnds: 0, ends: 0 });
  const limitRef = useRef(0); // time allowed for this answer
  // The voice for a question, made before it is needed. It stays locked until the
  // question is started. Resolves to null while there is nothing to have.
  const prepare = (i) => {
    const key = `${i} ${language} ${replacedRef.current}`;
    const known = preparedRef.current;
    if (!known.has(key)) {
      known.set(key, send(`/questions/${i}/prepare`, { language }).then(({ data }) => data.data.voice || (i === index ? 'none' : null), () => null)
        .then((made) => { if (!made) known.delete(key); return made; }));
    }
    return known.get(key);
  };
  const prepareRef = useRef(prepare);
  useEffect(() => { prepareRef.current = prepare; });
  useEffect(() => {
    if (!info?.interviewer || !info.prepSeconds) return;
    if (phase === 'check' || phase === 'ready') loadInterviewer();
    if (phase === 'ready') prepareRef.current(index);
    if (phase === 'recording' && index + 1 < info.questionCount) prepareRef.current(index + 1);
  }, [phase, index, info]);

  const showQuestion = async () => {
    goFullscreen();
    if (info.interviewer) unlockVoice();
    setBusy(true);
    setAgain(false);
    setError('');
    if (!micWorks(streamRef.current)) { // before the question is shown, so no time is lost
      try { await reopen(); } catch { /* checked below */ }
      if (!micWorks(streamRef.current)) {
        deviceLost('mic_lost');
        setError(T('Your microphone stopped working. Close other apps that may be using it, then turn it on again.', 'നിങ്ങളുടെ മൈക്ക് പ്രവർത്തിക്കുന്നില്ല. അത് ഉപയോഗിക്കുന്ന മറ്റ് ആപ്പുകൾ അടച്ച ശേഷം വീണ്ടും ഓണാക്കുക.'));
        setBusy(false);
        return;
      }
    }
    try {
      const made = info.interviewer && info.prepSeconds ? await prepare(index) : null;
      const { data } = await send(`/questions/${index}/start`, { language, voiceTag: made?.tag || made });
      const began = performance.now() - data.data.elapsedMs;
      const spoken = data.data.voiceKey && made?.locked ? await unlockRecording(made, data.data.voiceKey) : data.data.voice;
      const prepEnds = began + info.prepSeconds * 1000;
      timing.current = { prepEnds, ends: prepEnds + data.data.answerSeconds * 1000 };
      limitRef.current = data.data.answerSeconds * 1000;
      const shown = language === 'ml' && data.data.translation ? data.data.translation : data.data.question;
      setQuestion(shown);
      setVoice(spoken || null);
      proctorRef.current?.watch(index);
      if (timing.current.ends - performance.now() < MIN_ANSWER_MS) { await save(); return; }
      setLeft(prepEnds - performance.now());
      setPhase('prep');
      if (spoken) playVoice(spoken, setSpeaking);
    } catch (err) {
      if (err.response?.status === 410) load();
      else setError(T(messageOf(err, 'Could not load the question. Check your connection and try again.'), 'ചോദ്യം ലോഡ് ചെയ്യാൻ കഴിഞ്ഞില്ല. ഇന്റർനെറ്റ് കണക്ഷൻ നോക്കി വീണ്ടും ശ്രമിക്കുക.'));
    } finally { setBusy(false); }
  };

  useEffect(() => {
    if (phase !== 'prep' && phase !== 'recording') return undefined;
    const tick = () => {
      const remaining = (phase === 'prep' ? timing.current.prepEnds : timing.current.ends) - performance.now();
      setLeft(remaining);
      const hearing = hearingRef.current;
      const now = performance.now();
      // No tick for a while: the page was frozen, as during a call.
      if (phase === 'recording' && now - hearing.tick > INTERRUPTED_MS && !micWorks(streamRef.current)) hearing.lostAt ??= hearing.tick;
      if (micWorks(streamRef.current)) hearing.tick = now;
      if (remaining > 0) return;
      clearInterval(timer);
      if (phase === 'recording') {
        recordingRef.current?.stop(hearing.lostAt !== null || !micWorks(streamRef.current));
      } else beginRef.current();
    };
    const timer = setInterval(tick, 200);
    tick();
    return () => clearInterval(timer);
  }, [phase]);

  // A microphone that stays muted records nothing: stop instead of letting the
  // person talk to a page that cannot hear them.
  useEffect(() => {
    if (phase !== 'recording') return undefined;
    let silent = 0;
    let counted = null;
    const timer = setInterval(() => {
      if (counted !== streamRef.current) { counted = streamRef.current; silent = 0; } // a new microphone starts afresh
      silent = streamRef.current && !micWorks(streamRef.current) ? silent + 1 : 0;
      if (silent === 4) deviceLost('mic_lost');
    }, 1000);
    return () => clearInterval(timer);
  }, [phase, deviceLost]);

  // ------------------------------------------------------------------ screens
  if (phase === 'loading') {
    return <Shell><div className="flex justify-center py-12"><Loader2 size={28} className="animate-spin text-[#c5a880]" aria-label="Loading" /></div></Shell>;
  }
  if (phase === 'invalid') {
    return <Shell><Notice icon={AlertCircle} title="Link not valid">This interview link is not valid. Please open the latest link we sent you on WhatsApp or by email.</Notice></Shell>;
  }
  if (phase === 'offline') {
    return (
      <Shell>
        <Notice icon={AlertCircle} title="Could not load">Please check your internet connection.</Notice>
        <Button onClick={load} className="mt-4"><RefreshCw size={16} /> Try again</Button>
      </Shell>
    );
  }
  if (phase === 'expired') {
    return <Shell><LinkRequest title="This link has expired" intro="The time to complete this interview has passed." status={info.linkRequest} onRequest={(reason) => send('/request-link', { reason })} /></Shell>;
  }
  if (phase === 'used') {
    return <Shell><LinkRequest title="This link has already been used" intro="An interview link can be started only once." status={info.linkRequest} onRequest={(reason) => send('/request-link', { reason })} /></Shell>;
  }
  if (phase === 'done') {
    return (
      <Shell>
        <Notice icon={CheckCircle2} tone="text-emerald-600" title={T('Interview complete', 'ഇന്റർവ്യൂ പൂർത്തിയായി')}>
          {T(`Thank you. Your answers for ${info?.jobTitle} have been received. Our team will review them and contact you. You can close this page.`, `നന്ദി. ${info?.jobTitle} ജോലിക്കുള്ള നിങ്ങളുടെ ഉത്തരങ്ങൾ കിട്ടി. ഞങ്ങളുടെ ടീം അവ നോക്കിയ ശേഷം നിങ്ങളെ ബന്ധപ്പെടും. ഈ പേജ് ഇനി അടയ്ക്കാം.`)}
        </Notice>
      </Shell>
    );
  }

  if (phase === 'language') {
    return (
      <Shell>
        <Card>
          <h2 className="text-xl font-semibold text-center">Choose your language<span lang="ml" className="block mt-1">ഭാഷ തിരഞ്ഞെടുക്കുക</span></h2>
          <div className="grid gap-3 mt-6">
            {[['en', 'English', 'Questions in English'], ['ml', 'മലയാളം', 'ചോദ്യങ്ങൾ മലയാളത്തിൽ']].map(([value, label, hint]) => (
              <button key={value} type="button" lang={value} onClick={() => { setLanguage(value); setPhase('welcome'); }}
                className="min-h-20 px-4 py-3 border-2 border-[#8a6d3f] hover:bg-[#8a6d3f]/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7a5f35]">
                <span className="block text-xl font-semibold">{label}</span>
                <span className="block text-sm mt-0.5">{hint}</span>
              </button>
            ))}
          </div>
        </Card>
      </Shell>
    );
  }

  if (phase === 'welcome') {
    const minutes = Math.ceil(info.totalSeconds / 60) + 2;
    const deadline = new Date(info.expiresAt).toLocaleString(T([], 'ml'), { dateStyle: 'medium', timeStyle: 'short' });
    return (
      <Shell>
        <Card>
          <h2 className="text-xl font-semibold">{T('Hello', 'നമസ്കാരം')}</h2>
          <p className="text-sm leading-relaxed mt-2">
            {T('This is your video interview for ', 'ഇത് നിങ്ങളുടെ വീഡിയോ ഇന്റർവ്യൂ ആണ്. ജോലി: ')}<strong>{info.jobTitle}</strong>.{' '}
            {T(`It takes about ${minutes} minutes. Please finish it by ${deadline}.`, `ഏകദേശം ${minutes} മിനിറ്റ് എടുക്കും. ${deadline}-ന് മുമ്പ് പൂർത്തിയാക്കുക.`)}
          </p>
          {info.language === 'choice' && (
            <button type="button" onClick={() => setPhase('language')} className="min-h-11 text-sm font-semibold underline underline-offset-4">{T('Change language · ഭാഷ മാറ്റുക', 'ഭാഷ മാറ്റുക · Change language')}</button>
          )}
          <ul className="text-sm leading-relaxed mt-3 space-y-3">
            {info.interviewer && <Rule icon={Volume2}>{T('An AI interviewer asks the questions. No person is watching live. You can answer in Malayalam or English.', 'AI ആണ് ചോദ്യങ്ങൾ ചോദിക്കുന്നത്. ആരും ലൈവ് ആയി കാണുന്നില്ല. മലയാളത്തിലോ ഇംഗ്ലീഷിലോ ഉത്തരം പറയാം.')}</Rule>}
            <Rule icon={Video}>{T(`${info.questionCount} questions, shown one at a time. Answer by speaking to the camera.`, `${info.questionCount} ചോദ്യങ്ങൾ, ഓരോന്നായി കാണിക്കും. ക്യാമറ നോക്കി സംസാരിച്ച് ഉത്തരം പറയുക.`)}</Rule>
            <Rule icon={Clock}>
              {info.prepSeconds > 0 && T(`You get ${info.prepSeconds} seconds to read each question. A countdown shows when recording starts. `, `ഓരോ ചോദ്യവും വായിക്കാൻ ${info.prepSeconds} സെക്കൻഡ് കിട്ടും. റെക്കോർഡിങ് തുടങ്ങുന്നതിന് മുമ്പ് കൗണ്ട്ഡൗൺ കാണിക്കും. `)}
              {T(`Recording starts by itself, for up to ${info.answerSeconds} seconds. Each question can be answered once.`, `റെക്കോർഡിങ് തനിയെ തുടങ്ങും, പരമാവധി ${info.answerSeconds} സെക്കൻഡ്. ഓരോ ചോദ്യത്തിനും ഒരു തവണ മാത്രം ഉത്തരം പറയാം.`)}
            </Rule>
            <Rule icon={Mic}>{T('Turn on Do Not Disturb if you can. If a call interrupts an answer, you will get a different question.', 'കഴിയുമെങ്കിൽ ഫോണിൽ Do Not Disturb ഓണാക്കുക. ഉത്തരം പറയുമ്പോൾ കോൾ വന്നാൽ വേറൊരു ചോദ്യം കിട്ടും.')}</Rule>
            <Rule icon={AlertCircle}><strong>{T('This link can be started only once.', 'ഈ ലിങ്ക് ഒരു തവണ മാത്രമേ തുടങ്ങാൻ കഴിയൂ.')}</strong> {T('After you start, do not close or refresh this page.', 'തുടങ്ങിയ ശേഷം ഈ പേജ് അടയ്ക്കുകയോ റീഫ്രഷ് ചെയ്യുകയോ ചെയ്യരുത്.')}</Rule>
            <Rule icon={Eye}>{T('Stay on this page, and be alone in a quiet, bright place. It is fine to look around while you think.', 'ഈ പേജിൽ തന്നെ തുടരുക. നല്ല വെളിച്ചമുള്ള, ശാന്തമായ സ്ഥലത്ത് തനിച്ചിരിക്കുക. ആലോചിക്കുമ്പോൾ ചുറ്റും നോക്കുന്നതിൽ കുഴപ്പമില്ല.')}</Rule>
          </ul>
          <div className="mt-6 p-4 border luxury-border-thin text-[13px] leading-relaxed">
            <p className="flex items-center gap-2 font-semibold"><ShieldCheck size={16} className="text-[#8a6d3f] dark:text-[#c5a880]" /> {T('What we record', 'ഞങ്ങൾ റെക്കോർഡ് ചെയ്യുന്നത്')}</p>
            <p className="mt-2">
              {T('Your video and voice are recorded and shared with our hiring team. AI turns your answers into text and suggests a score. During the interview, your browser checks whether you leave the page, look away, or have someone with you. That check runs on your own device and only notes such as “looked away for 5 seconds” are sent to us.',
                'നിങ്ങളുടെ വീഡിയോയും ശബ്ദവും റെക്കോർഡ് ചെയ്ത് ഞങ്ങളുടെ റിക്രൂട്ട്മെന്റ് ടീമിന് നൽകും. AI നിങ്ങളുടെ ഉത്തരങ്ങൾ എഴുത്താക്കി മാറ്റുകയും ഒരു സ്കോർ നിർദ്ദേശിക്കുകയും ചെയ്യും. ഇന്റർവ്യൂവിനിടെ നിങ്ങൾ പേജ് വിട്ടുപോകുന്നുണ്ടോ, മറ്റെവിടെയെങ്കിലും നോക്കുന്നുണ്ടോ, കൂടെ ആരെങ്കിലും ഉണ്ടോ എന്ന് ബ്രൗസർ പരിശോധിക്കും. ഈ പരിശോധന നിങ്ങളുടെ ഫോണിൽ തന്നെയാണ് നടക്കുന്നത്. “5 സെക്കൻഡ് മാറി നോക്കി” എന്നതുപോലുള്ള കുറിപ്പുകൾ മാത്രമേ ഞങ്ങൾക്ക് അയക്കൂ.')}
              {info.checksRecording && T(' AI also checks the recording for other voices, a phone or notes, and reading aloud.', ' റെക്കോർഡിങ്ങിൽ മറ്റാരുടെയെങ്കിലും ശബ്ദം, ഫോൺ, കുറിപ്പുകൾ, നോക്കി വായിക്കൽ എന്നിവ ഉണ്ടോ എന്നും AI പരിശോധിക്കും.')}
              {T(' A person reviews the result.', ' അവസാനം ഒരു വ്യക്തി ഫലം പരിശോധിക്കും.')}
            </p>
            <label className="flex items-start gap-3 mt-4 cursor-pointer">
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-[#8a6d3f]" />
              <span>{T('I agree to be recorded and assessed in this way for my job application.', 'എന്റെ ജോലി അപേക്ഷയ്ക്കായി ഈ രീതിയിൽ റെക്കോർഡ് ചെയ്യാനും വിലയിരുത്താനും ഞാൻ സമ്മതിക്കുന്നു.')}</span>
            </label>
          </div>
          <Button onClick={() => setPhase('check')} disabled={!consent} className="mt-6">{T('Continue', 'തുടരുക')}</Button>
        </Card>
      </Shell>
    );
  }

  if (phase === 'check') {
    if (!canRecord()) {
      return (
        <Shell><Notice icon={AlertCircle} title={T('Open this in Chrome or Safari', 'ഇത് Chrome-ലോ Safari-യിലോ തുറക്കുക')}>{T('This browser cannot record video. Copy your interview link and open it in Chrome or Safari.', 'ഈ ബ്രൗസറിൽ വീഡിയോ റെക്കോർഡ് ചെയ്യാൻ കഴിയില്ല. ഇന്റർവ്യൂ ലിങ്ക് കോപ്പി ചെയ്ത് Chrome-ലോ Safari-യിലോ തുറക്കുക.')}</Notice></Shell>
      );
    }
    const faceOk = tracking === 'ok' || tracking === 'unavailable';
    return (
      <Shell>
        <Card>
          <h2 className="text-xl font-semibold">{T('Check your camera and microphone', 'ക്യാമറയും മൈക്കും പരിശോധിക്കാം')}</h2>
          {swapped === index && (
            <p role="status" className="text-sm leading-relaxed mt-3 p-3 border luxury-border-thin">
              <strong>{T('Your answer was interrupted, perhaps by a call.', 'നിങ്ങളുടെ ഉത്തരം ഇടയ്ക്ക് മുറിഞ്ഞു, ഒരു കോൾ വന്നതാകാം.')}</strong> {T('That question is dropped and will not count. When you are ready, turn on your camera and microphone to get a different question. There is no hurry.', 'ആ ചോദ്യം ഒഴിവാക്കി, അത് കണക്കാക്കില്ല. തയ്യാറാകുമ്പോൾ ക്യാമറയും മൈക്കും ഓണാക്കുക, വേറൊരു ചോദ്യം കിട്ടും. തിരക്കില്ല.')}
            </p>
          )}
          {index > 0 && <p className="text-sm mt-2">{T(`You will continue from question ${index + 1} of ${info.questionCount}.`, `${info.questionCount}-ൽ ${index + 1}-ാമത്തെ ചോദ്യം മുതൽ തുടരാം.`)}</p>}
          {camera === 'on' ? (
            <>
              <Preview attach={attachVideo} held={heldRef} className="mt-5 aspect-[4/3]" />
              <ul className="mt-4 space-y-2 text-sm" aria-live="polite">
                <CheckRow ok={faceOk}>
                  {{
                    loading: T('Getting ready…', 'തയ്യാറാകുന്നു…'),
                    no_face: T('We cannot see your face. Move into the light and face the camera.', 'നിങ്ങളുടെ മുഖം കാണുന്നില്ല. വെളിച്ചത്തിലേക്ക് മാറി ക്യാമറ നോക്കുക.'),
                    multiple_faces: T('Please make sure you are alone.', 'നിങ്ങൾ തനിച്ചാണെന്ന് ഉറപ്പാക്കുക.'),
                    unavailable: T('Camera is working', 'ക്യാമറ പ്രവർത്തിക്കുന്നു'),
                  }[tracking] || T('We can see your face. Look straight at the screen.', 'നിങ്ങളുടെ മുഖം കാണുന്നുണ്ട്. സ്ക്രീനിലേക്ക് നേരെ നോക്കുക.')}
                </CheckRow>
                <CheckRow ok={heard}>{heard ? T('Microphone is working', 'മൈക്ക് പ്രവർത്തിക്കുന്നു') : T('Say “hello” to test your microphone', 'മൈക്ക് പരിശോധിക്കാൻ “ഹലോ” എന്ന് പറയുക')}</CheckRow>
              </ul>
              <Button onClick={begin} disabled={busy || !((heard && faceOk) || waited)} className="mt-6">
                {busy && <Loader2 size={16} className="animate-spin" />} {index > 0 || swapped === 0 ? T('Continue interview', 'ഇന്റർവ്യൂ തുടരുക') : T('Start interview', 'ഇന്റർവ്യൂ തുടങ്ങുക')}
              </Button>
              <p className="text-[13px] text-center mt-3">{T('After you start, do not close or refresh this page.', 'തുടങ്ങിയ ശേഷം ഈ പേജ് അടയ്ക്കുകയോ റീഫ്രഷ് ചെയ്യുകയോ ചെയ്യരുത്.')}</p>
            </>
          ) : (
            <>
              <p className="text-sm leading-relaxed mt-2">{T('Your browser will ask for permission. Please choose Allow.', 'ബ്രൗസർ അനുമതി ചോദിക്കും. Allow തിരഞ്ഞെടുക്കുക.')}</p>
              <Button onClick={startCamera} disabled={camera === 'starting'} className="mt-6">
                {camera === 'starting' ? <Loader2 size={16} className="animate-spin" /> : <Video size={16} />} {T('Turn on camera and microphone', 'ക്യാമറയും മൈക്കും ഓണാക്കുക')}
              </Button>
            </>
          )}
          <ErrorText>{error}</ErrorText>
        </Card>
      </Shell>
    );
  }

  if (phase === 'ready') {
    return (
      <Shell>
        <Card>
          <Step index={index} count={info.questionCount} T={T} />
          <h2 className="text-xl font-semibold mt-3">{swapped === index ? T('Ready for the new question?', 'പുതിയ ചോദ്യത്തിന് തയ്യാറാണോ?') : index === 0 ? T('Ready for the first question?', 'ആദ്യത്തെ ചോദ്യത്തിന് തയ്യാറാണോ?') : T('Answer saved. Ready for the next one?', 'ഉത്തരം സേവ് ആയി. അടുത്തതിന് തയ്യാറാണോ?')}</h2>
          <p className="text-sm leading-relaxed mt-2">
            {T('The time starts when you press the button.', 'ബട്ടൺ അമർത്തുമ്പോൾ സമയം തുടങ്ങും.')}{' '}
            {info.prepSeconds ? T(`You will have ${info.prepSeconds} seconds to read, then recording starts by itself.`, `വായിക്കാൻ ${info.prepSeconds} സെക്കൻഡ് കിട്ടും. പിന്നെ റെക്കോർഡിങ് തനിയെ തുടങ്ങും.`) : T('Recording starts straight away.', 'റെക്കോർഡിങ് ഉടനെ തുടങ്ങും.')}
          </p>
          <Button onClick={showQuestion} disabled={busy} className="mt-6">{busy && <Loader2 size={16} className="animate-spin" />} {busy ? T('Preparing your question…', 'ചോദ്യം തയ്യാറാക്കുന്നു…') : T(`Show question ${index + 1}`, `ചോദ്യം ${index + 1} കാണിക്കുക`)}</Button>
          <ErrorText>{error}</ErrorText>
        </Card>
      </Shell>
    );
  }

  if (phase === 'replacing' || phase === 'replaceError') {
    return (
      <Shell>
        <Card>
          <Step index={index} count={info.questionCount} T={T} />
          <h2 role="status" className="text-xl font-semibold mt-3">{T('Your answer was interrupted', 'നിങ്ങളുടെ ഉത്തരം ഇടയ്ക്ക് മുറിഞ്ഞു')}</h2>
          <p className="text-sm leading-relaxed mt-2">{phase === 'replacing' ? T('Getting a different question for you…', 'വേറൊരു ചോദ്യം എടുക്കുന്നു…') : T('We could not get a different question. Check your connection and try again. Please keep this page open.', 'വേറൊരു ചോദ്യം എടുക്കാൻ കഴിഞ്ഞില്ല. ഇന്റർനെറ്റ് കണക്ഷൻ നോക്കി വീണ്ടും ശ്രമിക്കുക. ഈ പേജ് അടയ്ക്കരുത്.')}</p>
          {phase === 'replaceError' && <Button onClick={replace} className="mt-6"><RefreshCw size={16} /> {T('Try again', 'വീണ്ടും ശ്രമിക്കുക')}</Button>}
        </Card>
      </Shell>
    );
  }

  if (phase === 'saving' || phase === 'saveError') {
    return (
      <Shell>
        <Card>
          <Step index={index} count={info.questionCount} T={T} />
          {phase === 'saving' ? (
            <div role="status">
              <h2 className="text-xl font-semibold mt-3">{T('Saving your answer…', 'ഉത്തരം സേവ് ചെയ്യുന്നു…')}</h2>
              <p className="text-sm mt-2">{T('Please keep this page open.', 'ഈ പേജ് അടയ്ക്കരുത്.')}</p>
              <div className="h-1.5 bg-black/10 dark:bg-white/10 mt-5"><div className="h-full bg-[#8a6d3f] transition-all" style={{ width: `${progress}%` }} /></div>
            </div>
          ) : (
            <>
              <h2 className="text-xl font-semibold mt-3">{T('Your answer is not saved yet', 'ഉത്തരം ഇതുവരെ സേവ് ആയിട്ടില്ല')}</h2>
              <ErrorText>{error}</ErrorText>
              <Button onClick={save} className="mt-6"><RefreshCw size={16} /> {T('Try again', 'വീണ്ടും ശ്രമിക്കുക')}</Button>
            </>
          )}
        </Card>
      </Shell>
    );
  }

  const recording = phase === 'recording';
  const warning = recording && {
    no_face: T('We cannot see your face', 'നിങ്ങളുടെ മുഖം കാണുന്നില്ല'),
    multiple_faces: T('Someone else is in view', 'മറ്റൊരാൾ കൂടി കാണുന്നുണ്ട്'),
  }[tracking];
  return (
    <Shell wide guarded>
      <Step index={index} count={info.questionCount} T={T} />
      <h2 className="text-lg sm:text-2xl font-semibold leading-snug mt-4 select-none">{question}</h2>
      {/* Across the picture, where people are looking, so nobody misses that it is recording. */}
      <p role="timer" className={`mt-5 min-h-12 px-3 flex items-center justify-center gap-2.5 text-base sm:text-lg font-semibold tabular-nums text-white ${recording ? 'bg-rose-700' : 'bg-[#2a231c]'}`}>
        {recording && <span className="h-3 w-3 rounded-full bg-white animate-pulse" aria-hidden />}
        {!recording ? T('Recording starts in', 'റെക്കോർഡിങ് തുടങ്ങാൻ') : live ? T('Recording. Speak now', 'റെക്കോർഡ് ചെയ്യുന്നു. സംസാരിക്കാം') : T('Starting the recorder…', 'റെക്കോർഡിങ് തുടങ്ങുന്നു…')}
        {(!recording || live) && <span>{clock(left)}</span>}
      </p>
      {recording && again && (
        <p role="status" className="bg-amber-300 text-black text-sm font-semibold text-center px-3 py-2">{T('Your microphone stopped for a moment. Please start your answer again from the beginning.', 'നിങ്ങളുടെ മൈക്ക് ഒരു നിമിഷം നിന്നുപോയി. ദയവായി ഉത്തരം ആദ്യം മുതൽ പറയുക.')}</p>
      )}
      <div className="relative">
        {info.interviewer ? (
          <>
            <Interviewer speaking={speaking} listening={recording && live} labels={T(['AI interviewer', 'speaking', 'listening'], ['AI ഇന്റർവ്യൂവർ', 'സംസാരിക്കുന്നു', 'കേൾക്കുന്നു'])} />
            {/* Small, as in a video call: people can see they are in the picture without watching themselves. */}
            <div className="absolute right-3 bottom-3 w-[27%] max-w-36 border-2 border-white shadow-lg overflow-hidden"><Preview attach={attachVideo} held={heldRef} className="aspect-[3/4] sm:aspect-[4/3]" /></div>
          </>
        ) : <Preview attach={attachVideo} held={heldRef} className="aspect-[4/3] sm:aspect-video" />}
        {!recording && left > 0 && left <= COUNTDOWN_MS && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/35" aria-hidden="true">
            <span key={Math.ceil(left / 1000)} className="h-32 w-32 sm:h-40 sm:w-40 rounded-full bg-rose-700 border-4 border-white text-white text-7xl sm:text-8xl font-bold flex items-center justify-center tabular-nums shadow-2xl">{Math.ceil(left / 1000)}</span>
          </div>
        )}
        {warning && (
          <p role="status" className="absolute inset-x-0 top-0 bg-amber-300 text-black text-sm font-semibold text-center py-2">{warning}</p>
        )}
      </div>
      {voice && !recording && (
        <button type="button" onClick={() => playVoice(voice, setSpeaking)} disabled={speaking}
          className="mx-auto mt-3 min-h-11 px-4 flex items-center gap-2 text-sm font-semibold underline underline-offset-4 disabled:opacity-50">
          <Volume2 size={16} /> {speaking ? T('Reading the question…', 'ചോദ്യം വായിക്കുന്നു…') : T('Read again', 'വീണ്ടും വായിക്കുക')}
        </button>
      )}
      {recording && confirming && !finishing ? (
        <div role="group" aria-labelledby="confirm-finish" className="mt-5">
          <p id="confirm-finish" role="status" className="text-center font-semibold">
            {index + 1 < info.questionCount ? T('Finish this answer and go to the next question?', 'ഈ ഉത്തരം നിർത്തി അടുത്ത ചോദ്യത്തിലേക്ക് പോകട്ടെ?') : T('Finish this answer and end the interview?', 'ഈ ഉത്തരം നിർത്തി ഇന്റർവ്യൂ അവസാനിപ്പിക്കട്ടെ?')}
          </p>
          <p className="text-center text-sm mt-1">{T('You cannot record it again. We are still recording.', 'ഇത് വീണ്ടും റെക്കോർഡ് ചെയ്യാൻ കഴിയില്ല. ഇപ്പോഴും റെക്കോർഡ് ചെയ്യുന്നുണ്ട്.')}</p>
          {/* "Keep answering" takes the old button's place, so a double tap does not finish. */}
          <Button onClick={() => setConfirming(false)} className="mt-4"><Mic size={16} /> {T('Keep answering', 'ഉത്തരം തുടരുക')}</Button>
          <button type="button" onClick={() => recordingRef.current?.stop()}
            className="w-full min-h-12 mt-3 border border-current text-sm font-semibold flex items-center justify-center gap-2 focus-visible:outline-2 focus-visible:outline-offset-2">
            <Square size={14} fill="currentColor" /> {T('Yes, finish', 'അതെ, നിർത്തുക')}
          </button>
        </div>
      ) : recording ? (
        <Button onClick={() => setConfirming(true)} disabled={finishing || !live} className="mt-5">
          {finishing ? <Loader2 size={16} className="animate-spin" /> : <Square size={14} fill="currentColor" />} {finishing ? T('Finishing…', 'പൂർത്തിയാക്കുന്നു…') : T('Finish answer', 'ഉത്തരം പൂർത്തിയായി')}
        </Button>
      ) : (
        // A short countdown even then, so nobody is caught by surprise.
        <Button disabled={left <= 3000} onClick={() => { stopVoice(); timing.current.prepEnds = Math.min(timing.current.prepEnds, performance.now() + 3000); setLeft(timing.current.prepEnds - performance.now()); }} className="mt-5"><Mic size={16} /> {T('Start answering now', 'ഇപ്പോൾ ഉത്തരം പറയാം')}</Button>
      )}
    </Shell>
  );
};

const stopEvent = (e) => e.preventDefault();
// `guarded`: while a question is shown it cannot be copied.
const Shell = ({ children, wide, guarded }) => (
  <div {...(guarded ? { onCopy: stopEvent, onCut: stopEvent, onContextMenu: stopEvent } : {})} className="min-h-dvh bg-luxury-gradient text-[#1c1c1c] dark:text-[#f5efe9] font-luxury flex flex-col items-center justify-center px-4 py-6 sm:py-10">
    <main className={`w-full ${wide ? 'max-w-2xl' : 'max-w-lg'}`}>
      <p className="text-center text-xs font-semibold tracking-wide mb-5 text-[#8a6d3f] dark:text-[#c5a880]">Parakkat Jewels · Video interview</p>
      {children}
    </main>
  </div>
);
const Card = ({ children }) => <div className="bg-white/85 dark:bg-[#151210]/85 border luxury-border-thin p-5 sm:p-8">{children}</div>;
const Notice = ({ icon: Icon, tone = 'text-[#8a6d3f] dark:text-[#c5a880]', title, children }) => (
  <Card>
    <div className="text-center">
      <Icon className={`mx-auto mb-3 ${tone}`} size={34} />
      <h2 className="text-xl font-semibold">{title}</h2>
      <p className="text-sm leading-relaxed mt-2">{children}</p>
    </div>
  </Card>
);
// A used or expired link: ask the hiring team for a new one.
const LinkRequest = ({ title, intro, status, onRequest }) => {
  const [request, setRequest] = useState(status);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (request === 'pending') return <Notice icon={CheckCircle2} tone="text-emerald-600" title="Request sent">Our hiring team will review it. If they approve, you will receive a new link on WhatsApp or by email.</Notice>;
  if (request === 'rejected') return <Notice icon={AlertCircle} title={title}>Your request for a new link was not approved.</Notice>;
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onRequest(reason);
      setRequest('pending');
    } catch (err) {
      setError(messageOf(err, 'Could not send your request. Check your connection and try again.'));
    } finally { setBusy(false); }
  };
  return (
    <Card>
      <h2 className="text-xl font-semibold">{title}</h2>
      <p className="text-sm leading-relaxed mt-2">{intro} If something went wrong, you can ask our hiring team for a new link.</p>
      <form onSubmit={submit} className="mt-5">
        <label className="block text-sm font-semibold" htmlFor="reason">What happened?</label>
        <textarea id="reason" required maxLength={500} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: my phone switched off during question 2." className="w-full mt-2 p-3 text-base bg-transparent border luxury-border-thin focus:outline-2 focus:outline-[#7a5f35]" />
        <Button type="submit" disabled={busy || !reason.trim()} className="mt-4">{busy && <Loader2 size={16} className="animate-spin" />} Ask for a new link</Button>
      </form>
      <ErrorText>{error}</ErrorText>
    </Card>
  );
};
const Button = ({ className = '', ...props }) => (
  <button
    type="button"
    {...props}
    className={`w-full min-h-12 flex items-center justify-center gap-2 px-4 py-3 bg-[#7a5f35] text-white text-sm font-semibold hover:bg-[#69512c] transition disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7a5f35] ${className}`}
  />
);
const Rule = ({ icon: Icon, children }) => (
  <li className="flex gap-3"><Icon size={18} className="shrink-0 mt-0.5 text-[#8a6d3f] dark:text-[#c5a880]" /><span>{children}</span></li>
);
const CheckRow = ({ ok, children }) => (
  <li className="flex items-center gap-2.5">
    {ok ? <Check size={18} className="text-emerald-600 shrink-0" /> : <span className="h-2 w-2 mx-[5px] rounded-full bg-amber-500 shrink-0" />}
    <span>{children}</span>
  </li>
);
const Step = ({ index, count, T }) => <p className="text-sm font-semibold text-[#8a6d3f] dark:text-[#c5a880]">{T(`Question ${index + 1} of ${count}`, `ചോദ്യം ${index + 1} / ${count}`)}</p>;
const ErrorText = ({ children }) => (children ? <p role="alert" className="text-sm text-rose-700 dark:text-rose-400 mt-4 leading-relaxed">{children}</p> : null);
// Mirrored for the candidate, as in a mirror; the recording itself is not.
// A camera that starts or restarts is black for a moment, which looks like a fault:
// until its first picture arrives, the last good one (`held`) is shown.
const Preview = ({ attach, held, className }) => {
  const [running, setRunning] = useState(false);
  const videoRef = useRef(null);
  const [cover, setCover] = useState(held.current);
  const take = useCallback((el) => { videoRef.current = el; attach(el); }, [attach]);
  useEffect(() => {
    if (!running) return undefined;
    const canvas = document.createElement('canvas');
    const keep = () => {
      const video = videoRef.current;
      const track = video?.srcObject?.getVideoTracks()[0];
      if (!video?.videoWidth || track?.readyState !== 'live' || track.muted) return;
      canvas.width = 240;
      canvas.height = Math.round((240 * video.videoHeight) / video.videoWidth);
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      held.current = canvas.toDataURL('image/jpeg', 0.6);
    };
    keep();
    const timer = setInterval(keep, 1000);
    return () => clearInterval(timer);
  }, [running, held]);
  // The first pictures of a camera are dark too, so wait for a few.
  useEffect(() => {
    if (running) return undefined;
    const timer = setInterval(() => {
      const video = videoRef.current;
      if (video?.srcObject && video.readyState >= 2 && video.currentTime > 0.3) setRunning(true);
    }, 100);
    return () => clearInterval(timer);
  }, [running]);
  return (
    <div className={`relative overflow-hidden bg-[#2a231c] ${className}`}>
      <video ref={take} muted playsInline autoPlay onEmptied={() => { setCover(held.current); setRunning(false); }} className="absolute inset-0 h-full w-full object-cover -scale-x-100" aria-label="Your camera" />
      {!running && (
        <div className="absolute inset-0 bg-[#2a231c] flex items-center justify-center">
          {cover && <img src={cover} alt="" className="absolute inset-0 h-full w-full object-cover -scale-x-100" />}
          <Loader2 size={20} className="relative animate-spin text-white drop-shadow" aria-label="Starting your camera" />
        </div>
      )}
    </div>
  );
};

export default VideoInterview;
