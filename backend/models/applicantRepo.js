const bcrypt = require('bcryptjs');
const { getClient } = require('../config/supabase');
const { sanitizeUrl } = require('../utils/safeUrl');

// Careers-portal accounts (candidate-facing). Mirrors userRepo but for the
// SEPARATE `applicants` identity space — an applicant is never a recruiter.
const TABLE = 'applicants';
const BCRYPT_COST = 12; // work factor for password hashing

// Client-safe shape — never includes the password hash or reset token.
const toApi = (row) =>
  row && {
    _id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone || '',
    linkedinUrl: row.linkedin_url || '',
    portfolioUrl: row.portfolio_url || '',
    bio: row.bio || '',
    resumeUrl: row.resume_url || '',
    location: row.location || '',
    passwordChangedAt: row.password_changed_at || null, // used for session revocation
    createdAt: row.created_at,
  };

const normalizeEmail = (email) => String(email || '').trim().toLowerCase();
const sha256Cols = { hash: 'reset_token_hash', exp: 'reset_token_expires' };

const ApplicantRepo = {
  toApi,
  normalizeEmail,

  // Raw row INCLUDING the password hash — for login only.
  async findRawByEmail(email) {
    const { data, error } = await getClient()
      .from(TABLE)
      .select('*')
      .eq('email', normalizeEmail(email))
      .maybeSingle();
    if (error) throw error;
    return data || null;
  },

  async findById(id) {
    const { data, error } = await getClient().from(TABLE).select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    return toApi(data);
  },

  // Admin/recruiter listing of everyone registered on the careers portal.
  async listAll() {
    // PostgREST caps a response at 1000 rows — page through so the full list (and
    // any count derived from it) is complete even past 1000 applicants.
    const rows = [];
    for (let from = 0; from <= 2000000; from += 1000) {
      const { data, error } = await getClient()
        .from(TABLE)
        .select('id, name, email, phone, location, created_at')
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, from + 999);
      if (error) throw error;
      rows.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    return rows.map((r) => ({
      _id: r.id,
      name: r.name,
      email: r.email,
      phone: r.phone || '',
      location: r.location || '',
      createdAt: r.created_at,
    }));
  },

  async existsByEmail(email) {
    const { data, error } = await getClient()
      .from(TABLE)
      .select('id')
      .eq('email', normalizeEmail(email))
      .maybeSingle();
    if (error) throw error;
    return Boolean(data);
  },

  async create({ name, email, password, phone }) {
    const salt = await bcrypt.genSalt(BCRYPT_COST);
    const hashed = await bcrypt.hash(password, salt);
    const { data, error } = await getClient()
      .from(TABLE)
      .insert({ name, email: normalizeEmail(email), password: hashed, phone: phone || null })
      .select('*')
      .single();
    if (error) throw error;
    return toApi(data);
  },

  // Delete the account in one database step. Without `unlink` it is kept while any
  // application is linked to it; with it, those are kept but lose the link.
  // Returns { status: 'deleted' | 'linked' | 'missing', linked, email, resumeUrl }.
  async deleteAccount(id, { unlink = false } = {}) {
    const { data, error } = await getClient().rpc('delete_portal_account', { p_id: id, p_unlink: unlink });
    if (error) throw error;
    const r = data[0];
    return { status: r.status, linked: r.linked, email: r.email, resumeUrl: r.resume_url };
  },

  async findRawById(id) {
    const { data, error } = await getClient().from(TABLE).select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    return data || null;
  },

  async matchPassword(plain, rawRow) {
    if (!rawRow || !rawRow.password) return false;
    return bcrypt.compare(plain, rawRow.password);
  },

  // Update self-service profile fields. Only defined keys are written.
  // NOTE: resume_url is deliberately NOT settable here — it is server-set only
  // (via updateResume from an actual file upload). Accepting an arbitrary URL
  // here previously enabled SSRF (the apply flow fetches the stored URL).
  // Link fields are scheme-sanitized so a javascript: URL can never be stored.
  async updateProfile(id, data = {}) {
    const row = { updated_at: new Date().toISOString() };
    if (data.name !== undefined) row.name = String(data.name).trim();
    if (data.phone !== undefined) row.phone = data.phone;
    if (data.linkedinUrl !== undefined) row.linkedin_url = sanitizeUrl(data.linkedinUrl);
    if (data.portfolioUrl !== undefined) row.portfolio_url = sanitizeUrl(data.portfolioUrl);
    if (data.bio !== undefined) row.bio = data.bio;
    if (data.location !== undefined) row.location = data.location;
    const { data: updated, error } = await getClient()
      .from(TABLE).update(row).eq('id', id).select('*').maybeSingle();
    if (error) throw error;
    return toApi(updated);
  },

  async updateResume(id, resumeUrl) {
    const { data, error } = await getClient()
      .from(TABLE)
      .update({ resume_url: resumeUrl, updated_at: new Date().toISOString() })
      .eq('id', id).select('*').maybeSingle();
    if (error) throw error;
    return toApi(data);
  },

  // --- Password reset (same pattern as userRepo) -------------------------
  async setResetToken(id, tokenHash, expiresIso) {
    const { error } = await getClient()
      .from(TABLE)
      .update({ [sha256Cols.hash]: tokenHash, [sha256Cols.exp]: expiresIso, updated_at: new Date().toISOString() })
      .eq('id', id);
    if (error) throw error;
    return true;
  },

  async findByResetTokenHash(tokenHash) {
    const { data, error } = await getClient()
      .from(TABLE)
      .select('*')
      .eq(sha256Cols.hash, tokenHash)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    if (!data.reset_token_expires || new Date(data.reset_token_expires) < new Date()) return null;
    return data;
  },

  async updatePassword(id, newPlainPassword) {
    const salt = await bcrypt.genSalt(BCRYPT_COST);
    const hashed = await bcrypt.hash(newPlainPassword, salt);
    const now = new Date().toISOString();
    const { error } = await getClient()
      .from(TABLE)
      .update({
        password: hashed,
        [sha256Cols.hash]: null,
        [sha256Cols.exp]: null,
        password_changed_at: now, // revoke sessions issued before now
        updated_at: now,
      })
      .eq('id', id);
    if (error) throw error;
    return true;
  },
};

module.exports = ApplicantRepo;
