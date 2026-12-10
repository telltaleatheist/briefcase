#!/usr/bin/env node
/**
 * Publish a newer yt-dlp to every Briefcase.
 *
 *   npm run binaries:ytdlp                      # the latest yt-dlp, Mac
 *   npm run binaries:ytdlp -- --version 2026.12.06
 *   npm run binaries:ytdlp -- --win             # Windows too
 *   npm run binaries:ytdlp -- --dry-run         # build and check, upload nothing
 *
 * YouTube breaks old yt-dlp versions regularly; this keeps Briefcase's current.
 * It takes yt-dlp's own release (the onedir .zip builds, which start at once),
 * checks it against yt-dlp's SHA2-256SUMS, repacks it in the layout Briefcase
 * installs (yt-dlp_macos_dir/, yt-dlp_win_dir/), runs it once (Mac), then
 * uploads it to the binaries-v1 release under a versioned name and points the
 * published manifest.json at it. Nothing else in the manifest changes (it still
 * lists what older builds use).
 *
 * Every Briefcase compares its installed yt-dlp with the manifest about 30 s
 * after it starts and installs the newer one in the background
 * (ComponentManagerService.refreshOutdated), so no app release is needed. The
 * repo's bundled fallback, assets/manifest.json, is updated to match: commit it.
 *
 * After an update, re-measure which YouTube clients work and reorder
 * backend/src/downloader/youtube-attempts.ts if they changed.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const REPO = 'telltaleatheist/briefcase';
const TAG = 'binaries-v1';
const BASE = `https://github.com/${REPO}/releases/download/${TAG}`;
const UPSTREAM = 'https://github.com/yt-dlp/yt-dlp/releases/download';
const BUNDLED = path.join(ROOT, 'assets', 'manifest.json');

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry-run');
const WIN = argv.includes('--win');
const FORCE = argv.includes('--force');
const versionArg = argv.includes('--version') ? argv[argv.indexOf('--version') + 1] : null;

/** What each platform takes from yt-dlp's release, and how Briefcase lays it out. */
const PLATFORMS = [
  { platform: 'darwin', arch: 'universal', upstream: 'yt-dlp_macos.zip', dir: 'yt-dlp_macos_dir', exe: 'yt-dlp_macos', file: (v) => `yt-dlp-darwin-universal-${v}.tar.gz` },
  ...(WIN ? [{ platform: 'win32', arch: 'x64', upstream: 'yt-dlp_win.zip', dir: 'yt-dlp_win_dir', exe: 'yt-dlp.exe', file: (v) => `yt-dlp-win32-x64-${v}.zip` }] : []),
];

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts }).toString().trim();
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const say = (line) => console.log(`[yt-dlp] ${line}`);

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-ytdlp-'));
process.on('exit', () => fs.rmSync(work, { recursive: true, force: true }));

