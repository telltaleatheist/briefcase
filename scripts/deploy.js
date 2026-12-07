#!/usr/bin/env node
/**
 * deploy.js — after a change, put it in front of every installed Briefcase. One command, on the Mac:
 *
 *   npm run deploy                         # notes from the commits since the last release
 *   npm run deploy -- --notes notes.md     # your own notes (Markdown), shown in the Update dialog
 *   npm run deploy -- --dry-run            # say what it would release, and with which notes; do nothing
 *
 * 1. Refuses uncommitted changes to tracked files (commit them first) and any branch but main.
 * 2. Pushes main when it is ahead of origin (a release is built from a pushed commit).
 * 3. Writes the release notes from the commit subjects since the last release, unless --notes names a file.
 * 4. Runs scripts/release-all.js --promote: the signed, notarized DMG, published, promoted, checked the way an
 *    installed copy sees it, and the /tools download refreshed. About 10-15 minutes, mostly Apple's notary.
 *
 * Installed copies then show "Update X" at their next start, or at once from Check for updates. docs/RELEASING.md
 * has the rest (candidates, taking a release back, Windows).
 */
const { execFileSync, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const valueOf = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const DRY = has('--dry-run');

function fail(message) {
  console.error(`\n[deploy] ${message}\n`);
  process.exit(1);
}
const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim();

if (process.platform !== 'darwin') fail('deploy from the Mac: only a Mac can sign and notarize the Mac app.');
if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') fail('deploy from main.');
const dirty = git('status', '--porcelain', '--untracked-files=no');
if (dirty) fail(`commit these first; a release is built from a pushed commit only:\n${dirty}`);

git('fetch', '--quiet', '--tags', 'origin');
const behind = Number(git('rev-list', '--count', 'HEAD..origin/main'));
const ahead = Number(git('rev-list', '--count', 'origin/main..HEAD'));
if (behind > 0 && ahead > 0) fail(`main and origin/main have both moved (${ahead} here, ${behind} there); merge or rebase first.`);

// The last release: the newest tag of the form vX.Y.Z reachable from here.
let last = null;
try {
  last = git('describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*.[0-9]*.[0-9]*', 'HEAD');
} catch {
  // no release yet
}
const range = last ? `${last}..HEAD` : 'HEAD';
const subjects = git('log', '--no-merges', '--format=%s', range).split('\n').filter(Boolean);
if (last && subjects.length === 0 && behind === 0) fail(`nothing to deploy: HEAD is ${last}.`);

const version = execFileSync(process.execPath, [path.join(__dirname, 'app-version.js')], { cwd: ROOT, encoding: 'utf8' }).trim();

let notesFile = valueOf('--notes');
if (notesFile) {
  if (!fs.existsSync(notesFile)) fail(`no notes file at ${notesFile}`);
  notesFile = path.resolve(notesFile);
} else {
  // "feat(cutroom): a project is named…" -> "A project is named…". Features first.
  const tidy = (s) => {
    const body = s.replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, '');
    return body.charAt(0).toUpperCase() + body.slice(1);
  };
  const feats = subjects.filter((s) => /^feat(\(|:|!)/.test(s)).map(tidy);
  const rest = subjects.filter((s) => !/^feat(\(|:|!)/.test(s)).map(tidy);
  const lines = [...feats, ...rest].map((s) => `- ${s}`);
  const text = lines.length > 0 ? `${lines.join('\n')}\n` : `Briefcase ${version}.\n`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-deploy-'));
  process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
  notesFile = path.join(tmp, `notes-${version}.md`);
  fs.writeFileSync(notesFile, text);
}

console.log(`[deploy] Briefcase ${version}${last ? `, ${subjects.length} commit(s) since ${last}` : ''}`);
console.log(`[deploy] notes (${notesFile}):\n${fs.readFileSync(notesFile, 'utf8').replace(/^/gm, '    ')}`);

if (DRY) {
  console.log(`[deploy] dry run: ${ahead > 0 ? `would push ${ahead} commit(s), then ` : ''}would build, publish and promote ${version}.`);
  process.exit(0);
}

if (ahead > 0) {
  console.log(`[deploy] pushing ${ahead} commit(s) to origin/main`);
  execFileSync('git', ['push', '--quiet', 'origin', 'main'], { cwd: ROOT, stdio: 'inherit' });
}

try {
  execSync(`node scripts/release-all.js --promote --notes ${JSON.stringify(notesFile)}`, { cwd: ROOT, stdio: 'inherit' });
} catch {
  fail('the release stopped; the lines above say where. A candidate that was published but not promoted is invisible to every copy, so deploy again once it is fixed.');
}
console.log(`\n[deploy] ${version} is out. Installed copies show "Update ${version}" at their next start, or at once from Check for updates.`);
