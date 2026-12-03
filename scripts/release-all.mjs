#!/usr/bin/env node
// One command for every release build: the visualizer package, the desktop app for this machine, and bootleg-pod
// (Linux handheld package and Android APK). Each repository builds itself with its own release-build script; this
// collects what they made into one folder with one manifest, and says plainly what was not built.
//
//   npm run release:all -- [options]            (= node scripts/release-all.mjs)
//     --only <list>          visualizer, desktop, pod (comma separated; default: all three)
//     --skip-tests           pass --skip-tests to each build (recorded as skipped, never as passed)
//     --vizualizer <dir>     bootleg-vizualizer checkout   (default: ../bootleg-vizualizer)
//     --pod <dir>            bootleg-pod checkout          (default: ../bootleg-pod)
//     --import <dir>         add a release/ folder built on another machine (Linux x64, Windows); repeatable
//     --out <dir>            where the collected builds go (default: release-all/)
//     --publish              after a clean, complete run: create the annotated tag v<version> and push it, which makes
//                            CI build and attach the desktop apps for all three systems to a public release.
//                            Always asks first, and refuses without a terminal.
//
// Before building it compares the visualizer copy in every consumer with the visualizer checkout
// (bootleg-vizualizer's bin/sync-consumers.mjs) and offers to re-vendor when they differ.
// Nothing is committed, tagged, or pushed without --publish. docs/RELEASING.md describes the whole process.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const MANIFEST_SCHEMA = 1;
const MANIFEST_NAME = 'release-manifest.json';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Every target a full release consists of, and where it comes from when this machine cannot build it.
const EXPECTED_TARGETS = [
  { component: 'bootleg-vizualizer', target: 'source', label: 'visualizer package' },
  { component: 'bootleg-desktop', target: 'macos-arm64', label: 'desktop · macOS arm64', elsewhere: 'run scripts/release-build.sh on a Mac' },
  { component: 'bootleg-desktop', target: 'linux-x64', label: 'desktop · Linux x64', elsewhere: 'run scripts/release-build.sh on an amd64 Linux machine, then --import its release/ folder' },
  { component: 'bootleg-desktop', target: 'windows-x64', label: 'desktop · Windows x64', elsewhere: 'run scripts/release-build.ps1 on Windows, then --import its release/ folder' },
  { component: 'bootleg-pod', target: 'linux-aarch64+armhf', label: 'pod · Linux handhelds (PortMaster zip)' },
  { component: 'bootleg-pod', target: 'android-arm64+armv7', label: 'pod · Android APK' },
];

function fail(message) { console.error(`release-all: ${message}`); process.exit(2); }

function parseArgs(argv) {
  const options = {
    only: ['visualizer', 'desktop', 'pod'], skipTests: false, publish: false, imports: [],
    vizualizer: path.resolve(root, '../bootleg-vizualizer'), pod: path.resolve(root, '../bootleg-pod'), out: path.join(root, 'release-all'),
  };
  const value = i => argv[i] ?? fail(`${argv[i - 1]} needs a value`);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--skip-tests') options.skipTests = true;
    else if (a === '--publish') options.publish = true;
    else if (a === '--only') options.only = value(++i).split(',');
    else if (a === '--vizualizer') options.vizualizer = path.resolve(value(++i));
    else if (a === '--pod') options.pod = path.resolve(value(++i));
    else if (a === '--import') options.imports.push(path.resolve(value(++i)));
    else if (a === '--out') options.out = path.resolve(value(++i));
    else fail(`unknown option ${a}`);
  }
  const unknown = options.only.filter(n => !['visualizer', 'desktop', 'pod'].includes(n));
  if (unknown.length) fail(`--only takes visualizer, desktop, pod (got ${unknown.join(', ')})`);
  if (options.publish && (options.only.length < 3 || options.skipTests)) fail('--publish needs the full run: no --only and no --skip-tests');
  return options;
}

function run(command, args, cwd) { return spawnSync(command, args, { cwd, stdio: 'inherit' }).status ?? 1; }
function capture(command, args, cwd) {
  const r = spawnSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  return { status: r.status ?? 1, out: (r.stdout ?? '').trim() };
}
function sha256(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }

