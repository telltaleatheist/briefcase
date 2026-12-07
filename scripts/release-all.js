#!/usr/bin/env node
/**
 * release-all.js — build and publish Briefcase, from the Mac.
 *
 *   node scripts/release-all.js [--notes notes.md] [--promote] [--win | --win-only]
 *
 * The Mac is the platform Briefcase ships on today (Owen, 2026-12-07: "lets just
 * worry about getting the mac going"). Windows is wired but opt-in: --win also
 * builds and publishes the Windows Setup on the PC, --win-only builds only that.
 *
 * 1. This checkout must be clean and at origin/main: a version names one commit
 *    (scripts/app-version.js), so both installers come from the same, pushed commit.
 * 2. The signed, notarized Mac DMG (package:mac:signed), here.
 * 3. With --win: the Windows Setup, on the PC over ssh (scripts/build-win.js): the backend
 *    ships native modules, so Windows builds its own. The PC's checkout is
 *    fast-forwarded to the same commit first, and the Setup is copied back here.
 * 4. Both uploaded to v<version> as a candidate, wherever the catalog says.
 * 5. With --promote: promoted, checked the way an installed Briefcase sees it,
 *    and the stable-named copies for the /tools page uploaded (publish-app.js).
 *    Without it, promote later with: node scripts/publish-update.js --promote-only
 *
 * The PC is BRIEFCASE_WIN_HOST (an ssh alias, default `pc`) with its checkout at
 * BRIEFCASE_WIN_DIR (default C:/Users/tellt/Projects/briefcase). docs/RELEASING.md
 * has the whole procedure.
 */
const { execFileSync, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const WIN_HOST = process.env.BRIEFCASE_WIN_HOST || 'pc';
const WIN_DIR = (process.env.BRIEFCASE_WIN_DIR || 'C:/Users/tellt/Projects/briefcase').replace(/\\/g, '/');
const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const valueOf = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };

function fail(message) {
  console.error(`\n[release-all] ${message}\n`);
  process.exit(1);
}

function run(cmd, env = {}) {
  console.log(`\n[release-all] $ ${cmd}`);
  try {
    execSync(cmd, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } });
  } catch {
    fail(`failed: ${cmd}`);
  }
}

function out(cmd) {
  return execSync(cmd, { cwd: ROOT, encoding: 'utf8' }).trim();
}

/** A PowerShell command on the PC, in its checkout. Handed to ssh as one argument, so no local shell expands its `$`. */
function onPc(ps) {
  const remote = `cd '${WIN_DIR}'; ${ps}`;
  console.log(`\n[release-all] $ ssh ${WIN_HOST} ${remote}`);
  try {
    execFileSync('ssh', [WIN_HOST, remote], { cwd: ROOT, stdio: 'inherit' });
  } catch {
    fail(`failed on ${WIN_HOST}: ${remote}`);
  }
}

if (process.platform !== 'darwin') fail('run this on the Mac: only a Mac can sign and notarize the Mac app.');
const doMac = !has('--win-only');
const doWin = has('--win') || has('--win-only');
const notesFile = valueOf('--notes');
if (notesFile && !fs.existsSync(notesFile)) fail(`no notes file at ${notesFile}`);

run('git fetch --quiet origin');
const dirty = out('git status --porcelain --untracked-files=no');
if (dirty) fail(`the checkout has changes; a release is built from a pushed commit only:\n${dirty}`);
const remote = out('git rev-parse origin/main');
if (out('git rev-parse HEAD') !== remote) {
  run('git merge --ff-only origin/main');
  if (out('git rev-parse HEAD') !== remote) fail('could not fast-forward to origin/main');
}
const version = out('node scripts/app-version.js');
const outDir = path.join(ROOT, require(path.join(ROOT, 'package.json')).build.directories.output);
console.log(`\n[release-all] Briefcase ${version} from ${remote.slice(0, 7)}`);

if (doMac) {
  run('npm install --no-audit --no-fund');
  run('cd frontend-v3 && npm install --no-audit --no-fund');
  const after = out('git status --porcelain --untracked-files=no');
  if (after) fail(`installing changed tracked files (a lockfile out of date?); commit them and start again:\n${after}`);
  run('npm run package:mac:signed');
  const dmg = path.join(outDir, `Briefcase-v${version}-mac-arm64.dmg`);
  if (!fs.existsSync(dmg)) fail(`the Mac build finished but ${dmg} is not there`);
}

if (doWin) {
  onPc('git fetch --quiet origin; git merge --ff-only origin/main; if ($LASTEXITCODE) { exit 1 }');
  onPc(`node scripts/build-win.js ${remote}; exit $LASTEXITCODE`);
  const exe = `Briefcase-Setup-v${version}.exe`;
  fs.mkdirSync(outDir, { recursive: true });
  run(`scp ${WIN_HOST}:${WIN_DIR}/dist-electron/${exe} ${JSON.stringify(path.join(outDir, exe))}`);
}

const notes = notesFile ? ` --notes ${JSON.stringify(path.resolve(notesFile))}` : '';
if (doMac) run(`node scripts/publish-update.js --mac${notes}`);
if (doWin) run(`node scripts/publish-update.js --win${notes}`);

if (has('--promote')) {
  run('node scripts/publish-update.js --promote-only');
  run(`node scripts/check-update.js${doWin ? ' --win' : ''}`);
  if (doMac) run('node scripts/publish-app.js --mac');
  if (doWin) run('node scripts/publish-app.js --win');
  console.log(`\n[release-all] ${version} is released. Installed copies show Update on their next start, or at once from the title bar's Check for updates.`);
} else {
  console.log(`\n[release-all] ${version} is a candidate: nobody is offered it yet. Try it, then: node scripts/publish-update.js --promote-only`);
}
