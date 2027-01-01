const axios = require('axios');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { buffer: readBuffer } = require('node:stream/consumers');
const { mimeFor } = require('../utils/fileType');

/**
 * Resume file storage.
 *
 * Primary target: Supabase Storage (via its REST API — no SDK dependency).
 * Fallback: local disk under backend/uploads (used automatically when the
 * Supabase environment variables are not configured), so the app keeps
 * working out of the box.
 *
 * Required env for Supabase:
 *   SUPABASE_URL                 e.g. https://xxxx.supabase.co
 *   SUPABASE_SERVICE_ROLE_KEY    service_role key (server-side only!)
 *   SUPABASE_BUCKET              bucket name (default: "resumes")
 *
 * SECURITY: keep the bucket PRIVATE. Résumés are PII; the app never hands out a
 * permanent public URL — it serves downloads through authenticated endpoints
 * that mint a short-lived signed URL (getSignedUrl below). See OPERATIONS.md.
 */

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || '';
const SUPABASE_BUCKET = process.env.SUPABASE_BUCKET || 'resumes';
const OBJECT_ROOT = SUPABASE_URL ? new URL(`${SUPABASE_URL}/storage/v1/object/`) : null;
const STORAGE_HEADERS = { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` };

// Hard cap on a résumé download (defense against a giant-response memory blow-up).
const MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024;

const isSupabaseConfigured = () => Boolean(SUPABASE_URL && SUPABASE_KEY);

// Unguessable object name (crypto UUID, not Math.random) so a stored file can't
// be enumerated even if the bucket were ever misconfigured as public.
const buildFileName = (originalName) => {
  const ext = (path.extname(originalName || '') || '').toLowerCase();
  return `resume-${crypto.randomUUID()}${ext}`;
};

const uploadsDir = () => path.resolve(__dirname, '../uploads');

// Resolve stored public, signed, authenticated and plain object references
// against the configured résumé bucket. Never reuse a stored query/token.
const objectKeyFromUrl = (url) => {
  if (!OBJECT_ROOT || url.origin !== OBJECT_ROOT.origin || !url.pathname.startsWith(OBJECT_ROOT.pathname)) return null;
  const key = url.pathname.slice(OBJECT_ROOT.pathname.length).replace(/^(public|sign|authenticated)\//, '');
  const segments = decodeURIComponent(key).split('/');
  if (segments.shift() !== SUPABASE_BUCKET || segments.length === 0) return null;
  if (segments.some((part) => !part || part === '.' || part === '..' || part.includes('\\'))) return null;
  return [SUPABASE_BUCKET, ...segments].map(encodeURIComponent).join('/');
};

const uploadToSupabase = async (buffer, fileName, mimeType) => {
  const objectPath = encodeURIComponent(fileName);
  const uploadUrl = `${SUPABASE_URL}/storage/v1/object/${SUPABASE_BUCKET}/${objectPath}`;

  await axios.post(uploadUrl, buffer, {
    headers: {
      ...STORAGE_HEADERS,
      'Content-Type': mimeType || 'application/octet-stream',
      'x-upsert': 'true',
      'Cache-Control': 'max-age=0',
    },
    maxBodyLength: Infinity,
    maxContentLength: Infinity,
    maxRedirects: 0,
  });

  // Store the canonical object path. NOTE: this is the object's public-style path
  // for compatibility with existing rows, but access is via signed URLs — keep
  // the bucket private (OPERATIONS.md) so this path is not directly browsable.
  const url = `${SUPABASE_URL}/storage/v1/object/public/${SUPABASE_BUCKET}/${objectPath}`;

  return {
    url,
    storagePath: `${SUPABASE_BUCKET}/${fileName}`,
    provider: 'supabase',
  };
};

const uploadToLocal = (buffer, fileName) => {
  const uploadDir = uploadsDir();
  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  }
  const dest = path.join(uploadDir, fileName);
  fs.writeFileSync(dest, buffer);
  return {
    url: `/uploads/${fileName}`,
    storagePath: dest,
    provider: 'local',
  };
};

class StorageService {
  static isSupabaseConfigured() {
    return isSupabaseConfigured();
  }

  /**
   * Persist a resume buffer and return a URL reference.
   * @returns {Promise<{url: string, storagePath: string, provider: 'supabase'|'local'}>}
   */
  static async uploadResume(buffer, originalName) {
    const fileName = buildFileName(originalName);
    if (isSupabaseConfigured()) {
      return uploadToSupabase(buffer, fileName, mimeFor(path.extname(fileName)));
    }
    return uploadToLocal(buffer, fileName);
  }

  /**
   * Mint a short-lived signed URL for viewing/downloading a stored résumé. This
   * is the ONLY way a résumé is exposed to a client — always behind an
   * authenticated, ownership-checked endpoint. Local-disk fallback returns the
   * /uploads path unchanged (dev only). Returns null on failure.
   */
  static async getSignedUrl(resumeUrl, expiresIn = 60) {
    if (!resumeUrl) return null;
    if (resumeUrl.startsWith('/uploads/')) return resumeUrl; // local dev fallback
    try {
      const url = new URL(resumeUrl);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
      // Sheets may contain an externally hosted résumé. Only the browser opens it.
      if (url.origin !== OBJECT_ROOT?.origin) return url.href;
      const key = objectKeyFromUrl(url);
      if (!key || !isSupabaseConfigured()) return null;
      const signUrl = `${OBJECT_ROOT.href}sign/${key}`;
      const res = await axios.post(
        signUrl,
        { expiresIn },
        { headers: STORAGE_HEADERS, maxRedirects: 0 }
      );
      const signed = res.data && (res.data.signedURL || res.data.signedUrl);
      if (!signed) return null;
      const link = new URL(signed.startsWith('/object/') ? `${SUPABASE_URL}/storage/v1${signed}` : signed, SUPABASE_URL);
      if (!link.pathname.startsWith(`${OBJECT_ROOT.pathname}sign/`) || objectKeyFromUrl(link) !== key) return null;
      return link.href;
    } catch (err) {
      console.error('Signed URL creation failed:', err.response?.data || err.message);
      return null;
    }
  }

  /**
   * Download a previously stored resume back into memory so it can be re-parsed
   * (e.g. re-running AI analysis). SSRF-safe: an http(s) URL is fetched ONLY when
   * it points at our own Supabase Storage origin — never an arbitrary/internal
   * host — and the response size is capped. Returns { buffer, mimeType, originalName }.
   */
  static async downloadResume(resumeUrl) {
    if (!resumeUrl) throw new Error('No resume URL to download');
    if (/^https?:\/\//i.test(resumeUrl)) {
      const key = objectKeyFromUrl(new URL(resumeUrl));
      if (!key || !isSupabaseConfigured()) {
        throw new Error('Refusing to fetch a résumé from an untrusted URL');
      }
      const res = await axios.get(`${OBJECT_ROOT.href}authenticated/${key}`, {
        responseType: 'arraybuffer',
        maxContentLength: MAX_DOWNLOAD_BYTES,
        maxBodyLength: MAX_DOWNLOAD_BYTES,
        maxRedirects: 0,
        timeout: 30000,
        headers: STORAGE_HEADERS,
      });
      return {
        buffer: Buffer.from(res.data),
        mimeType: res.headers['content-type'] || 'application/octet-stream',
        originalName: decodeURIComponent(key.split('/').pop()),
      };
    }

    // Local disk fallback: /uploads/<file>. Resolve and contain the path so a
    // "../.." in the stored value can't escape the uploads directory.
    if (resumeUrl.startsWith('/uploads/')) {
      const dir = uploadsDir();
      const dest = path.resolve(dir, resumeUrl.replace('/uploads/', ''));
      if (dest !== dir && !dest.startsWith(dir + path.sep)) {
        throw new Error('Invalid resume path');
      }
      const buffer = await readBuffer(fs.createReadStream(dest, { end: MAX_DOWNLOAD_BYTES }));
      if (buffer.length > MAX_DOWNLOAD_BYTES) throw new Error('Résumé exceeds the download size limit');
      return { buffer, mimeType: 'application/octet-stream', originalName: path.basename(dest) };
    }

    throw new Error('Unsupported resume URL for download');
  }

  // The file name of a résumé we store, or null for an external link (from a
  // sheet) or anything else that is not ours to delete.
  static storedName(resumeUrl) {
    const url = String(resumeUrl || '');
    if (url.startsWith('/uploads/')) return path.basename(url) || null;
    if (!/^https?:\/\//i.test(url)) return null;
    try {
      const key = objectKeyFromUrl(new URL(url));
      return key && decodeURIComponent(key.split('/').pop());
    } catch (_) { return null; }
  }

  /**
   * Best-effort removal of a stored resume file so no orphaned data is left
   * behind when a candidate is deleted. Never throws — a failed storage delete
   * should not block the candidate record removal.
   * @param {string} resumeUrl The stored public URL / local path.
   * @returns {Promise<boolean>} whether a file was removed.
   */
  static async deleteResume(resumeUrl) {
    if (!resumeUrl) return false;
    try {
      if (/^https?:\/\//i.test(resumeUrl) && isSupabaseConfigured()) {
        const key = objectKeyFromUrl(new URL(resumeUrl));
        if (!key) return false;
        await axios.delete(`${OBJECT_ROOT.href}${key}`, {
          headers: STORAGE_HEADERS, maxRedirects: 0,
        });
        return true;
      }

      // Local disk fallback: /uploads/<file>
      if (resumeUrl.startsWith('/uploads/')) {
        const dir = uploadsDir();
        const dest = path.resolve(dir, resumeUrl.replace('/uploads/', ''));
        if ((dest === dir || dest.startsWith(dir + path.sep)) && fs.existsSync(dest)) {
          fs.unlinkSync(dest);
          return true;
        }
      }
      return false;
    } catch (err) {
      console.error('Resume deletion failed:', err.response?.data || err.message);
      return false;
    }
  }
}

module.exports = StorageService;
