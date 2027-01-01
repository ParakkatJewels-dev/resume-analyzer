// Files people sent to the WhatsApp number, waiting for a recruiter to say whose
// they are. Once handled, the phone number, file name and link are blanked; only the
// message ID stays, so the same message is never taken twice.
const { getClient } = require('../config/supabase');

const TABLE = 'chat_files';
const BLANK = { from_phone: '', file_name: '', resume_url: null };
const run = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};

module.exports = {
  // The new record's ID, or null when this message was already taken.
  async claim({ messageId, fromPhone, fileName }) {
    const { data, error } = await getClient().from(TABLE)
      .insert({ message_id: messageId, from_phone: String(fromPhone), file_name: String(fileName || '').slice(0, 200) })
      .select('id').single();
    if (error?.code === '23505') return null;
    if (error) throw error;
    return data.id;
  },

  async setFile(id, resumeUrl) {
    return (await run(getClient().from(TABLE).update({ resume_url: resumeUrl }).eq('id', id).eq('status', 'waiting').select('id'))).length === 1;
  },

  async listWaiting(limit = 50) {
    const { data, count, error } = await getClient().from(TABLE)
      .select('id, from_phone, file_name, resume_url, received_at', { count: 'exact' })
      .eq('status', 'waiting').order('received_at', { ascending: true }).limit(limit);
    if (error) throw error;
    return {
      total: count,
      files: data.map((r) => ({ _id: r.id, phone: r.from_phone, fileName: r.file_name, hasFile: Boolean(r.resume_url), receivedAt: r.received_at })),
    };
  },

  async findWaiting(id) {
    const r = await run(getClient().from(TABLE).select('id, resume_url').eq('id', id).eq('status', 'waiting').maybeSingle());
    return r ? { _id: r.id, resumeUrl: r.resume_url } : null;
  },

  // Gives the file to one application, in one database step. Returns 'attached',
  // 'gone' (already handled, or it has no file) or 'unavailable' (that application
  // has a résumé already, or no longer exists).
  async attach(id, candidateId) {
    return run(getClient().rpc('attach_chat_file', { p_file: id, p_candidate: candidateId }));
  },

  // True when this call closed it. The caller removes the stored file afterwards.
  async close(id) {
    return (await run(getClient().from(TABLE).update({ status: 'closed', ...BLANK }).eq('id', id).eq('status', 'waiting').select('id'))).length === 1;
  },
};