function main() {
  const version = versionArg || run('gh', ['api', 'repos/yt-dlp/yt-dlp/releases/latest', '--jq', '.tag_name']);
  if (!/^\d{4}\.\d{2}\.\d{2}(\.\d+)?$/.test(version)) throw new Error(`not a yt-dlp version: ${version}`);

  run('gh', ['release', 'download', TAG, '--repo', REPO, '-p', 'manifest.json', '-D', work]);
  const published = JSON.parse(fs.readFileSync(path.join(work, 'manifest.json'), 'utf8'));
  const entry = (m) => {
    const c = (m.components || []).find((x) => x.id === 'yt-dlp');
    if (!c) throw new Error('the manifest has no yt-dlp component');
    return c;
  };

  const current = PLATFORMS.map((p) => entry(published).artifacts.find((a) => a.platform === p.platform)?.version ?? 'unversioned');
  say(`yt-dlp ${version}; the manifest has ${PLATFORMS.map((p, i) => `${p.platform} ${current[i]}`).join(', ')}`);
  if (!FORCE && current.every((v) => v === version)) {
    say('already published; nothing to do (--force to publish again)');
    return;
  }

  const sums = run('curl', ['-fsSL', `${UPSTREAM}/${version}/SHA2-256SUMS`]);
  const built = [];
  for (const p of PLATFORMS) {
    const zip = path.join(work, p.upstream);
    run('curl', ['-fsSL', '-o', zip, `${UPSTREAM}/${version}/${p.upstream}`]);
    const expected = sums.split('\n').map((l) => l.trim().split(/\s+/)).find(([, name]) => name === p.upstream)?.[0];
    if (!expected) throw new Error(`${p.upstream} is not in yt-dlp ${version}'s SHA2-256SUMS`);
    if (sha256(zip) !== expected) throw new Error(`${p.upstream} does not match yt-dlp's SHA2-256SUMS`);
    say(`${p.upstream}: checksum matches yt-dlp's`);

    const stage = path.join(work, `stage-${p.platform}`);
    const into = path.join(stage, p.dir);
    fs.mkdirSync(into, { recursive: true });
    run('unzip', ['-q', zip, '-d', into]);
    if (!fs.existsSync(path.join(into, p.exe))) throw new Error(`${p.upstream} has no ${p.exe} at its top`);

    if (p.platform === 'darwin' && process.platform === 'darwin') {
      run('xattr', ['-cr', into]);
      const said = run(path.join(into, p.exe), ['--version']);
      if (said !== version) throw new Error(`${p.exe} says it is ${said}, not ${version}`);
      say(`${p.exe} runs and says ${said}`);
    }

    const out = path.join(work, p.file(version));
    if (out.endsWith('.zip')) run('zip', ['-qr', '-X', out, p.dir], { cwd: stage });
    else run('tar', ['-czf', out, '-C', stage, p.dir]);
    built.push({ p, out, sha: sha256(out), bytes: fs.statSync(out).size });
    say(`${path.basename(out)}: ${(fs.statSync(out).size / 1e6).toFixed(1)} MB`);
  }

  // The same change to the published manifest and the bundled copy: only the
  // yt-dlp artifacts this run built.
  const point = (manifest) => {
    const c = entry(manifest);
    for (const b of built) {
      const art = {
        platform: b.p.platform,
        arch: b.p.arch,
        url: `${BASE}/${path.basename(b.out)}`,
        file: path.basename(b.out),
        sha256: b.sha,
        bytes: b.bytes,
        entry: `${b.p.dir}/${b.p.exe}`,
        version,
      };
      const i = c.artifacts.findIndex((a) => a.platform === b.p.platform);
      if (i >= 0) c.artifacts[i] = art;
      else c.artifacts.push(art);
    }
    return JSON.stringify(manifest, null, 2) + '\n';
  };
  const publishedText = point(published);
  const bundledText = point(JSON.parse(fs.readFileSync(BUNDLED, 'utf8')));

  if (DRY) {
    say('dry run: would upload ' + built.map((b) => path.basename(b.out)).join(', ') + ' and manifest.json, and rewrite assets/manifest.json');
    return;
  }

  // The archives first, so the manifest never names a file that is not there.
  for (const b of built) {
    run('gh', ['release', 'upload', TAG, b.out, '--repo', REPO, '--clobber']);
    const head = run('curl', ['-sSLI', '-o', '/dev/null', '-w', '%{http_code}', `${BASE}/${path.basename(b.out)}`]);
    if (head !== '200') throw new Error(`${path.basename(b.out)} uploaded but answers ${head}`);
    say(`uploaded ${path.basename(b.out)}`);
  }
  const manifestFile = path.join(work, 'manifest.json');
  fs.writeFileSync(manifestFile, publishedText);
  run('gh', ['release', 'upload', TAG, manifestFile, '--repo', REPO, '--clobber']);
  fs.writeFileSync(BUNDLED, bundledText);
  say(`manifest.json now names yt-dlp ${version}; every Briefcase updates at its next start`);
  say('assets/manifest.json updated: commit it');
}

try {
  main();
} catch (error) {
  console.error(`[yt-dlp] ${error.message}`);
  process.exit(1);
}