// A question is only ever asked of a person: without a terminal the answer is "no".
async function ask(question) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) { console.log(`${question} (no terminal: taken as no)`); return ''; }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(question)).trim(); } finally { rl.close(); }
}

// ---- the visualizer copies in every consumer --------------------------------------------------------------------
function readVendorReport(vizualizer, extraArgs = []) {
  // this checkout is the bootleg being built, wherever it is (a worktree is not beside the visualizer checkout)
  const r = capture('node', ['bin/sync-consumers.mjs', '--json', '--path', `bootleg=${root}`, ...extraArgs], vizualizer);
  if (r.status > 1 || !r.out) return null;
  const report = JSON.parse(r.out);
  return report.schema === 1 ? report : null;
}

async function checkVendoredVisualizer(vizualizer) {
  if (!fs.existsSync(path.join(vizualizer, 'bin/sync-consumers.mjs'))) return { state: 'not-checked', note: `no bin/sync-consumers.mjs in ${vizualizer}` };
  console.log('\n== visualizer copies in the consumers');
  let report = readVendorReport(vizualizer);
  if (!report) return { state: 'not-checked', note: 'bin/sync-consumers.mjs did not produce a report' };
  const differing = () => report.consumers.filter(c => c.state !== 'in-sync' && c.state !== 'not-found');
  if (differing().length) {
    const answer = await ask(`\n${differing().map(c => c.id).join(', ')}: not the same as bootleg-vizualizer ${report.upstream.version}. Re-vendor now? A subtree consumer gets a commit (not pushed). [y/N] `);
    if (/^y(es)?$/i.test(answer)) report = readVendorReport(vizualizer, ['--apply']) ?? report;
    else console.log('Not re-vendoring; building with the copies as they are.');
  }
  const own = report.consumers.find(c => c.id === 'bootleg');
  return {
    state: differing().length ? 'out-of-sync' : 'in-sync', upstreamVersion: report.upstream.version,
    bootlegCopy: own ? { state: own.state, version: own.version, packs: own.packs } : null,
    consumers: report.consumers.map(c => ({ id: c.id, state: c.state, version: c.version, packs: c.packs, note: c.note })),
  };
}

// ---- building and collecting ------------------------------------------------------------------------------------
function buildComponent(name, options) {
  const where = { visualizer: [options.vizualizer, 'bin/release-build.sh'], desktop: [root, 'scripts/release-build.sh'], pod: [options.pod, 'scripts/release-build.sh'] }[name];
  const [dir, script] = where;
  if (!fs.existsSync(path.join(dir, script))) return { name, dir, state: 'not-found', note: `${script} not found in ${dir}` };
  console.log(`\n================ ${name}: ${path.join(dir, script)}`);
  const status = run('bash', [script, ...(options.skipTests ? ['--skip-tests'] : [])], dir);
  return { name, dir, state: status === 0 ? 'built' : 'failed', note: status === 0 ? '' : `exit ${status}` };
}

// Reads a release/ folder, checks every file against its recorded hash, and copies the files into the out folder.
function collect(releaseDir, outDir, origin, hasFailed = false) {
  const manifestPath = path.join(releaseDir, MANIFEST_NAME);
  if (!fs.existsSync(manifestPath)) return { origin, releaseDir, problem: `no ${MANIFEST_NAME} in ${releaseDir}` };
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.schema !== MANIFEST_SCHEMA) return { origin, releaseDir, problem: `manifest schema ${manifest.schema} is not ${MANIFEST_SCHEMA}` };
  const entry = { origin, releaseDir, manifest, problem: manifest.result === 'complete' ? '' : `the build did not complete (result: ${manifest.result})` };
  if (entry.problem) return entry;
  // a build that stopped before it cleared its release/ folder leaves an earlier run's "complete" manifest there
  if (hasFailed) return { origin, releaseDir, problem: 'the build failed; what is in its release/ folder is from an earlier run and was not collected' };
  for (const artifact of manifest.artifacts) {
    const source = path.join(releaseDir, path.basename(artifact.file));
    if (!fs.existsSync(source)) return { ...entry, problem: `${artifact.file} is listed but missing` };
    if (sha256(source) !== artifact.sha256) return { ...entry, problem: `${artifact.file} does not match its recorded sha256` };
    fs.copyFileSync(source, path.join(outDir, path.basename(artifact.file)));
  }
  return entry;
}

