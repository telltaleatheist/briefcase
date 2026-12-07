#!/usr/bin/env node
/**
 * publish-update.js — put a built Briefcase where its updater finds it.
 *
 * The updater (@owen/app-updater, electron/update/app-self-update.ts) reads the
 * catalog app-updater.json names (https://owenmorgan.com/apps/catalog.json),
 * whose Briefcase entry names where releases live (its homes and repo; GitHub's
 * telltaleatheist/briefcase today) and these file names:
 *
 *   windows    Briefcase-Setup-v<version>.exe       (package.json build.nsis.artifactName)
 *   mac-arm64  Briefcase-v<version>-mac-arm64.dmg   (build.dmg.artifactName)
 *
 * Each platform is published to the same tag, v<version> (version =
 * scripts/app-version.js, the one stamped into the build). The first creates
 * the release as a CANDIDATE (a prerelease, which no updater takes); each adds
 * its file and SHA256SUMS line. Promote it once every platform is up and
 * tested, and every Briefcase then offers it:
 *
 *   node scripts/publish-update.js --win [--notes notes.md] [--promote]
 *   node scripts/publish-update.js --mac [--notes notes.md] [--promote]
 *   node scripts/publish-update.js --promote-only            # promote v<version>
 *
 * Where the files go is the catalog's to say, not this script's: release-app
 * (the library's tool) publishes to every home the catalog gives Briefcase, so
 * moving releases is a catalog edit (Owen, 2026-12-07: "i want this to be a
 * configuration, not hardcoded"). A GitHub home uses the `gh` CLI and its login.
 *
 * scripts/publish-app.js is a different thing: the stable-named copies the
 * /tools download page links to.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const { computeVersion } = require('./app-version');

const ROOT = path.join(__dirname, '..');
const PKG = require(path.join(ROOT, 'package.json'));
const SETTINGS = JSON.parse(fs.readFileSync(path.join(ROOT, 'app-updater.json'), 'utf8'));
const CATALOG = SETTINGS.catalogs[0];
const VERSION = computeVersion();
const TAG = `v${VERSION}`;
const OUT_DIR = path.join(ROOT, PKG.build.directories.output);

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const valueOf = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };

function fail(message) {
  console.error(`[publish-update] ${message}`);
  process.exit(1);
}

const tool = path.join(path.dirname(require.resolve('@owen/app-updater/package.json')), 'bin', 'release-app.mjs');

if (has('--promote-only')) {
  execFileSync(process.execPath, [tool, 'promote', '--catalog', CATALOG, '--app', SETTINGS.app, '--tag', TAG], { stdio: 'inherit' });
  process.exit(0);
}

const which = has('--win') ? 'win' : has('--mac') ? 'mac' : has('--linux') ? 'linux' : null;
if (!which) fail('say --win, --mac or --linux (or --promote-only)');

const wanted = {
  win: [`Briefcase-Setup-v${VERSION}.exe`],
  mac: [`Briefcase-v${VERSION}-mac-arm64.dmg`],
  linux: [`Briefcase-v${VERSION}-x86_64.AppImage`],
}[which];
const files = wanted.map((n) => path.join(OUT_DIR, n)).filter((f) => fs.existsSync(f));
if (files.length === 0) {
  fail(`no ${wanted.join(' or ')} in ${OUT_DIR}. Build ${VERSION} first (a version names one commit, so build and publish from the same commit).`);
}

const toolArgs = ['publish', '--catalog', CATALOG, '--app', SETTINGS.app, '--tag', TAG];
if (valueOf('--notes')) toolArgs.push('--notes', valueOf('--notes'));
if (has('--promote')) toolArgs.push('--promote');
console.log(`[publish-update] ${files.map((f) => path.basename(f)).join(', ')} -> ${SETTINGS.app} ${TAG}, wherever ${CATALOG} says`);
execFileSync(process.execPath, [tool, ...toolArgs, ...files], { stdio: 'inherit' });
