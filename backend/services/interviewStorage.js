// Interview recordings live in their own private Supabase bucket. Video never
// passes through the API: the candidate's browser uploads straight to Storage
// with a signed URL, and recruiters stream it back the same way.
const crypto = require('crypto');
const { getClient } = require('../config/supabase');

const BUCKET = 'interview-videos'; // created by db/schema.sql
const EXTENSIONS = { 'video/webm': 'webm', 'video/mp4': 'mp4' };

const bucket = () => getClient().storage.from(BUCKET);
const unwrap = ({ data, error }) => {
  if (error) throw error;
  return data;
};

module.exports = {
  isSupportedType: (mime) => Object.hasOwn(EXTENSIONS, mime),

  async createUpload(interviewId, index, mime) {
    const path = `${interviewId}/${index}-${crypto.randomUUID()}.${EXTENSIONS[mime]}`;
    const { signedUrl } = unwrap(await bucket().createSignedUploadUrl(path));
    return { path, uploadUrl: signedUrl };
  },

  async exists(path) {
    const { data, error } = await bucket().info(path);
    return !error && Boolean(data);
  },

  async viewUrl(path, expiresIn = 3600) {
    const { data, error } = await bucket().createSignedUrl(path, expiresIn);
    return error ? null : data.signedUrl;
  },

  async download(path) {
    const blob = unwrap(await bucket().download(path));
    const mime = path.endsWith('.mp4') ? 'video/mp4' : 'video/webm';
    return { buffer: Buffer.from(await blob.arrayBuffer()), mime };
  },

  async remove(paths) {
    unwrap(await bucket().remove(paths));
  },
};
