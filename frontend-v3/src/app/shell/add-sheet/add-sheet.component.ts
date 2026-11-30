import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, output, signal, untracked, viewChild } from '@angular/core';
import { AddRow, addBlockReason } from '../../core/add-rows';
import { formatBytes } from '../../core/format';
import { AddDefaultsService, DownloadQuality, QUALITY_OPTIONS } from '../../core/stores/add-defaults.service';
import { AddSheetStore, AddSheetTab } from '../../core/stores/add-sheet.store';
import { PipelineStep } from '../../core/stores/pipeline-presets.service';
import { AddDownloadsPayload } from '../../core/stores/workspace-actions.service';
import { CrucibleStatusComponent } from '../../components/crucible-readiness/crucible-status.component';
import { ElectronService } from '../../services/electron.service';
import { FileImportService } from '../../services/file-import.service';
import { LibraryService } from '../../services/library.service';
import { UiButtonComponent, UiIconComponent, UiSegmentedControlComponent, type SegmentOption } from '../../ui';
import { ProcessConfigComponent } from '../inspector/process-config/process-config.component';
import { AddLinkRowComponent, AddRowChange } from './add-link-row.component';

/**
 * The Add sheet (⌘N, or the toolbar's Add): drops from the titlebar over the
 * dimmed window. Links: every pasted link becomes a row at once, with what its
 * lookup finds, its quality and trim, and for a live stream the switch to keep
 * recording. Files: a drop area and Choose Files. On the right, the recipe
 * that runs after each one lands. The footer says whether Crucible is there,
 * sets the quality for rows without their own, and adds it all up.
 *
 * Add to Queue puts them in the queue to wait for Start; Download N (Import N)
 * starts them now. Nothing else runs anything.
 *
 * A thin container over AddSheetStore: its intents go out to the shell, which
 * hands them to the workspace.
 */
@Component({
  selector: 'app-add-sheet',
  standalone: true,
  imports: [AddLinkRowComponent, CrucibleStatusComponent, ProcessConfigComponent, UiButtonComponent, UiIconComponent, UiSegmentedControlComponent],
  templateUrl: './add-sheet.component.html',
  styleUrl: './add-sheet.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:keydown.escape)': 'store.isOpen() && store.close()',
  },
})
export class AddSheetComponent {
  readonly store = inject(AddSheetStore);
  private readonly defaults = inject(AddDefaultsService);
  private readonly fileImport = inject(FileImportService);
  private readonly libraryService = inject(LibraryService);
  readonly desktop = inject(ElectronService).isElectron;

  readonly downloads = output<AddDownloadsPayload>();
  readonly importFiles = output<{ paths: string[]; steps: PipelineStep[]; start: boolean }>();
  readonly captureWebpages = output<string[]>();

  private readonly recipe = viewChild(ProcessConfigComponent);
  private readonly pasteBox = viewChild<ElementRef<HTMLTextAreaElement>>('pasteBox');

  readonly qualityOptions = QUALITY_OPTIONS;
  readonly tabs: SegmentOption[] = [
    { value: 'links', label: 'Links' },
    { value: 'files', label: 'Files' },
  ];
  readonly pasteText = signal('');
  readonly dropHover = signal(false);

  readonly libraryName = computed(() => this.libraryService.currentLibrary()?.name ?? 'the library');
  readonly onLinks = computed(() => this.store.tab() === 'links');
  readonly archive = computed(() => this.onLinks() && this.store.asWebArchive());

  /** The recipe's AI Analyze model is missing or can't run on the connected Crucible: why. */
  private readonly recipeProblem = computed(() => (this.archive() ? null : this.recipe()?.aiModelProblem() ?? null));

  /** Why nothing can be added yet, or null. */
  readonly blockReason = computed<string | null>(() => {
    if (this.onLinks()) return addBlockReason(this.store.rows()) ?? this.recipeProblem();
    if (!this.desktop) return 'Importing files needs the desktop app';
    if (this.store.files().length === 0) return 'Choose or drop files';
    return this.recipeProblem();
  });

  readonly count = computed(() => (this.onLinks() ? this.store.rows().length : this.store.files().length));

  /** "3 links · about 2.4 GB": the size only when every link has an estimate. */
  readonly summary = computed(() => {
    if (!this.onLinks()) {
      const n = this.store.files().length;
      return n === 0 ? '' : `${n} ${n === 1 ? 'file' : 'files'}`;
    }
    const { count, bytes, loading } = this.store.totals();
    if (count === 0) return '';
    const links = `${count} ${count === 1 ? 'link' : 'links'}`;
    if (loading > 0) return `${links} · looking up ${loading}`;
    return bytes !== null && bytes > 0 ? `${links} · about ${formatBytes(bytes)}` : links;
  });