function prepareOutDir(outDir) {
  // Only a folder this script made (it holds our manifest) or an empty one is ever cleared.
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length && !fs.existsSync(path.join(outDir, MANIFEST_NAME))) fail(`${outDir} exists and was not made by this script; move it away or pass --out`);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
}

// ---- publishing -------------------------------------------------------------------------------------------------
async function publish(version, isRunClean) {
  console.log('\n== publish');
  const git = (...args) => capture('git', args, root);
  const tag = `v${version}`;
  const refuse = reason => { console.error(`release-all: not publishing: ${reason}`); return false; };
  if (!isRunClean) return refuse('this run was not complete and clean (see the table above)');
  if (!process.stdin.isTTY || !process.stdout.isTTY) return refuse('there is no terminal to confirm on');
  if (git('status', '--porcelain').out) return refuse('the working tree has uncommitted changes');
  if (git('rev-parse', '--verify', '--quiet', `refs/tags/${tag}`).status === 0) return refuse(`the tag ${tag} already exists; a published version is never changed`);
  if (run('node', ['scripts/check-version.mjs'], root) !== 0) return refuse('the version check failed');
  const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
  if (!changelog.includes(`## [${version}]`)) return refuse(`CHANGELOG.md has no entry for ${version}`);
  if (run('git', ['fetch', '--quiet', 'origin'], root) !== 0) return refuse('could not reach origin');
  if (git('ls-remote', '--tags', 'origin', tag).out) return refuse(`origin already has the tag ${tag}`);
  const head = git('rev-parse', 'HEAD').out;
  if (run('git', ['merge-base', '--is-ancestor', head, 'origin/main'], root) !== 0) return refuse('this commit is not on origin/main yet; push the branch first, then run again');

  const pushTargets = git('remote', 'get-url', '--push', '--all', 'origin').out.split('\n');
  console.log(`\nThis creates the annotated tag ${tag} on ${head.slice(0, 7)} and pushes it to:`);
  for (const url of pushTargets) console.log(`  ${url}`);
  console.log('CI then builds the desktop app for macOS, Linux and Windows and attaches the builds to a public release.\nA published version cannot be taken back.');
  if ((await ask(`Type ${tag} to publish, anything else to stop: `)) !== tag) return refuse('not confirmed');
  if (run('git', ['tag', '-a', tag, '-m', `bootleg ${version}`], root) !== 0) return refuse('git tag failed');
  if (run('git', ['push', 'origin', tag], root) !== 0) return refuse(`the push failed; the tag ${tag} exists locally only`);
  console.log(`Pushed ${tag}. Watch the CI run; the release appears when all three desktop builds pass.`);
  return true;
}

const COMPONENT_OF = { visualizer: 'bootleg-vizualizer', desktop: 'bootleg-desktop', pod: 'bootleg-pod' };
const DESKTOP_TARGET_OF_HOST = { 'darwin-arm64': 'macos-arm64', 'linux-x86_64': 'linux-x64', 'windows-x64': 'windows-x64' };
const LOCAL_HOST = `${process.platform}-${process.arch === 'x64' ? 'x86_64' : process.arch}`;   // the form `uname` gives the build scripts
function producesTarget(manifest, target) { return manifest.component !== 'bootleg-desktop' || DESKTOP_TARGET_OF_HOST[manifest.host] === target; }

// ---- main -------------------------------------------------------------------------------------------------------
const options = parseArgs(process.argv.slice(2));
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
prepareOutDir(options.out);

