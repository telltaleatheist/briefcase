import { Injectable, signal } from '@angular/core';
import { Observable, Subject } from 'rxjs';
import { DownloadQuality } from './add-defaults.service';
import { PipelineStep } from './pipeline-presets.service';

/** Links to download, from the Add sheet. */
export interface AddDownloadsPayload {
  items: {
    url: string;
    name: string;
    /** Download height cap; 'best'/absent keeps the per-site default format. */
    quality: DownloadQuality;
    /** The recipe's steps (fix-aspect / normalize / transcribe / ai-analyze),
     *  in run order, with every option. The download-import task is put first
     *  downstream. */
    steps: PipelineStep[];
    /** Seconds to remove from the START after download (0/undefined = none).
     *  Set on QueueJob.trimStartTime and cut by an export-clip after download. */
    trimStartSeconds?: number;
    /** Seconds to remove from the END after download: a duration cut off the
     *  tail (NOT a timestamp), resolved against the file's real duration by the
     *  backend. Maps to QueueJob.trimEndTime → trimEndSeconds. */
    trimEndSeconds?: number;
    /** A live link keeps recording until it ends or is stopped from the queue. */
    keepRecordingLive?: boolean;
    /** What the Add sheet's lookup already found, so it isn't looked up again. */
    meta?: { title: string; durationSeconds: number | null; thumbnail: string | null };
  }[];
  /** Start them now (Download N); otherwise they wait for Start (Add to Queue). */
  start?: boolean;
}

/**
 * Actions the shell toolbar can ask the workspace (library-page) to perform.
 * The workspace owns the handlers/modals; the shell just dispatches.
 */
export type WorkspaceAction =
  // Import files (by path) into the library, then stage the recipe's steps for
  // them; `start` also starts those jobs.
  | { type: 'importFiles'; paths: string[]; steps: PipelineStep[]; start: boolean }
  | { type: 'submitDownloads'; payload: AddDownloadsPayload }
  // Save the pages at these links as web archives
  | { type: 'captureWebpages'; urls: string[] }
  // Open Scout. With no videoId, opens the current selection; with one, opens
  // that specific item (e.g. a connected item from the inspector).
  | { type: 'openEditor'; videoId?: string }
  // Reveal a specific item in the library cascade (scroll + highlight).
  | { type: 'locateVideo'; videoId: string }
  | { type: 'viewInfo' }
  // Show the single selected item's file in Finder
  | { type: 'revealSelection' }
  | { type: 'transcribeSelection' }
  // Align the words of the selection's transcripts (Crucible's aligner)
  | { type: 'alignWordsSelection' }
  | { type: 'analyzeSelection' }
  // Queue the chosen pipeline steps, in order, for every selected video;
  // `start` also starts those jobs (Run now), else they wait for Start.
  | { type: 'processSelection'; steps: PipelineStep[]; start?: boolean }
  // Rewrite the pipeline steps + trim of already-staged (pending) jobs, in
  // place — the queue-page inspector's per-job config Save (no submit).
  | {
      type: 'updatePendingJobs';
      jobIds: string[];
      steps: PipelineStep[];
      trimStartSeconds: number | null;
      trimEndSeconds: number | null;
    }
  // Inspector: add the current selection to a collection ("tab")
  | { type: 'addSelectionToTab'; tabId: string }
  | { type: 'createTabWithSelection' };

/**
 * Shell → workspace action channel.
 *
 * The toolbar (shell) dispatches; the persistent LibraryPageComponent
 * subscribes (takeUntilDestroyed) and routes each action to its existing
 * handlers. Mirrors the libraryManagerRequested pattern from Phase 1 but
 * typed and multi-action.
 */
@Injectable({ providedIn: 'root' })
export class WorkspaceActionsService {
  private actionsSubject = new Subject<WorkspaceAction>();

  /** Stream of dispatched actions (consumed by the workspace host). */
  readonly actions$: Observable<WorkspaceAction> = this.actionsSubject.asObservable();

  dispatch(action: WorkspaceAction): void {
    this.actionsSubject.next(action);
  }

  /**
   * Shell-internal coordination: the toolbar's ⚡ Process button asks the
   * inspector to reveal its Process config section (scroll it into view and
   * briefly highlight it). Counter signal; the inspector reacts to bumps.
   */
  readonly processConfigRevealRequested = signal(0);

  revealProcessConfig(): void {
    this.processConfigRevealRequested.update(n => n + 1);
  }
}
