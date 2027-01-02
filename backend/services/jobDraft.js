// A job written from the recruiter's own words, spoken or typed. Nothing is saved
// here: the result fills the job form, and a person checks it before posting.
const AIService = require('./aiService');
const InterviewAi = require('./interviewAi');
const { normalizeMustHaves } = require('../utils/mustHaves');

const refuse = (status, message) => Object.assign(new Error(message), { status });

// Recordings come from the browser's own recorder, in one of two containers.
function audioType(buffer) {
  if (buffer.length >= 1000 && buffer.readUInt32BE(0) === 0x1a45dfa3) return 'video/webm';
  if (buffer.length >= 1000 && buffer.toString('latin1', 4, 8) === 'ftyp') return 'video/mp4';
  return null;
}

async function transcribeBrief(settings, buffer) {
  const mime = audioType(buffer);
  if (!mime) throw refuse(400, 'This recording is empty or not supported. Please record again or type it.');
  if (!InterviewAi.transcriptionTarget(settings)) throw refuse(422, 'Voice needs an OpenAI or Gemini key in Settings. You can type it instead.');
  const text = await InterviewAi.transcribe(settings, { buffer, mime });
  if (!text) throw refuse(422, 'We could not hear any words. Please record again or type it.');
  return text;
}

async function draftJob(settings, brief, departments = []) {
  const raw = await AIService.completeJson(
    `You are an expert recruiter in India. The employer describes, in their own words, the person they need. They may speak Malayalam, English or a mix, and the text may come from speech-to-text. Write the job posting in clear, simple English. Return one JSON object:
{"title":"","department":"","location":"","employmentType":"Full-time","salaryRange":"","experience":"","numberOpenings":1,"requiredSkills":[""],"preferredSkills":[""],"description":"","mustHaves":[{"question":"","type":"yes","value":0}],"missing":[""],"leftOut":[""]}
- description: 120 to 250 words of plain text without markdown. Two or three sentences about the role and how it helps this business, then the lines "What you will do:" and "What we are looking for:", each followed by lines starting with "- ".
- You may add duties and skills that this job normally has. Never invent facts about the employer: salary, location, benefits, working hours, openings, company history. Leave an unknown field as an empty string.
- experience: as they said it, such as "2+ years" or "Freshers can apply". Empty if they did not say.
- department: ${departments.length ? `the best match from this list, copied exactly: ${departments.join(', ')}. Empty if none fits.` : 'a short name.'}
- employmentType: exactly one of Full-time, Part-time, Contract, Internship.
- requiredSkills: 3 to 8 short items that are really needed. preferredSkills: 0 to 5 items.
- mustHaves: 0 to 4 questions to ask every applicant, only for hard requirements the employer really stated. type "yes" = they must answer yes ("Can you work in Kochi?"); "max" = their number may not be above value ("What monthly salary do you expect, in rupees?"); "min" = their number must reach value ("How many years of sales experience do you have?"). Never about the leftOut matters.
- missing: short questions, at most 3, about other important things they did not say, such as working hours or who they report to. Not about location, salary or experience: the form asks for those itself.
- leftOut: anything they asked for that must not be in a job posting: age, gender, religion, caste, marital status, looks, health or similar. Name each in a few words and leave it out of every other field. Empty if there is none.`,
    `WHAT THE EMPLOYER SAID:\n${brief}`,
    InterviewAi.llmConfig(settings), { maxTokens: 4000 }
  );
  const list = (v) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).slice(0, 5) : []);
  const job = AIService.normalizeExtractedJob(raw);
  if (!job.title || !job.description) throw refuse(422, 'There is not enough detail yet. Say what the job is and what the person will do.');
  if (!String(raw.experience || '').trim()) job.experience = '';
  return { job, mustHaves: normalizeMustHaves(raw.mustHaves), missing: list(raw.missing), leftOut: list(raw.leftOut) };
}

module.exports = { audioType, transcribeBrief, draftJob };
