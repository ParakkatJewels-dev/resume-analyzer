const multer = require('multer');
const path = require('path');
const { matchesExtension } = require('../utils/fileType');

// Keep the uploaded file in memory as a Buffer. The resume is then streamed
// to Supabase Storage (or written to local disk as a fallback) by the
// storage service — nothing is persisted to a temp path here.
const storage = multer.memoryStorage();

// File filter — accept documents and images. Images/scanned docs are OCR'd.
const allowedExtensions = [
  '.pdf', '.doc', '.docx', '.txt', '.rtf',
  '.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff', '.gif',
];
const allowedMimeTypes = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'text/plain',
  'application/rtf',
  'text/rtf',
  // Browsers sometimes send a generic type; the extension gate below still applies.
  'application/octet-stream',
];

const fileFilter = (req, file, cb) => {
  const extname = path.extname(file.originalname).toLowerCase();
  const mimetype = (file.mimetype || '').toLowerCase();

  // The extension is the authoritative gate (it drives the parser choice);
  // the mimetype only needs to be plausible (known doc type, image/*, text/*,
  // or the generic octet-stream some browsers emit).
  const extAllowed = allowedExtensions.includes(extname);
  const mimeAllowed =
    allowedMimeTypes.includes(mimetype) ||
    mimetype.startsWith('image/') ||
    mimetype.startsWith('text/');

  if (extAllowed && mimeAllowed) {
    return cb(null, true);
  }
  cb(new Error('Unsupported file type. Allowed: PDF, DOC, DOCX, TXT, RTF, and images (JPG/PNG/etc.).'), false);
};

// Multer upload config
const upload = multer({
  storage: storage,
  limits: {
    // Busboy signals the limit on equality. Reject at the first byte over 10 MiB.
    fileSize: 10 * 1024 * 1024 + 1,
    files: 1,                   // single résumé per request
    fields: 30,                 // form fields (name, screening answers, quiz, …)
  },
  fileFilter: fileFilter,
});

// Post-upload content check: the extension + MIME the client sends are spoofable,
// so verify the file's ACTUAL magic bytes match the declared extension. This is
// what stops "malware.exe renamed to cv.pdf" (which the fileFilter can't catch —
// req.file.buffer isn't populated until after multer runs). No file → skip (the
// apply route also accepts manual details with no upload).
const validateResumeContent = (req, res, next) => {
  if (!req.file || !req.file.buffer) return next();
  const ext = path.extname(req.file.originalname || '').toLowerCase();
  if (!matchesExtension(req.file.buffer, ext)) {
    return res.status(400).json({
      success: false,
      message: "The file's contents don't match its type. Please upload a genuine PDF, DOC/DOCX, RTF, TXT, or image résumé.",
    });
  }
  next();
};

// A short voice note from the job form. What it really contains is checked before use.
const voice = multer({
  storage,
  limits: { fileSize: 4 * 1024 * 1024, files: 1, fields: 5 },
  fileFilter: (req, file, cb) => (/^(audio|video)\/(webm|mp4)/.test(file.mimetype || '') ? cb(null, true) : cb(new Error('Unsupported file type. Please record again or type it.'), false)),
}).single('audio');

// A reference poster and, if wanted, a photo. The browser makes them small first.
const posterPictures = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024, files: 2, fields: 12, fieldSize: 4000 },
  fileFilter: (req, file, cb) => (/^image\/(jpeg|png|webp)$/.test(file.mimetype || '') ? cb(null, true) : cb(new Error('Unsupported file type. Please use a JPG or PNG picture.'), false)),
}).fields([{ name: 'reference', maxCount: 1 }, { name: 'photo', maxCount: 1 }]);

upload.posterPictures = posterPictures;
upload.validateResumeContent = validateResumeContent;
upload.voice = voice;
module.exports = upload;
