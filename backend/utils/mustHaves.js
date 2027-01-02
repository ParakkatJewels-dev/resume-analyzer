// Questions with a required answer, such as "Can you work in Kochi?" or a salary
// limit. Asked before the interview. Someone who does not match is never rejected:
// they are only not invited automatically, and a recruiter decides.
const MAX = 8;
const TYPES = ['yes', 'max', 'min']; // must say yes | a number up to | a number from

const toNumber = (value) => {
  const text = String(value ?? '').replace(/[,\s₹]/g, '');
  return /^\d{1,9}(\.\d{1,2})?$/.test(text) ? Number(text) : null;
};

const normalizeMustHaves = (raw) => (Array.isArray(raw) ? raw : []).map((m) => ({
  question: String(m?.question || '').trim().slice(0, 300),
  type: TYPES.includes(m?.type) ? m.type : 'yes',
  value: toNumber(m?.value) ?? 0,
})).filter((m) => m.question).slice(0, MAX);

// What an applicant may see: never the answer we are looking for.
const publicMustHaves = (list) => (list || []).map(({ question, type }) => ({ question, type: type === 'yes' ? 'yes' : 'number' }));

// Check the answers, sent in the same order with their questions. Returns null
// when one is missing or unreadable, so the applicant can be asked to complete it.
function checkMustHaves(list, raw) {
  let given = raw;
  if (typeof raw === 'string') { try { given = JSON.parse(raw); } catch { given = []; } }
  const answers = new Map((Array.isArray(given) ? given : []).map((a) => [String(a?.question), a?.answer]));
  const out = [];
  for (const { question, type, value } of list || []) {
    const answer = answers.get(question);
    if (type === 'yes') {
      if (!['Yes', 'No'].includes(answer)) return null;
      out.push({ question, answer, mustHave: true, met: answer === 'Yes' });
    } else {
      const number = toNumber(answer);
      if (number === null) return null;
      out.push({ question, answer: String(number), mustHave: true, met: type === 'max' ? number <= value : number >= value });
    }
  }
  return out;
}

const missesMustHave = (screeningAnswers) => (screeningAnswers || []).some((a) => a.mustHave === true && a.met === false);

// Everything the job asks now has been answered and matches. A CV sent in the chat
// arrives without answers, so that person waits for a recruiter too.
const meetsAll = (list, screeningAnswers) => (list || []).every(({ question }) => (
  (screeningAnswers || []).some((a) => a.mustHave === true && a.question === question && a.met === true)));

module.exports = { normalizeMustHaves, publicMustHaves, checkMustHaves, missesMustHave, meetsAll };
