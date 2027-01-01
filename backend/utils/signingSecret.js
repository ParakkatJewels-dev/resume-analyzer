// The one place that hands out JWT_SECRET. Sign-ins, interview links and quiz
// tickets all depend on it, so a missing or example value stops the work instead
// of producing something anyone could forge.
const PLACEHOLDER_WORDS = /change.?me|secret|password|placeholder|example|default|your[-_ ]/i;

// Returns what is wrong, or ''. Never includes the value itself.
function weakness(value) {
  const v = String(value || '');
  if (!v) return 'is missing';
  if (v.length < 32) return 'is too short (under 32 characters)';
  if (PLACEHOLDER_WORDS.test(v)) return 'contains words from an example value';
  if (new Set(v).size < 10) return 'is too repetitive';
  return '';
}

function signingSecret() {
  const problem = weakness(process.env.JWT_SECRET);
  if (problem) throw new Error(`JWT_SECRET ${problem}.`);
  return process.env.JWT_SECRET;
}

module.exports = { signingSecret, weakness };
