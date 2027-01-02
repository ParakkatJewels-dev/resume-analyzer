// The AI interviewer's voice: the one built into the phone or computer. It is free
// and sends nothing anywhere. Not every device has a Malayalam voice; the question
// is always on screen as text, so the interview never depends on it.
const synth = typeof window === 'undefined' ? null : window.speechSynthesis;
synth?.getVoices(); // some browsers only start loading their voices when asked

const voiceFor = (language) => {
  const voices = (synth?.getVoices() || []).filter((v) => v.lang.toLowerCase().startsWith(language));
  return voices.find((v) => /[-_]in$/i.test(v.lang)) || voices[0] || null;
};

export const canSpeak = (language) => Boolean(voiceFor(language));

// Phones allow speech only after a tap, so this is called from one.
export const unlockVoice = () => { try { synth?.speak(new SpeechSynthesisUtterance('')); } catch { /* text only */ } };

export const stopVoice = () => { try { synth?.cancel(); } catch { /* text only */ } };

export function speak(text, language, onChange) {
  const voice = voiceFor(language);
  if (!voice) return;
  stopVoice();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  utterance.rate = 0.9;
  utterance.onstart = () => onChange(true);
  utterance.onend = () => onChange(false);
  utterance.onerror = () => onChange(false);
  synth.speak(utterance);
}
