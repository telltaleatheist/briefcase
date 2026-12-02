import { Injectable, signal } from '@angular/core';
import { ProjectClip } from './cut-room-model';

/**
 * The Cut Room's clipboard: the clips Cmd-C or Cmd-X last took (in play order, with the joins
 * between them), for Cmd-V into any project, in this video's Cut Room or another's, while the
 * app is open. In the app only: the system clipboard is left to text.
 */
@Injectable({ providedIn: 'root' })
export class CutRoomClipboard {
  readonly clips = signal<readonly ProjectClip[]>([]);

  set(clips: readonly ProjectClip[]): void {
    this.clips.set(clips.map(c => ({ ...c })));
  }
}
