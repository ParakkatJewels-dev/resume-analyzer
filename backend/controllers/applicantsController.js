const crypto = require('crypto');
const ApplicantRepo = require('../models/applicantRepo');
const CandidateRepo = require('../models/candidateRepo');
const PersonErasure = require('../services/personErasure');
const ResumeFiles = require('../services/resumeFiles');
const { failedDelete } = require('../utils/dbOutcome');
const StorageService = require('../services/storageService');
const EmailService = require('../services/emailService');
const AuditRepo = require('../models/auditRepo');
const { getClient } = require('../config/supabase');

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const appBaseUrl = () => {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, '');
  if (process.env.CLIENT_URL) return process.env.CLIENT_URL.split(',')[0].trim().replace(/\/$/, '');
  return 'http://localhost:5173';
};

// @desc    List everyone registered on the careers portal (applicant accounts),
//          with how many roles each has applied to.
// @route   GET /api/applicants
// @access  Private (Admin, Recruiter)
exports.listApplicants = async (req, res) => {
  try {
    const applicants = await ApplicantRepo.listAll();
    let countsByAccount = {};
    try {
      countsByAccount = await CandidateRepo.applicationCountsByAccount();
    } catch (countErr) {
      console.error('Application counts failed:', countErr.message);
    }
    const data = applicants.map((a) => ({
      ...a,
      applications: countsByAccount[a._id] || 0,
    }));
    return res.json({ success: true, count: data.length, data });
  } catch (error) {
    console.error('List applicants error:', error);
    return res.status(500).json({ success: false, message: 'Server error loading portal users' });
  }
};

// @desc    Get detailed portal user (applicant) account details
// @route   GET /api/applicants/:id
// @access  Private (Admin, Recruiter)
exports.getApplicantDetails = async (req, res) => {
  try {
    const { id } = req.params;
    const applicant = await ApplicantRepo.findById(id);
    if (!applicant) {
      return res.status(404).json({ success: false, message: 'Portal user not found' });
    }

    // Applications sent from this account. Others that only share its email may be
    // someone else's, so they are not shown as theirs.
    const { data: apps, error: appsErr } = await getClient()
      .from('candidates')
      .select('id, job_id, status, created_at, ai_analysis')
      .eq('applicant_id', applicant._id)
      .is('deleted_at', null);

    if (appsErr) throw appsErr;

    // Fetch details of referenced jobs
    const jobIds = [...new Set(apps.map((app) => app.job_id).filter(Boolean))];
    let jobsLookup = {};
    if (jobIds.length > 0) {
      const { data: jobsData, error: jobsErr } = await getClient()
        .from('jobs')
        .select('id, title, department')
        .in('id', jobIds);
      if (jobsErr) throw jobsErr;
      (jobsData || []).forEach((j) => {
        jobsLookup[j.id] = { _id: j.id, title: j.title, department: j.department };
      });
    }

    const applications = apps.map((app) => ({
      _id: app.id,
      status: app.status,
      createdAt: app.created_at,
      score: app.ai_analysis?.overallScore || 0,
      job: jobsLookup[app.job_id] || { _id: app.job_id, title: 'Unknown Role', department: 'Unknown' },
    }));

    return res.json({
      success: true,
      data: {
        ...applicant,
        applications,
      },
    });
  } catch (error) {
    console.error('Get applicant details error:', error);
    return res.status(500).json({ success: false, message: 'Server error loading portal user details' });
  }
};

// @desc    Short-lived signed URL for a portal user's primary résumé (private
//          bucket). Gated behind recruiter auth; the URL expires quickly.
// @route   GET /api/applicants/:id/resume-url
// @access  Private (Admin, Recruiter)
exports.getApplicantResumeUrl = async (req, res) => {
  try {
    const applicant = await ApplicantRepo.findById(req.params.id);
    if (!applicant || !applicant.resumeUrl) {
      return res.status(404).json({ success: false, message: 'No résumé on file for this portal user.' });
    }
    const url = await StorageService.getSignedUrl(applicant.resumeUrl);
    if (!url) return res.status(502).json({ success: false, message: 'Could not prepare the résumé link.' });
    return res.json({ success: true, url });
  } catch (error) {
    console.error('Applicant résumé URL error:', error);
    return res.status(500).json({ success: false, message: 'Could not load the résumé.' });
  }
};