const vendored = await checkVendoredVisualizer(options.vizualizer);
const builds = options.only.map(name => buildComponent(name, options));
const collected = [
  ...builds.filter(b => b.state !== 'not-found').map(b => collect(path.join(b.dir, 'release'), options.out, 'built here', b.state === 'failed')),
  ...options.imports.map(dir => collect(dir, options.out, 'imported')),
];

const desktopCommit = collected.find(c => c.origin === 'built here' && c.manifest?.component === 'bootleg-desktop')?.manifest.commit
  ?? capture('git', ['rev-parse', 'HEAD'], root).out;
const rows = EXPECTED_TARGETS.map(expected => {
  for (const entry of collected) {
    const artifact = entry.manifest?.component === expected.component && !entry.problem && entry.manifest.artifacts.find(a => a.target === expected.target);
    if (!artifact) continue;
    const m = entry.manifest;
    const skipped = m.steps.filter(s => s.status !== 'pass').map(s => `${s.name} ${s.status}`);
    const isOtherCommit = expected.component === 'bootleg-desktop' && m.commit !== desktopCommit;
    const notes = [m.dirty ? 'modified tree' : '', isOtherCommit ? `from another commit (${m.commit.slice(0, 7)})` : '', ...skipped].filter(Boolean);
    return { ...expected, state: entry.origin, file: artifact.file, version: m.version, commit: m.commit, dirty: m.dirty, sha256: artifact.sha256, notes };
  }
  // a failed build only counts against the targets its own host produces; the others are simply not built
  const failed = collected.find(c => c.problem && c.manifest?.component === expected.component && producesTarget(c.manifest, expected.target));
  const build = builds.find(b => COMPONENT_OF[b.name] === expected.component);
  const hasNoManifest = build?.state === 'failed' && !fs.existsSync(path.join(build.dir, 'release', MANIFEST_NAME));
  const isBuildFailed = hasNoManifest && producesTarget({ component: expected.component, host: LOCAL_HOST }, expected.target);
  if (failed || isBuildFailed) {
    const failedSteps = (failed?.manifest.steps ?? []).filter(s => s.status === 'fail').map(s => `${s.name} failed`);
    return { ...expected, state: 'FAILED', notes: failedSteps.length ? failedSteps : [failed?.problem ?? `build failed (${build.note})`] };
  }
  return { ...expected, state: 'NOT BUILT', notes: [build?.state === 'not-found' ? build.note : expected.elsewhere ?? 'not requested in this run'] };
});
const problems = collected.filter(c => c.problem && !c.manifest).map(c => `${c.releaseDir}: ${c.problem}`);

const combined = {
  schema: MANIFEST_SCHEMA, component: 'bootleg-release', version, commit: desktopCommit, builtAt: new Date().toISOString(),
  vendoredVisualizer: vendored, targets: rows.map(({ label, elsewhere, ...row }) => row), problems,
};
fs.writeFileSync(path.join(options.out, MANIFEST_NAME), JSON.stringify(combined, null, 2) + '\n');

console.log(`\n================ release builds → ${options.out}`);
for (const row of rows) console.log(`${row.label.padEnd(40)} ${row.state.padEnd(11)} ${[row.version, row.file, ...row.notes].filter(Boolean).join(' · ')}`);
const own = vendored.bootlegCopy;
console.log(`${'visualizer copies in the consumers'.padEnd(40)} ${vendored.state.padEnd(11)} ${own ? `bootleg carries ${own.version}, ${own.packs} packs; upstream is ${vendored.upstreamVersion}` : vendored.note ?? ''}`);
for (const problem of problems) console.log(`problem: ${problem}`);

const isAnyFailed = rows.some(r => r.state === 'FAILED') || problems.length > 0;
const isRunClean = !isAnyFailed && vendored.state === 'in-sync'
  && rows.filter(r => r.state === 'built here').every(r => !r.dirty && r.notes.length === 0)
  && rows.some(r => r.component === 'bootleg-desktop' && r.state === 'built here') && rows.filter(r => !r.elsewhere).every(r => r.state === 'built here');
if (options.publish && !(await publish(version, isRunClean))) process.exit(1);
process.exit(isAnyFailed ? 1 : 0);
