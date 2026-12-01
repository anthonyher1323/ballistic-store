// Ballistic Fabrication store: off-site backup to Google Drive (Google Apps Script)
// ------------------------------------------------------------------------------
// Setup (about 5 minutes, signed in as anthony@ballisticfabrication.com):
//  1. Go to script.google.com > New project. Name it "Ballistic Store backup".
//  2. Delete what's there and paste this whole file.
//  3. In the store: /admin > Backups > Off-site copy > "Show". Paste the key between the quotes on the KEY line.
//  4. Save, pick "setup" in the function menu at the top, and click Run. Allow the access Google asks for.
//     That makes the "Ballistic Store _ DONOTTOUCH" folder, runs a first copy and schedules it every hour.
//  5. /admin > Backups should now say "Last pulled: <today>".
// If the key is ever changed in the store, paste the new one here and save. Nothing else needs to change.

const KEY = 'PASTE-THE-BACKUP-KEY-HERE';
const STORE = 'https://ballistic-store-qm97.onrender.com';
const FOLDER = 'Ballistic Store _ DONOTTOUCH';
const KEEP_DB = 60;          // the store offers ~2 copies a day, so 60 is about a month back
const WARN_MB = 40;          // Google can only fetch up to 50 MB at once; warn well before that

function setup() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('hourly').timeBased().everyHours(1).create();
  hourly();
}

function folder_(name, parent) {
  const it = (parent ? parent.getFoldersByName(name) : DriveApp.getFoldersByName(name));
  return it.hasNext() ? it.next() : (parent ? parent.createFolder(name) : DriveApp.createFolder(name));
}
function get_(path, skipMissing) {
  const r = UrlFetchApp.fetch(STORE + path, { headers: { 'X-Backup-Key': KEY }, muteHttpExceptions: true });
  if (skipMissing && r.getResponseCode() === 404) return null; // a file deleted since it was listed: skip it
  if (r.getResponseCode() !== 200) throw new Error(path + ' -> ' + r.getResponseCode() + ' ' + r.getContentText().slice(0, 200));
  return r;
}
function prune_(f, keep) {
  const all = []; const it = f.getFiles(); while (it.hasNext()) all.push(it.next());
  all.sort((a, b) => b.getDateCreated() - a.getDateCreated()).slice(keep).forEach(x => x.setTrashed(true));
}

function hourly() {
  const root = folder_(FOLDER), dbF = folder_('database', root), filesF = folder_('files', root);
  const props = PropertiesService.getScriptProperties();
  const man = JSON.parse(get_('/api/offsite/manifest?since=' + (props.getProperty('since') || 0)).getContentText());

  // 1. database backup (only when the store has a new one to offer)
  if (man.db && man.db.file && props.getProperty('lastDb') !== man.db.file) {
    const blob = get_('/api/offsite/db').getBlob();
    const mb = blob.getBytes().length / 1048576;
    if (mb > WARN_MB) MailApp.sendEmail(Session.getEffectiveUser().getEmail(), 'Store off-site backup is getting too big',
      'The store database copy is ' + mb.toFixed(1) + ' MB. Google Drive copies stop working at 50 MB. Ask Claude to split the off-site copy into parts.');
    dbF.createFile(blob.setName(man.db.file + '.gz'));
    props.setProperty('lastDb', man.db.file); prune_(dbF, KEEP_DB);
  }
  // 2. every new product photo / uploaded file (up to 400 per run; the rest next hour)
  let since = +(props.getProperty('since') || 0);
  for (const f of man.files || []) {
    const r = get_('/api/offsite/file/' + encodeURIComponent(f.id), true);
    if (r) filesF.createFile(r.getBlob().setName(f.id + ' - ' + (f.name || 'file')));
    since = Math.max(since, f.id); props.setProperty('since', String(since));
  }
}
