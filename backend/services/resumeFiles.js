// Removes stored résumé files once nothing uses them. Two records can point at
// the same file. The database decides, and retires the name as it does, so no
// record can start using the file while it is being deleted (see "Deleting résumé
// files" in db/schema.sql). If the database can't answer, the file stays.
const { getClient } = require('../config/supabase');
const StorageService = require('./storageService');

async function release(url, retire) {
  const { data, error } = await getClient().rpc('release_resume_file', { p_url: url, p_retire: retire });
  if (error) throw error;
  return data === true;
}

const ownFiles = (urls) => new Map(urls.map((u) => [StorageService.storedName(u), u]).filter(([name]) => name));

// Throws when uses can't be looked up. Call before deleting the records, so a
// database problem stops the whole deletion instead of leaving half of it.
async function assertCheckable(urls) {
  for (const url of ownFiles(urls).values()) await release(url, false);
}

// Call after the records are gone. Never throws.
// Returns { removed, inUse, failed, elsewhere }. `failed` lists file names that may
// still be in storage; `elsewhere` counts links to files we don't store.
async function removeUnused(urls) {
  const result = { removed: 0, inUse: 0, failed: [], elsewhere: urls.filter((u) => u && !StorageService.storedName(u)).length };
  for (const [name, url] of ownFiles(urls)) {
    try {
      if (!(await release(url, true))) result.inUse += 1;
      else if (await StorageService.deleteResume(url)) result.removed += 1;
      else result.failed.push(name);
    } catch (err) {
      console.error('Résumé file kept:', err.message);
      result.failed.push(name);
    }
  }
  return result;
}

// What staff are told about files that were not removed.
const describeKept = ({ inUse, failed, elsewhere }) => [
  inUse && `${inUse} résumé file(s) were kept, because another record uses them.`,
  failed.length && `${failed.length} résumé file(s) could not be confirmed as removed from storage: ${failed.join(', ')}.`,
  elsewhere && `${elsewhere} résumé link(s) point to files kept outside our storage, which were not touched.`,
].filter(Boolean).join(' ');

module.exports = { assertCheckable, removeUnused, describeKept };
