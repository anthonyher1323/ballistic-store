// npm test: runs the backup tests (full disk, and how many are kept) in temp folders.
// For the real full-disk case, mount a small disk (e.g. a 150 MB tmpfs) and run: node test/protect-disk.js /that/folder
import { spawnSync } from 'node:child_process';
let code = 0;
for (const f of ['test/protect-disk.js', 'test/protect-retention.js']) code = (spawnSync(process.execPath, [f], { stdio: 'inherit' }).status ?? 1) || code;
process.exit(code);
