// Interview integrity signals. Everything here runs in the candidate's browser:
// the camera picture is analysed on the device and only short events ("looked
// away for 3 s") are sent to the server. They are hints for a human reviewer.
//
// Eye tracking needs a model download and some CPU. If either fails, the
// interview carries on and a single `tracking_unavailable` event is recorded.
// (By file path: the package does not list its wasm files in `exports`.)
import wasmLoaderPath from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url';
import wasmBinaryPath from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url';

const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const SAMPLE_MS = 250;
const FLUSH_MS = 10000;

// How far (degrees) from the calibrated "looking at the screen" direction counts
// as away. Generous on purpose: webcam gaze is approximate, and few people can
// keep looking at a camera while they think and talk.
const AWAY_X = 35;
const AWAY_Y = 30;
// A state must last this long before it becomes an event.
const MIN_MS = { looking_away: 4000, no_face: 2000, multiple_faces: 1000, tab_hidden: 0, window_blur: 700 };

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const degrees = (radians) => (radians * 180) / Math.PI;

// Head rotation plus eye rotation, as one direction. +x = the person's left, +y = down.
export function gazeFrom(result) {
  const m = result.facialTransformationMatrixes[0].data; // column-major 4x4
  const yaw = degrees(Math.atan2(-m[2], Math.hypot(m[0], m[1])));
  const pitch = degrees(Math.atan2(m[6], m[10]));
  const eyes = Object.fromEntries(result.faceBlendshapes[0].categories.map((c) => [c.categoryName, c.score]));
  const eyeX = (eyes.eyeLookOutLeft + eyes.eyeLookInRight - eyes.eyeLookInLeft - eyes.eyeLookOutRight) / 2;
  const eyeY = (eyes.eyeLookDownLeft + eyes.eyeLookDownRight - eyes.eyeLookUpLeft - eyes.eyeLookUpRight) / 2;
  return { x: yaw + eyeX * 30, y: pitch + eyeY * 25 };
}

export class Proctor {
  // send(events) → Promise; onStatus('loading'|'ok'|'no_face'|'multiple_faces'|'looking_away'|'unavailable')
  constructor({ send, onStatus }) {
    this.send = send;
    this.onStatus = onStatus;
    this.queue = [];
    this.open = {};       // event type → time it began
    this.recent = [];     // latest gaze samples, for calibration
    this.question = null; // null = not watching
    this.recording = false;
    this.status = 'loading';
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
    document.addEventListener('visibilitychange', this.onFocusChange);
    window.addEventListener('blur', this.onFocusChange);
    window.addEventListener('focus', this.onFocusChange);
    this.flushTimer = setInterval(() => this.flush(), FLUSH_MS);
  }

  async start(video) {
    this.video = video;
    if (this.landmarker || this.loading) return;
    this.loading = true;
    try {
      const { FaceLandmarker } = await import('@mediapipe/tasks-vision');
      const landmarker = await FaceLandmarker.createFromOptions({ wasmLoaderPath, wasmBinaryPath }, {
        baseOptions: { modelAssetPath: MODEL_URL },
        runningMode: 'VIDEO',
        numFaces: 2,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
      });
      if (this.destroyed) { landmarker.close(); return; }
      this.landmarker = landmarker;
      this.sample();
    } catch (err) {
      this.trackingFailed(err);
    }
  }

  trackingFailed(err) {
    console.warn('Eye tracking is unavailable:', err);
    this.landmarker = null;
    this.failed = true;
    this.setStatus('unavailable');
    if (this.question !== null) this.reportUnavailable();
  }

  reportUnavailable() {
    if (this.reportedUnavailable) return;
    this.reportedUnavailable = true;
    this.add('tracking_unavailable', 0);
  }

  setStatus(status) {
    if (status === this.status || this.destroyed) return;
    this.status = status;
    this.onStatus(status);
  }

