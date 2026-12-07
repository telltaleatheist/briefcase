#!/usr/bin/env node
/**
 * check-update.js — see a release the way an installed Briefcase will.
 *
 * Reads the live catalog (app-updater.json's addresses) with @owen/app-updater
 * itself, posing as an old version (0.0.0), once per platform
 * that is released: does the updater find the release, and the right file,
 * with a SHA256SUMS line? With --download it also downloads each file and
 * checks it against that line.
 *
 *   node scripts/check-update.js              # after --promote-only
 *   node scripts/check-update.js --download
 *   node scripts/check-update.js --win        # Windows too, once Briefcase releases for it
 *
 * A candidate (not yet promoted) is invisible to the updater, which is the
 * point of a candidate; this reports it as "not offered" and says so.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const PLATFORMS = [
  { platform: 'darwin', arch: 'arm64', label: 'Mac (Apple silicon)' },
  ...(process.argv.includes('--win') ? [{ platform: 'win32', arch: 'x64', label: 'Windows' }] : []),
];

async function main() {
  const { AppUpdater, loadCatalog, appEntry, findLatest } = await import('@owen/app-updater');
  const settings = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app-updater.json'), 'utf8'));
  const download = process.argv.includes('--download');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-check-update-'));
  let bad = 0;
  try {
    const loaded = await loadCatalog(settings.catalogs, path.join(dir, 'catalog.json'));
    const app = appEntry(loaded.catalog, settings.app, loaded.from);
    console.log(`catalog: ${loaded.from} (revision ${loaded.catalog.revision}) -> ${app.repo}`);
    for (const f of loaded.failures) console.log(`  (an address failed first: ${f})`);

    const newest = await findLatest(loaded.catalog.homes, app, { platform: 'darwin', arch: 'arm64' });
    if (!newest.release) {
      console.log('No promoted release with a Mac DMG and SHA256SUMS. Promote one with: node scripts/publish-update.js --promote-only');
      process.exit(1);
    }
    // Any older version will do; the release before may be N.0.0 itself, with nothing below it in the same major.
    const before = '0.0.0';
    console.log(`newest promoted release: ${newest.release.tag} (checking as ${before})`);

    for (const p of PLATFORMS) {
      const u = new AppUpdater({
        settings, currentVersion: before, dir: path.join(dir, p.platform), platform: p.platform, arch: p.arch,
        target: { kind: 'unsupported', reason: 'a check, not an install' }, quit: () => {},
      });
      const c = await u.check();
      if (!c.release) {
        bad++;
        console.log(`  ${p.label}: NOT offered${c.skipped ? ` (${c.skipped.tag}: ${c.skipped.reason})` : ''}`);
        continue;
      }
      let line = `  ${p.label}: offered ${c.release.tag}, ${c.release.file.name}`;
      if (download) {
        await u.download(c.release);
        line += ', downloaded and matches SHA256SUMS';
      }
      console.log(line);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (bad) process.exit(1);
}

main().catch((err) => {
  console.error(`check-update: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
