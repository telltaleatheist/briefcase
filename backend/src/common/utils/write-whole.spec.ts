import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writeWhole } from './write-whole';

describe('writeWhole', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-whole-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const listing = () => fs.readdirSync(dir).sort();

  it('writes under a hidden name with the same extension, then moves it into place', async () => {
    const target = path.join(dir, "2026-12-08 The news report and Trump's quote.mp4");
    let seen = '';
    await writeWhole(target, async (partial) => {
      seen = partial;
      expect(path.dirname(partial)).toBe(dir);
      expect(path.basename(partial).startsWith('.')).toBe(true);
      expect(path.extname(partial)).toBe('.mp4');
      expect(fs.existsSync(target)).toBe(false);
      fs.writeFileSync(partial, 'whole');
    });
    expect(fs.readFileSync(target, 'utf8')).toBe('whole');
    expect(fs.existsSync(seen)).toBe(false);
    expect(listing()).toEqual([path.basename(target)]);
  });

  it('removes the partial file and leaves the old target alone when the write fails', async () => {
    const target = path.join(dir, 'clip.mp4');
    fs.writeFileSync(target, 'old');
    await expect(writeWhole(target, async (partial) => {
      fs.writeFileSync(partial, 'half');
      throw new Error('ffmpeg exited with code 1');
    })).rejects.toThrow('ffmpeg exited with code 1');
    expect(listing()).toEqual(['clip.mp4']);
    expect(fs.readFileSync(target, 'utf8')).toBe('old');
  });

  it('fails when nothing was written', async () => {
    const target = path.join(dir, 'clip.mp4');
    await expect(writeWhole(target, async () => undefined)).rejects.toThrow('Nothing was written');
    expect(listing()).toEqual([]);
  });

  it('two writers of one target each make a whole file; the later one lands', async () => {
    const target = path.join(dir, 'clip.mp4');
    const slow = (text: string, ms: number) => writeWhole(target, async (partial) => {
      fs.writeFileSync(partial, text.slice(0, 3));
      await new Promise((r) => setTimeout(r, ms));
      fs.appendFileSync(partial, text.slice(3));
    });
    await Promise.all([slow('first-whole', 30), slow('second-whole', 60)]);
    expect(fs.readFileSync(target, 'utf8')).toBe('second-whole');
    expect(listing()).toEqual(['clip.mp4']);
  });
});
