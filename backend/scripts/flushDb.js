/**
 * DESTRUCTIVE — flush the database for a fresh start, keeping ONLY Admin logins.
 *
 * Deletes: candidates, jobs, applicants (portal accounts), notifications, the
 * audit log, and all non-Admin (Recruiter / Hiring Manager) users. Deletes the
 * referenced résumé files from storage. Resets Settings to defaults (erasing the
 * saved AI / Meta / WhatsApp keys — the row re-seeds on next read).
 *
 * Keeps: every user whose role = 'Admin'.
 *
 * Safety: every résumé file goes through the same shared-file check as any other
 * deletion. If that check isn't available it deletes nothing; if a file can't be
 * accounted for it stops, names the file and exits with an error.
 * Interview recordings are queued for the background worker to delete.
 *
 * Refuses to run without `--yes`, and aborts if there is no Admin to
 * keep (so you can't lock yourself out). THIS CANNOT BE UNDONE — take a Supabase
 * backup first.
 *
 *   node scripts/flushDb.js --yes
 */
require('dotenv').config();
const { getClient } = require('../config/supabase');
const wipe = require('../services/databaseWipe');

if (process.argv[2] !== '--yes') {
  console.error('Refusing to run without explicit confirmation. Re-run with:  node scripts/flushDb.js --yes');
  process.exit(1);
}
console.log(`Target: ${process.env.SUPABASE_URL || '(local/unknown)'}`);
wipe(getClient(), console.log).catch((err) => {
  console.error('\n❌ NOT COMPLETE:', err.message);
  process.exit(1);
});
