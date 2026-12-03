#!/usr/bin/env node
// Refreshes vendor/bootleg-ui/ from bootleg-pod's contracts/ui/ (theme format, its test vectors, the standard themes).
//   node scripts/vendor-ui.mjs <path to a bootleg-pod checkout> [<source path> <vendor dir>]
// Also copies other contracts the same way: `contracts/devices bootleg-devices` (device profiles, 2026-11-28).
// The copy is taken from the checkout's HEAD commit, not its working files, and SOURCE.json records that commit and a
// sha256 per file. tests/themes.test.mjs fails when a vendored file no longer matches its hash: change the files in
// bootleg-pod, commit there, and run this again. There is no default path on purpose.
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { execFileSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const SOURCE_REPOSITORY = 'bootleg-pod', SOURCE_PATH = process.argv[3] || 'contracts/ui', DEST = process.argv[4] || 'bootleg-ui';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), dest = path.join(root, 'vendor', DEST), from = process.argv[2];
if (!from) { console.error('usage: node scripts/vendor-ui.mjs <path to a bootleg-pod checkout>'); process.exit(2); }
const git = (...args) => execFileSync('git', ['-C', from, ...args], { maxBuffer: 64 << 20 });
const commit = git('rev-parse', 'HEAD').toString().trim(), date = git('show', '-s', '--format=%cs', 'HEAD').toString().trim();
if (git('status', '--porcelain', '--', SOURCE_PATH).toString().trim()) { console.error(`${SOURCE_PATH} has uncommitted changes in ${from}: commit them first, so the copy matches a commit.`); process.exit(1); }
const names = git('ls-tree', '-r', '--name-only', 'HEAD', '--', SOURCE_PATH).toString().split('\n').filter(Boolean).map(n => n.slice(SOURCE_PATH.length + 1)).sort();
if (!names.length) { console.error(`no ${SOURCE_PATH} at ${commit} in ${from}`); process.exit(1); }
// only ever this script's own output directory: one folder directly under vendor/ that is new or carries its SOURCE.json
if (!/^[\w][\w.-]*$/.test(DEST) || (fs.existsSync(dest) && !fs.existsSync(path.join(dest, 'SOURCE.json')))) { console.error(`vendor/${DEST} was not made by this script; it is left alone`); process.exit(2); }
fs.rmSync(dest, { recursive: true, force: true });
const files = {};
for (const name of names) {
  const bytes = git('show', `HEAD:${SOURCE_PATH}/${name}`), out = path.join(dest, name);
  fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, bytes);
  files[name] = crypto.createHash('sha256').update(bytes).digest('hex');
}
fs.writeFileSync(path.join(dest, 'SOURCE.json'), JSON.stringify({ note: 'A copy. Never edit these files here: change them in the source repository and run scripts/vendor-ui.mjs.', repository: SOURCE_REPOSITORY, path: SOURCE_PATH, commit, date, files }, null, 2) + '\n');
console.log(`vendor/${DEST}: ${names.length} files from ${SOURCE_REPOSITORY} ${commit.slice(0, 7)} (${date})`);
