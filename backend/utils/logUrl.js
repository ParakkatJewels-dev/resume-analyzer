// A request address that is safe to write to the log. Interview and upload links
// are credentials, and everything after "?" can hold search text, names or passwords
// (Meta sends the webhook verify token there).
module.exports = (url) => String(url || '').split('?')[0].replace(/(\/public\/(?:interview|lead|reply)\/)[^/]+/, '$1[link]');
