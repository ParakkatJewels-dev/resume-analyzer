// Settle with `promise`, or reject after `ms`. The underlying work is not
// cancelled, so callers must make sure a late result can do no harm.
function withTimeout(promise, ms, message) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), Math.max(0, ms));
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

module.exports = withTimeout;