  sample = () => {
    if (this.destroyed || !this.landmarker) return;
    const began = performance.now();
    if (!document.hidden && this.video?.readyState >= 2 && !this.video.paused) {
      try {
        this.read(this.landmarker.detectForVideo(this.video, began));
      } catch (err) {
        this.trackingFailed(err);
        return;
      }
    }
    // Slow phones sample less often instead of freezing the page.
    this.timer = setTimeout(this.sample, Math.max(SAMPLE_MS, (performance.now() - began) * 3));
  };

  read(result) {
    const faces = result.faceLandmarks.length;
    let status = faces === 0 ? 'no_face' : faces > 1 ? 'multiple_faces' : 'ok';
    if (faces === 1) {
      const gaze = gazeFrom(result);
      if (this.baseline) {
        if (Math.abs(gaze.x - this.baseline.x) > AWAY_X || Math.abs(gaze.y - this.baseline.y) > AWAY_Y) status = 'looking_away';
      } else {
        this.recent = [...this.recent, gaze].slice(-12);
      }
    }
    if (this.recording) {
      for (const type of ['no_face', 'multiple_faces', 'looking_away']) {
        if (type === status) this.begin(type);
        else this.finish(type);
      }
    }
    this.setStatus(status);
  }

  // Take the current head and eye position as "looking at the screen".
  calibrate() {
    if (this.recent.length) {
      this.baseline = { x: median(this.recent.map((g) => g.x)), y: median(this.recent.map((g) => g.y)) };
    }
  }

  // Leaving the page is watched for the whole question; the face only while recording.
  watch(question) {
    this.question = question;
    this.recordingStart = null; // the moment the current recording began
    if (this.failed) this.reportUnavailable();
    this.onFocusChange();
  }

  setRecording(recording) {
    if (recording && !this.baseline) this.calibrate();
    this.recording = recording;
    if (recording) this.recordingStart = performance.now();
    if (!recording) ['no_face', 'multiple_faces', 'looking_away'].forEach((type) => this.finish(type));
  }

  async stop() {
    this.setRecording(false);
    this.finish('tab_hidden');
    this.finish('window_blur');
    this.question = null;
    await this.flush();
  }

  // Switching tabs fires both `blur` and `visibilitychange`: count it once.
  onFocusChange = () => {
    if (this.question === null) return;
    if (document.hidden) {
      this.open.tab_hidden ??= this.open.window_blur ?? performance.now();
      delete this.open.window_blur;
    } else if (document.hasFocus()) {
      this.finish('tab_hidden');
      this.finish('window_blur');
    } else if (!this.open.tab_hidden) {
      this.begin('window_blur');
    }
  };

  begin(type) { this.open[type] ??= performance.now(); }

  finish(type) {
    const began = this.open[type];
    if (began === undefined) return;
    delete this.open[type];
    const duration = performance.now() - began;
    if (duration >= MIN_MS[type]) this.add(type, duration, began);
  }

  onFullscreenChange = () => {
    if (this.question !== null && !document.fullscreenElement) this.add('left_fullscreen', 0);
  };

  // `began`: when it started. Something that began before the recording did is
  // marked at its first moment.
  add(type, durationMs, began = performance.now()) {
    if (this.question === null) return;
    this.queue.push({ type, question: this.question, durationMs: Math.round(durationMs), atMs: this.recordingStart === null ? null : Math.max(0, Math.round(began - this.recordingStart)) });
  }

  async flush() {
    if (!this.queue.length || this.sending) return;
    const batch = this.queue.slice(0, 50);
    this.sending = true;
    try {
      await this.send(batch);
      this.queue.splice(0, batch.length);
    } catch { /* kept in the queue for the next flush */ } finally {
      this.sending = false;
    }
  }

  destroy() {
    this.destroyed = true;
    clearTimeout(this.timer);
    clearInterval(this.flushTimer);
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    document.removeEventListener('visibilitychange', this.onFocusChange);
    window.removeEventListener('blur', this.onFocusChange);
    window.removeEventListener('focus', this.onFocusChange);
    this.landmarker?.close();
    this.landmarker = null;
  }
}
