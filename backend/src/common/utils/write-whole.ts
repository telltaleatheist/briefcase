import * as fs from 'fs';
import * as path from 'path';
import { randomBytes } from 'crypto';

/**
 * Write a file under a hidden name of its own beside `target`, and move it into
 * place only once it is whole. Nothing reading `target` (the import, the
 * player, a second export of the same thing) ever sees a half-written file,
 * and two writers of one target each make a whole file, the later one landing
 * last. On failure or cancel the partial file is removed and `target` is left
 * as it was.
 *
 * Why (2026-12-11): a Cut Room project exported twice 1.4 s apart ran two
 * ffmpegs writing straight into the same .mp4, and the import renamed it while
 * the second was still writing. The result was an MP4 with a duration and no
 * tracks, which nothing could play.
 *
 * The temporary name is short (a title near the 255-byte limit plus a suffix
 * would be too long) and keeps the extension, which ffmpeg picks its format
 * by. It starts with a dot, so library scans skip it.
 */
export async function writeWhole<T>(target: string, write: (partialPath: string) => Promise<T>): Promise<T> {
  const { dir, ext } = path.parse(target);
  const partial = path.join(dir, `.briefcase-writing-${randomBytes(6).toString('hex')}${ext}`);
  try {
    const result = await write(partial);
    if (!fs.existsSync(partial)) throw new Error(`Nothing was written for ${path.basename(target)}`);
    await fs.promises.rename(partial, target);
    return result;
  } catch (error) {
    await fs.promises.rm(partial, { force: true }).catch(() => undefined);
    throw error;
  }
}
