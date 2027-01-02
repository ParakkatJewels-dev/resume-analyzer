// The AI interviewer's voice, made by Gemini text-to-speech in English or Malayalam.
// The audio is sent straight to the page and never stored. The question is always
// on screen too, so when no voice can be made the interview carries on without it.
const AIService = require('./aiService');
const AiBudget = require('./aiBudget');

const MODEL = () => process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-tts'; // the one meant for difficult pronunciation
const VOICE = () => process.env.GEMINI_TTS_VOICE || 'Sulafat';
const MAX_BASE64 = 3000000; // about 45 seconds; the host refuses replies over 4.5 MB

const LINES = {
  en: { first: 'Hello, and welcome. Let us begin.', next: 'Thank you. Here is the next question.', last: 'Thank you. This is the last question.', replaced: 'No problem. Here is a different question.' },
  ml: { first: 'നമസ്കാരം. നമുക്ക് തുടങ്ങാം.', next: 'നന്ദി. അടുത്ത ചോദ്യം.', last: 'നന്ദി. ഇത് അവസാനത്തെ ചോദ്യമാണ്.', replaced: 'സാരമില്ല. വേറൊരു ചോദ്യം ചോദിക്കാം.' },
};
const SAMPLES = { en: 'A customer says the price is too high. What do you say?', ml: 'വില കൂടുതലാണെന്ന് ഒരു കസ്റ്റമർ പറയുന്നു. നിങ്ങൾ എന്ത് മറുപടി പറയും?' };

const keyFor = (settings) => [settings.transcriptionApiKey, settings.aiApiKey].find((key) => AIService.detectProvider(key) === 'gemini');

// Returns { mime, data } with base64 audio. Throws when it cannot.
async function speak(settings, text) {
  const apiKey = keyFor(settings);
  if (!apiKey) throw Object.assign(new Error('The interviewer voice needs a Gemini key in Settings.'), { status: 422 });
  const model = MODEL();
  let data;
  try {
    ({ data } = await AiBudget.post(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        // <...> and |...| are commands to this model, not words.
        contents: [{ role: 'user', parts: [{ text: text.replace(/[<>|]/g, ' '), speech_metadata: { style: 'warm, clear and unhurried' } }] }],
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: VOICE() } } },
      },
      { headers: { 'x-goog-api-key': AIService.cleanKey(apiKey) }, timeout: 12000 }
    ));
  } catch (err) {
    throw err.response ? AIService.providerError(err, 'gemini', model) : err;
  }
  const audio = (data.candidates?.[0]?.content?.parts || []).map((p) => p.inlineData).find((d) => d?.data);
  const mime = String(audio?.mimeType || '').split(';')[0];
  if (!/^audio\/(x-)?wav$/.test(mime) || audio.data.length > MAX_BASE64) throw new Error('The voice reply was not usable.');
  return { mime: 'audio/wav', data: audio.data };
}

// A question with a short spoken lead-in, as a person would ask it.
function questionLine(row, index, language) {
  const lines = LINES[language];
  const replaced = (row.config.replaced || []).some((r) => r.index === index);
  const lead = replaced ? lines.replaced : index === 0 ? lines.first : index === row.questions.length - 1 ? lines.last : lines.next;
  const text = (language === 'ml' && row.config.translations?.[index]) || row.questions[index];
  return `${lead} ${text}`;
}

module.exports = { speak, questionLine, sample: (settings, language) => speak(settings, SAMPLES[language] || SAMPLES.en) };