// @desc    Update a portal user's profile (recruiter/admin correction).
// @route   PUT /api/applicants/:id
// @access  Private (Admin, Recruiter)
exports.updateApplicant = async (req, res) => {
  try {
    const { name, phone, location, linkedinUrl, portfolioUrl, bio } = req.body;
    if (name !== undefined && !String(name).trim()) {
      return res.status(400).json({ success: false, message: 'Name cannot be empty.' });
    }
    const updated = await ApplicantRepo.updateProfile(req.params.id, { name, phone, location, linkedinUrl, portfolioUrl, bio });
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Portal user not found' });
    }
    AuditRepo.log(req.user, 'applicant.update', { entityType: 'applicant', entityId: req.params.id, summary: `Updated portal user ${updated.name}` });
    return res.json({ success: true, data: updated });
  } catch (error) {
    console.error('Update applicant error:', error);
    return res.status(500).json({ success: false, message: 'Server error updating portal user' });
  }
};

// @desc    Delete a portal ACCOUNT only (their applications are kept, unlinked).
// @route   DELETE /api/applicants/:id
// @access  Private (Admin, Recruiter)
exports.deleteApplicantAccount = async (req, res) => {
  try {
    const removed = await ApplicantRepo.deleteAccount(req.params.id, { unlink: true });
    if (removed.status === 'missing') {
      return res.status(404).json({ success: false, message: 'Portal user not found' });
    }
    const files = await ResumeFiles.removeUnused([removed.resumeUrl]);
    const message = `Portal account deleted. ${removed.linked} application(s) were kept and are no longer linked to an account.${files.failed.length ? ` Its résumé file could not be removed from storage: ${files.failed.join(', ')}.` : ''}`;
    AuditRepo.log(req.user, 'applicant.delete', { entityType: 'applicant', entityId: req.params.id, summary: `${removed.email}: ${message}` });
    return res.json({ success: true, message });
  } catch (error) {
    console.error('Delete applicant error:', error);
    return res.status(500).json({ success: false, message: failedDelete(error, 'this account') });
  }
};

// @desc    GDPR erase — delete the account and the applications proven to be theirs.
// @route   DELETE /api/applicants/:id/erase
// @access  Private (Admin, Recruiter)
exports.erasePerson = async (req, res) => {
  try {
    const applicant = await ApplicantRepo.findById(req.params.id);
    if (!applicant) {
      return res.status(404).json({ success: false, message: 'Portal user not found' });
    }
    const result = await PersonErasure.erase({
      email: applicant.email, name: applicant.name, applicantId: applicant._id, linkedAt: 'account', accountChosen: true,
    });
    const message = PersonErasure.describe(result);
    AuditRepo.log(req.user, 'applicant.erase_person', { entityType: 'applicant', entityId: req.params.id, summary: `GDPR erase: ${message}` });
    return res.json({ success: true, message, data: { complete: result.complete } });
  } catch (error) {
    console.error('Erase applicant person error:', error);
    return res.status(500).json({ success: false, message: 'Nothing was deleted: the related records could not be checked or removed. Please try again.' });
  }
};

// @desc    Email the portal user a password-reset link (recruiter-initiated).
// @route   POST /api/applicants/:id/send-reset
// @access  Private (Admin, Recruiter)
exports.sendReset = async (req, res) => {
  try {
    const applicant = await ApplicantRepo.findById(req.params.id);
    if (!applicant) {
      return res.status(404).json({ success: false, message: 'Portal user not found' });
    }
    const token = crypto.randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await ApplicantRepo.setResetToken(applicant._id, sha256(token), expires);
    const link = `${appBaseUrl()}/portal/reset-password?token=${token}&email=${encodeURIComponent(applicant.email)}`;
    const result = await EmailService.sendApplicantPasswordReset({ name: applicant.name, email: applicant.email }, link);
    AuditRepo.log(req.user, 'applicant.send_reset', { entityType: 'applicant', entityId: req.params.id, summary: `Sent password reset to ${applicant.email}` });
    return res.json({
      success: true,
      message: result.sent
        ? `Password reset link sent to ${applicant.email}.`
        : 'Reset link generated, but email is not configured/deliverable yet (verify the Resend domain to email applicants).',
    });
  } catch (error) {
    console.error('Send reset error:', error);
    return res.status(500).json({ success: false, message: 'Server error sending reset link' });
  }
};
