import { execFile } from 'child_process';
import * as fs from 'fs';

/** macOS's own command-line Trash (macOS 15 and later): silent, and the file can be put back from the Trash. */
const MAC_TRASH = '/usr/bin/trash';

/** Whether this machine can move files to the Trash (so a replaced file stays recoverable). */
export function canTrash(): boolean {
  return process.platform === 'darwin' && fs.existsSync(MAC_TRASH);
}

/** Move a file to the Trash. Throws when it can't be (never deletes instead). */
export function trashFile(filePath: string): Promise<void> {
  if (!canTrash()) return Promise.reject(new Error('this machine has no Trash Briefcase can use'));
  return new Promise((resolve, reject) => {
    execFile(MAC_TRASH, [filePath], (error, _stdout, stderr) => {
      if (error) reject(new Error(`could not move ${filePath} to the Trash: ${stderr?.toString().trim() || error.message}`));
      else resolve();
    });
  });
}
