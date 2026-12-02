import { Injectable, signal } from '@angular/core';
import { CopiedClips, NO_COPIED } from './cut-room-model';

/**
 * The Cut Room's clipboard: the clips Cmd-C or Cmd-X last took (storyline clips in play order,
 * with the joins between them and the clips connected to them, and any connected clips taken on
 * their own: see copySelection), for Cmd-V into any project, in this video's Cut Room or
 * another's, while the app is open. In the app only: the system clipboard is left to text.
 */
@Injectable({ providedIn: 'root' })
export class CutRoomClipboard {
  readonly clips = signal<CopiedClips>(NO_COPIED);

  set(copied: CopiedClips): void {
    this.clips.set({ clips: copied.clips.map(c => ({ ...c })), connected: copied.connected.map(c => ({ ...c })) });
  }
}
