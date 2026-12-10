import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ComponentManagerService } from './component-manager.service';
import type { Manifest } from './component.types';

/** A config dir under a temp APPDATA (the constructor's first choice on every platform). */
function setup(installed: Record<string, { dir: string; sha256: string; version?: string }>, folders: string[]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-components-'));
  const components = path.join(root, 'briefcase', 'components');
  fs.mkdirSync(components, { recursive: true });
  for (const f of folders) {
    fs.mkdirSync(path.join(components, f), { recursive: true });
    fs.writeFileSync(path.join(components, f, 'bin'), '');
  }
  const records: Record<string, unknown> = {};
  for (const [id, r] of Object.entries(installed)) {
    records[id] = { id, kind: 'binary', dir: path.join(components, r.dir), entry: 'bin', sha256: r.sha256, bytes: 1, installedAt: 'x', version: r.version };
  }
  fs.writeFileSync(path.join(components, 'installed.json'), JSON.stringify({ components: records }));
  const before = process.env.APPDATA;
  process.env.APPDATA = root;
  const service = new ComponentManagerService({ emit: () => true } as any);
  process.env.APPDATA = before;
  return { root, components, service };
}

function manifest(ytSha: string, ffSha: string): Manifest {
  const art = (sha: string, version?: string) => [{ platform: process.platform as any, arch: 'universal' as const, url: 'u', sha256: sha, bytes: 1, entry: 'bin', version }];
  return {
    schemaVersion: 1,
    components: [
      { id: 'yt-dlp', name: 'yt-dlp', kind: 'binary', required: true, artifacts: art(ytSha, '2026.12.06') },
      { id: 'ffmpeg-tools', name: 'ffmpeg', kind: 'binary', required: true, artifacts: art(ffSha) },
    ],
  };
}

describe('component updates', () => {
  const made: string[] = [];
  afterAll(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

  it('replaces only what the manifest has a different archive of', async () => {
    const { root, service } = setup(
      { 'yt-dlp': { dir: 'yt-dlp', sha256: 'aaaa' }, 'ffmpeg-tools': { dir: 'ffmpeg-tools', sha256: 'ffff' } },
      ['yt-dlp', 'ffmpeg-tools'],
    );
    made.push(root);
    jest.spyOn(service, 'getManifest').mockResolvedValue(manifest('bbbb', 'ffff'));
    const install = jest.spyOn(service, 'install').mockResolvedValue();
    await service.refreshOutdated();
    expect(install.mock.calls).toEqual([['yt-dlp']]);
  });

  it('keeps going, and keeps the old copy, when an update fails', async () => {
    const { root, service } = setup(
      { 'yt-dlp': { dir: 'yt-dlp', sha256: 'aaaa' }, 'ffmpeg-tools': { dir: 'ffmpeg-tools', sha256: 'eeee' } },
      ['yt-dlp', 'ffmpeg-tools'],
    );
    made.push(root);
    jest.spyOn(service, 'getManifest').mockResolvedValue(manifest('bbbb', 'ffff'));
    const install = jest.spyOn(service, 'install').mockRejectedValueOnce(new Error('offline')).mockResolvedValue();
    await expect(service.refreshOutdated()).resolves.toBeUndefined();
    expect(install.mock.calls).toEqual([['yt-dlp'], ['ffmpeg-tools']]);
  });

  it('does nothing when the manifest cannot be had', async () => {
    const { root, service } = setup({ 'yt-dlp': { dir: 'yt-dlp', sha256: 'aaaa' } }, ['yt-dlp']);
    made.push(root);
    jest.spyOn(service, 'getManifest').mockRejectedValue(new Error('no manifest'));
    const install = jest.spyOn(service, 'install');
    await expect(service.refreshOutdated()).resolves.toBeUndefined();
    expect(install).not.toHaveBeenCalled();
  });

  it('at start, removes only replaced folders of its own components', () => {
    const { root, components, service } = setup(
      { 'yt-dlp': { dir: 'yt-dlp@bbbbbbbbbbbb', sha256: 'bbbb' }, 'ffmpeg-tools': { dir: 'ffmpeg-tools', sha256: 'ffff' } },
      ['yt-dlp', 'yt-dlp@aaaaaaaaaaaa', 'yt-dlp@bbbbbbbbbbbb', 'ffmpeg-tools', 'nomic-embed-text-v1.5', 'whisper'],
    );
    made.push(root);
    service.onModuleInit();
    service.onModuleDestroy();
    const left = fs.readdirSync(components).filter((f) => !f.endsWith('.json') && !f.startsWith('.')).sort();
    expect(left).toEqual(['ffmpeg-tools', 'nomic-embed-text-v1.5', 'whisper', 'yt-dlp@bbbbbbbbbbbb']);
  });
});
