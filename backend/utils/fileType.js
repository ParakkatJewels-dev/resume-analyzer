// Magic-byte file sniffing. The upload filter (middleware/upload.js) can only
// see the client-declared extension + MIME — both spoofable — so an attacker can
// rename malware.exe to cv.pdf and it passes. This validates the ACTUAL bytes
// against the declared extension, closing that bypass. Used by a post-multer
// middleware (req.file.buffer is only populated after multer runs).

// Return a coarse content type by inspecting leading bytes, or null if unknown.
function sniff(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  const b = buffer;
  const hex = (n) => b.slice(0, n).toString('hex').toUpperCase();
  const ascii = (n) => b.slice(0, n).toString('latin1');

  if (ascii(4) === '%PDF') return 'pdf';
  if (ascii(5) === '{\\rtf') return 'rtf';
  // ZIP container — covers .docx/.xlsx/.pptx (OOXML) and plain zips.
  if (hex(4) === '504B0304' || hex(4) === '504B0506' || hex(4) === '504B0708') return 'zip';
  // OLE2 compound file — legacy .doc/.xls/.ppt.
  if (hex(8) === 'D0CF11E0A1B11AE1') return 'ole';
  if (hex(8) === '89504E470D0A1A0A') return 'png';
  if (hex(3) === 'FFD8FF') return 'jpg';
  if (ascii(4) === 'GIF8') return 'gif';
  if (ascii(2) === 'BM') return 'bmp';
  if (hex(4) === '49492A00' || hex(4) === '4D4D002A') return 'tiff';
  if (ascii(4) === 'RIFF' && b.length >= 12 && b.slice(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

// A zip is only a Word document if it holds one, without macros, and doesn't unpack
// to something huge. Names and sizes in a zip's index are not compressed.
const MAX_UNPACKED = 100 * 1024 * 1024;
function isSafeDocx(b) {
  if (!b.includes('word/') || b.includes('vbaProject')) return false;
  const entry = Buffer.from('504B0102', 'hex');
  let total = 0;
  for (let i = b.indexOf(entry); i !== -1; i = b.indexOf(entry, i + 4)) {
    if (i + 28 <= b.length) total += b.readUInt32LE(i + 24);
  }
  return total <= MAX_UNPACKED;
}
// An older .doc holds its macros under this name.
const hasDocMacros = (b) => b.includes(Buffer.from('_VBA_PROJECT', 'utf16le'));
// Text has no signature, but programs and other binary files contain zero bytes.
const isPlainText = (b) => !sniff(b) && (['FFFE', 'FEFF'].includes(b.slice(0, 2).toString('hex').toUpperCase()) || !b.includes(0));

// Which sniffed type(s) are acceptable for a given file extension.
const EXT_EXPECT = {
  '.pdf': ['pdf'],
  '.docx': ['zip'],
  '.doc': ['ole'],
  '.rtf': ['rtf'],
  '.png': ['png'],
  '.jpg': ['jpg'],
  '.jpeg': ['jpg'],
  '.gif': ['gif'],
  '.bmp': ['bmp'],
  '.tif': ['tiff'],
  '.tiff': ['tiff'],
  '.webp': ['webp'],
};

// True when the buffer's real content is consistent with the declared extension.
// An extension we don't know is refused.
function matchesExtension(buffer, ext) {
  const e = String(ext || '').toLowerCase();
  const expected = EXT_EXPECT[e];
  if (e === '.txt') return isPlainText(buffer);
  if (!expected) return false;
  const detected = sniff(buffer);
  if (!detected) return false; // has a signature requirement but bytes are unrecognized
  if (!expected.includes(detected)) return false;
  if (detected === 'zip') return isSafeDocx(buffer);
  return detected !== 'ole' || !hasDocMacros(buffer);
}

// The type a stored file is served as. Taken from its checked extension, never from
// what the sender claimed, so nothing can be stored as a web page.
const MIME = {
  '.pdf': 'application/pdf', '.doc': 'application/msword', '.rtf': 'application/rtf', '.txt': 'text/plain',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.bmp': 'image/bmp',
  '.tif': 'image/tiff', '.tiff': 'image/tiff', '.webp': 'image/webp',
};
const mimeFor = (ext) => MIME[String(ext || '').toLowerCase()] || 'application/octet-stream';

module.exports = { sniff, matchesExtension, mimeFor };