  readonly startLabel = computed(() => {
    const n = this.count();
    const many = n > 1 ? ` ${n}` : '';
    if (this.archive()) return `Archive${many}`;
    return this.onLinks() ? `Download${many}` : `Import${many}`;
  });

  constructor() {
    // Opening on Links puts the cursor in the paste box, so ⌘V just works.
    effect(() => {
      if (this.store.isOpen() && this.onLinks()) {
        untracked(() => queueMicrotask(() => this.pasteBox()?.nativeElement.focus()));
      }
    });
  }

  setTab(value: string): void {
    this.store.tab.set(value as AddSheetTab);
  }

  setQuality(event: Event): void {
    this.store.quality.set((event.target as HTMLSelectElement).value as DownloadQuality);
  }

  onPasteInput(event: Event): void {
    this.pasteText.set((event.target as HTMLTextAreaElement).value);
  }

  onPaste(event: ClipboardEvent): void {
    const text = event.clipboardData?.getData('text') ?? '';
    if (this.store.addLinks(text) > 0) {
      event.preventDefault();
      this.clearBox();
    }
  }

  /** Enter (or leaving the box) makes rows of whatever links were typed. */
  commitTyped(event?: Event): void {
    event?.preventDefault();
    this.store.addLinks(this.pasteBox()?.nativeElement.value ?? this.pasteText());
    this.clearBox();
  }

  /**
   * Empty the paste box. The DOM value is cleared too: when the signal was
   * already '' at the last render, the [value] binding sees no change and
   * would leave the typed text in the box.
   */
  private clearBox(): void {
    const box = this.pasteBox()?.nativeElement;
    if (box) box.value = '';
    this.pasteText.set('');
  }

  onRowChange(row: AddRow, change: AddRowChange): void {
    switch (change.kind) {
      case 'quality':
        this.store.patch(row.id, { quality: change.quality });
        break;
      case 'trim':
        this.store.patch(row.id, { trimStart: change.start, trimEnd: change.end, trimInvalid: change.invalid });
        break;
      case 'live':
        this.store.patch(row.id, { keepRecording: change.on });
        break;
    }
  }

  async chooseFiles(): Promise<void> {
    const paths = await this.fileImport.openFileDialog();
    if (paths) this.store.addFiles(paths);
  }

  async onDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    this.dropHover.set(false);
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    const paths = await this.fileImport.getFilePathsFromFiles(files);
    this.store.addFiles(paths);
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    this.dropHover.set(true);
  }

  fileName(path: string): string {
    return path.split(/[\\/]/).pop() ?? path;
  }

  /** Add to Queue (`start` false) or Download N / Import N (`start` true). */
  submit(start: boolean): void {
    if (this.blockReason()) return;
    if (this.archive()) {
      this.captureWebpages.emit(this.store.rows().map(r => r.url));
    } else if (this.onLinks()) {
      this.downloads.emit({ items: this.downloadItems(), start });
      this.rememberChoices();
    } else {
      this.importFiles.emit({ paths: this.store.files(), steps: this.steps(), start });
    }
    this.store.clear();
    this.store.close();
  }

  private steps(): PipelineStep[] {
    return (this.recipe()?.composedSteps() ?? []).map(step => ({ type: step.type, config: { ...step.config } }));
  }

  private downloadItems(): AddDownloadsPayload['items'] {
    const footer = this.store.quality();
    return this.store.rows().map(row => {
      const ready = row.meta.state === 'ready' ? row.meta : null;
      const meta: NonNullable<AddDownloadsPayload['items'][number]['meta']> | undefined =
        ready ? { title: ready.title, durationSeconds: ready.durationSeconds, thumbnail: ready.thumbnail }
        // A link the lookup failed on is named by its URL; its download says what is wrong.
        : row.meta.state === 'failed' ? { title: row.url, durationSeconds: null, thumbnail: null }
        : undefined;
      return {
        url: row.url,
        name: '',
        quality: row.quality ?? footer,
        // Each job its own copy of the steps, so no two share a config object.
        steps: this.steps(),
        trimStartSeconds: row.trimStart ?? undefined,
        trimEndSeconds: row.trimEnd ?? undefined,
        keepRecordingLive: ready?.isLive && row.keepRecording ? true : undefined,
        meta,
      };
    });
  }

  /** Remember the footer's quality, and the trim when every link had the same one. */
  private rememberChoices(): void {
    const rows = this.store.rows();
    const trims = new Set(rows.map(r => `${r.trimStart ?? 0}|${r.trimEnd ?? 0}`));
    const update: Parameters<AddDefaultsService['update']>[0] = { quality: this.store.quality() };
    if (trims.size === 1) {
      const start = rows[0].trimStart ?? 0;
      const end = rows[0].trimEnd ?? 0;
      Object.assign(update, { trim: start > 0 || end > 0, trimStartSeconds: start, trimEndSeconds: end });
    }
    this.defaults.update(update);
  }
}
