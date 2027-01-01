// The work behind scripts/flushDb.js (read the warning there). Kept apart so it can
// be tested without loading real settings.
const ApplicantRepo = require('../models/applicantRepo');
const JobDeletion = require('./jobDeletion');
const ResumeFiles = require('./resumeFiles');

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

const must = async (what, query) => {
  const { data, count, error } = await query;
  if (error) throw new Error(`${what}: ${error.message}`);
  return { data, count };
};

async function wipe(db, log) {
  // Never leave the system with no Admin login.
  const { data: admins } = await must('admin check', db.from('users').select('id').eq('role', 'Admin'));
  if (!admins.length) throw new Error('No Admin user exists, so this would lock you out. Nothing was deleted. Seed an admin first (npm run seed:admin).');
  log(`Keeping ${admins.length} Admin(s)`);
  await ResumeFiles.assertCheckable(['/uploads/check']).catch((e) => { throw new Error(`Shared files can't be checked (${e.message}). Nothing was deleted.`); });

  // A file shared by several records is kept until the last of them goes, which
  // then removes it. So "in use" is normal here, but a failure is not.
  const settle = (files) => {
    if (files.failed.length) throw new Error(`Stopped. ${ResumeFiles.describeKept(files)}`);
  };
  const drain = async (table, removeOne) => {
    let total = 0;
    for (;;) {
      const { data } = await must(table, db.from(table).select('id').order('id', { ascending: true }).limit(200));
      if (!data.length) break;
      for (const { id } of data) { await removeOne(id); total += 1; }
    }
    log(`   • ${table}: deleted ${total}`);
  };

  let applications = 0;
  await drain('jobs', async (id) => {
    const r = await JobDeletion.remove(id);
    if (!r) return;
    applications += r.candidates;
    settle(r.files);
  });
  log(`   • applications: deleted ${applications}`);
  await drain('applicants', async (id) => {
    const r = await ApplicantRepo.deleteAccount(id);
    if (r.status === 'linked') throw new Error('Stopped. An application arrived during the wipe. Run it again.');
    settle(await ResumeFiles.removeUnused([r.resumeUrl]));
  });

  await drain('chat_files', async (id) => {
    const { data: [row] } = await must('chat_files', db.from('chat_files').delete().eq('id', id).select('resume_url'));
    if (row?.resume_url) settle(await ResumeFiles.removeUnused([row.resume_url]));
  });

  const { count: left } = await must('candidates', db.from('candidates').select('id', { count: 'exact', head: true }));
  if (left !== 0) throw new Error(`Stopped. ${left ?? 'An unknown number of'} application(s) remain; they arrived during the wipe. Run it again.`);

  for (const table of ['notifications', 'audit_log']) {
    const { count } = await must(table, db.from(table).delete({ count: 'exact' }).neq('id', ZERO_UUID));
    log(`   • ${table}: deleted ${count}`);
  }
  const { count: staff } = await must('users', db.from('users').delete({ count: 'exact' }).neq('role', 'Admin'));
  log(`   • users (non-admin): deleted ${staff}`);
  await must('settings', db.from('settings').delete({ count: 'exact' }).eq('id', 1));
  log('   • settings: reset (defaults return on next read)');
  log('\n✅ Flush complete.');
}

module.exports = wipe;
