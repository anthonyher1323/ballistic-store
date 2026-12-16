// npm test: runs the backup / full-disk test in a temp folder.
// For the real full-disk case, mount a small disk (e.g. a 150 MB tmpfs) and run: node test/protect-disk.js /that/folder
import { spawnSync } from 'node:child_process';
const r = spawnSync(process.execPath, ['test/protect-disk.js'], { stdio: 'inherit' });
process.exit(r.status ?? 1);
