#!/usr/bin/env node
/**
 * build-win.js — the Windows installer, built ON WINDOWS (the PC), at a given commit.
 *
 *   node scripts/build-win.js <commit>
 *
 * Windows has to build its own: the backend ships its node_modules (better-sqlite3
 * and other native modules), and a build on the Mac would ship the Mac's binaries.
 * `scripts/release-all.js --win` runs this over ssh after fast-forwarding the PC's checkout,
 * then copies dist-electron/Briefcase-Setup-v<version>.exe back to the Mac.
 *
 * It refuses a checkout that is not exactly at <commit> or has changes: a version
 * names one commit, so both platforms must come from the same pushed commit.
 */
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { computeVersion } = require('./app-version');

const ROOT = path.join(__dirname, '..');
const want = process.argv[2];

function fail(message) {
  console.error(`\n[build-win] ${message}\n`);
  process.exit(1);
}
function run(cmd, cwd = ROOT) {
  console.log(`\n[build-win] $ ${cmd}`);
  try {
    execSync(cmd, { cwd, stdio: 'inherit' });
  } catch {
    fail(`failed: ${cmd}`);
  }
}
const out = (cmd) => execSync(cmd, { cwd: ROOT, encoding: 'utf8' }).trim();

if (process.platform !== 'win32') fail('run this on Windows: the backend ships native modules built for the machine that builds.');
if (!want) fail('say which commit: node scripts/build-win.js <commit>');
const head = out('git rev-parse HEAD');
if (!head.startsWith(want) && !want.startsWith(head)) fail(`the checkout is at ${head}, not ${want}`);
const dirty = out('git status --porcelain --untracked-files=no');
if (dirty) fail(`the checkout has changes; a release is built from a pushed commit only:\n${dirty}`);

const version = computeVersion();
console.log(`[build-win] Briefcase ${version} from ${head.slice(0, 7)}`);
run('npm install --no-audit --no-fund');                  // its postinstall installs backend/ (lockfiles are not tracked)
run('npm install --no-audit --no-fund', path.join(ROOT, 'frontend-v3'));
run('npm run package:win-x64');

const exe = path.join(ROOT, 'dist-electron', `Briefcase-Setup-v${version}.exe`);
if (!fs.existsSync(exe)) fail(`the build finished but ${exe} is not there`);
console.log(`\n[build-win] built ${exe}`);
