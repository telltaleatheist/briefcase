import { Component, Input, Output, EventEmitter, OnInit, OnDestroy, HostListener, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { NotificationService } from '../../services/notification.service';
import { TourService } from '../../services/tour.service';
import { getApiBase } from '../../core/runtime-url';
import { formatHms, formatSpanLength } from '../../core/format';
import { shownRows } from './export-list';
import { ConfirmDialogService } from '../../ui/confirm/confirm-dialog.service';

export interface ExportSection {
  id: string;
  category: string;
  description: string;
  startSeconds: number;
  endSeconds: number;
  /** The category's color on the timeline and in the side panel. */
  color?: string;
}

/** The two rows that aren't a marker or section: the whole video, and the timeline's highlight. */
const FULL_VIDEO_ID = '__full_video__';
const SELECTION_ID = '__selection__';
const FULL_VIDEO_COLOR = '#22c55e';
const SELECTION_COLOR = '#ff6b35';
const DEFAULT_COLOR = '#6c757d';

export interface MuteSectionExport {
  id: string;
  startSeconds: number;
  endSeconds: number;
}

export interface ExportDialogData {
  /** The markers and sections, in the side panel's order (inSidePanelOrder). */
  sections: ExportSection[];
  muteSections?: MuteSectionExport[];
  selectionStart?: number;
  selectionEnd?: number;
  videoId: string;
  videoPath?: string | null;  // Optional - backend can look it up by videoId if missing
  videoTitle: string;
  videoScale?: number;  // Video scale factor (1.0 = no scaling)
  cropAspectRatio?: string;  // Target crop aspect ratio (e.g. '16:9', '4:3', '9:16')
}

@Component({
  selector: 'app-export-dialog',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './export-dialog.component.html',
  styleUrls: ['./export-dialog.component.scss']
})
export class ExportDialogComponent implements OnInit, OnDestroy {
  @Input() data!: ExportDialogData;
  @Output() close = new EventEmitter<{ exported: boolean; navigateToQueue?: boolean }>();

  isExporting = false;

  // Export options
  outputDirectory: string | null = null;
  reEncode = true;
  exportQuality: 'high' | 'medium' | 'low' = 'medium';
  overwriteOriginal = false;
  applyMutes = true;  // Whether to apply mute sections during export
  saveCopy = true;    // Save as copy with (censored) suffix

  // Mute sections data
  muteSections: MuteSectionExport[] = [];

  /** Re-encode is required when scale or mutes are applied (stream copy can't apply filters) */
  get reEncodeRequired(): boolean {
    const hasScale = this.data?.videoScale != null && this.data.videoScale !== 1.0;
    const hasMutesToApply = this.applyMutes && this.hasMuteSections();
    return hasScale || hasMutesToApply;
  }

  // Queue confirmation state
  exportQueued = false;
  queuedJobCount = 0;
  queuedJobIds: string[] = [];

  // Pending jobs (built on "Export" click, submitted on "Start"/"Take Me There`)
  private pendingJobs: any[] = [];

  /**
   * Every row: the whole video, the highlight (when there is one), then the
   * markers and sections in the side panel's order. One flat list, each row
   * carrying its own category, so a clip is where the side panel has it.
   */
  sections: ExportSection[] = [];
  selectedSectionIds = new Set<string>();

  /** The search box: rows whose text has every word typed. */
  search = '';
  /** Category chips that are on; none on shows every category. */
  selectedCategories = new Set<string>();
  /** The categories present, for the chips (the special rows first, then A-Z). */
  availableCategories: string[] = [];

  private readonly API_BASE = getApiBase();

  private readonly confirmDialog = inject(ConfirmDialogService);

  private tourService = inject(TourService);
  private http = inject(HttpClient);
  private notificationService = inject(NotificationService);

  // Pending tour-start timer, cleared on destroy.
  private tourTimeout?: ReturnType<typeof setTimeout>;


  ngOnInit() {
    const rows: ExportSection[] = [{
      id: FULL_VIDEO_ID,
      category: 'Export Changes',
      description: 'Export with changes',
      startSeconds: 0,
      endSeconds: Number.MAX_SAFE_INTEGER, // Will be replaced with actual duration in backend
      color: FULL_VIDEO_COLOR
    }];

    // The timeline's highlight, when it is at least a second long
    const { selectionStart, selectionEnd } = this.data;
    if (selectionStart !== undefined && selectionEnd !== undefined && selectionEnd - selectionStart >= 1) {
      // Named after the marker it covers (within 1s), when there is one
      const matchingSection = this.data.sections.find(s =>
        Math.abs(s.startSeconds - selectionStart) < 1 &&
        Math.abs(s.endSeconds - selectionEnd) < 1
      );
      rows.push({
        id: SELECTION_ID,
        category: 'Current Selection',
        description: matchingSection?.description || 'Current timeline selection',
        startSeconds: selectionStart,
        endSeconds: selectionEnd,
        color: SELECTION_COLOR
      });
    }

    rows.push(...this.data.sections);
    this.sections = rows;

    const special = rows.slice(0, rows.length - this.data.sections.length).map(r => r.category);
    const others = [...new Set(this.data.sections.map(r => r.category))].sort((a, b) => a.localeCompare(b));
    this.availableCategories = [...special, ...others.filter(c => !special.includes(c))];

    // Initialize mute sections from dialog data
    this.muteSections = this.data.muteSections || [];

    // Start the export dialog tour
    this.tourTimeout = setTimeout(() => {
      this.tourService.tryAutoStartTour('export-dialog', 500);
    }, 300);
  }

  ngOnDestroy() {
    // Clear the pending tour timer so it can't fire against a torn-down DOM.
    if (this.tourTimeout) {
      clearTimeout(this.tourTimeout);
    }
  }

  /**
   * Check if there are mute sections to apply
   */
  hasMuteSections(): boolean {
    return this.muteSections.length > 0;
  }

  /**
   * Get mute sections formatted for display
   */
  getMuteSectionsDisplay(): Array<{ startTime: string; endTime: string; duration: string }> {
    return this.muteSections.map(section => ({
      startTime: this.formatTime(section.startSeconds),
      endTime: this.formatTime(section.endSeconds),
      duration: this.formatTime(section.endSeconds - section.startSeconds)
    }));
  }

  /**
   * Get total muted duration
   */
  getTotalMuteDuration(): string {
    const totalSeconds = this.muteSections.reduce(
      (total, section) => total + (section.endSeconds - section.startSeconds),
      0
    );
    return this.formatTime(totalSeconds);
  }

  /** The rows the search and the category chips leave showing, in list order. */
  get shownSections(): ExportSection[] {
    return shownRows(this.sections, this.search, this.selectedCategories);
  }

  /** True while the search or a chip hides some rows. */
  get isFiltered(): boolean {
    return this.search.trim() !== '' || this.selectedCategories.size > 0;
  }

  /** Selected rows the search or the chips are hiding (they still export). */
  get hiddenSelectedCount(): number {
    const shown = new Set(this.shownSections.map(r => r.id));
    let hidden = 0;
    this.selectedSectionIds.forEach(id => { if (!shown.has(id)) hidden++; });
    return hidden;
  }

  toggleCategoryFilter(category: string) {
    if (this.selectedCategories.has(category)) {
      this.selectedCategories.delete(category);
    } else {
      this.selectedCategories.add(category);
    }
    this.selectedCategories = new Set(this.selectedCategories);
  }

  isCategorySelected(category: string): boolean {
    return this.selectedCategories.size === 0 || this.selectedCategories.has(category);
  }

  clearCategoryFilters() {
    this.selectedCategories = new Set();
  }

  clearSearch() {
    this.search = '';
  }

  /** The whole row is the checkbox: a click anywhere on it toggles it. */
  toggleSection(section: ExportSection) {
    if (this.selectedSectionIds.has(section.id)) {
      this.selectedSectionIds.delete(section.id);
    } else {
      this.selectedSectionIds.add(section.id);
    }
  }

  isSectionSelected(section: ExportSection): boolean {
    return this.selectedSectionIds.has(section.id);
  }

  /** The row's range and length, or what the whole-video row exports. */
  rowRange(section: ExportSection): string {
    if (section.id === FULL_VIDEO_ID) return 'Entire video with changes applied';
    return `${this.formatTime(section.startSeconds)} - ${this.formatTime(section.endSeconds)}`;
  }

  rowLength(section: ExportSection): string {
    return section.id === FULL_VIDEO_ID ? 'Full' : formatSpanLength(section.startSeconds, section.endSeconds);
  }

  rowColor(section: ExportSection): string {
    return section.color || DEFAULT_COLOR;
  }

  /** A chip's color: the color its rows carry. */
  categoryColor(category: string): string {
    const row = this.sections.find(r => r.category === category);
    return row ? this.rowColor(row) : DEFAULT_COLOR;
  }

  /**
   * Escape closes the dialog the way its visible close control does: the
   * header's close (Cancel) while choosing clips, Cancel on the "Ready to
   * Export" screen (nothing is submitted yet). While the jobs are being
   * submitted both are disabled, and so is Escape.
   */
  @HostListener('document:keydown.escape', ['$event'])
  onEscape(event: Event) {
    if (this.isExporting) return;
    event.preventDefault();
    if (this.exportQueued) {
      this.cancelQueue();
    } else {
      this.cancel();
    }
  }

  onOverlayClick(event: MouseEvent) {
    // Only close if clicking directly on the overlay, not the content
    if (event.target === event.currentTarget) {
      this.cancel();
    }
  }

  formatTime(seconds: number): string {
    return formatHms(seconds);
  }

  getSelectedCount(): number {
    return this.selectedSectionIds.size;
  }

  getSelectedSections(): ExportSection[] {
    return this.sections.filter(section => this.selectedSectionIds.has(section.id));
  }

  canOverwriteOriginal(): boolean {
    const selectedSections = this.getSelectedSections();
    // Can overwrite if only one section is selected and it's either:
    // 1. The full video export (for scale-only changes)
    // 2. The current selection
    return selectedSections.length === 1 && (
      selectedSections[0].id === FULL_VIDEO_ID ||
      selectedSections[0].id === SELECTION_ID
    );
  }

  /** Select every row showing (with a search or chips on, only the rows they leave). */
  selectAll() {
    this.shownSections.forEach(section => this.selectedSectionIds.add(section.id));
  }

  /** Deselect every row showing; selected rows the search hides stay selected. */
  deselectAll() {
    this.shownSections.forEach(section => this.selectedSectionIds.delete(section.id));
  }

  areAllSelected(): boolean {
    const shown = this.shownSections;
    return shown.length > 0 && shown.every(section => this.selectedSectionIds.has(section.id));
  }

  getSelectedDuration(): string {
    const totalSeconds = this.getSelectedSections().reduce(
      (total, section) => {
        // The full-video sentinel has no real end (endSeconds = MAX_SAFE_INTEGER);
        // adding its span would render a badge of trillions of hours. Skip it.
        if (section.id === FULL_VIDEO_ID) return total;
        return total + (section.endSeconds - section.startSeconds);
      },
      0
    );
    return this.formatTime(totalSeconds);
  }

  cancel() {
    if (!this.isExporting) {
      this.close.emit({ exported: false });
    }
  }

  async chooseOutputDirectory() {
    const electron = (window as any).electron;
    if (electron && electron.showOpenDialog) {
      try {
        const result = await electron.showOpenDialog({
          properties: ['openDirectory', 'createDirectory'],
          title: 'Choose Output Folder for Clips'
        });

        if (!result.canceled && result.filePaths && result.filePaths.length > 0) {
          this.outputDirectory = result.filePaths[0];
        }
      } catch (error) {
        console.error('Failed to open directory picker:', error);
        this.notificationService.error('Error', 'Failed to open directory picker');
      }
    } else {
      this.notificationService.info(
        'Default Location',
        'Clips will be exported to your library folder. Directory picker is only available in the desktop app.'
      );
    }
  }

  async export() {
    const selectedSections = this.getSelectedSections();

    if (selectedSections.length === 0 || this.isExporting) {
      return;
    }

    if (this.overwriteOriginal && this.canOverwriteOriginal()) {
      const confirmed = await this.confirmOverwrite();
      if (!confirmed) {
        return;
      }
      this.buildOverwriteJobs(selectedSections[0]);
    } else {
      this.buildExportJobs(selectedSections);
    }

    // Show confirmation screen (jobs are NOT submitted yet)
    this.queuedJobCount = this.pendingJobs.length;
    this.exportQueued = true;
  }

  /**
   * Build export job payloads (does NOT submit to backend)
   */
  private buildExportJobs(sections: ExportSection[]) {
    const muteSectionsForRequest = this.applyMutes && this.hasMuteSections()
      ? this.muteSections.map(s => ({ startSeconds: s.startSeconds, endSeconds: s.endSeconds }))
      : undefined;

    const outputSuffix = this.saveCopy && this.applyMutes && this.hasMuteSections()
      ? ' (censored)'
      : undefined;

    const hasScale = this.data.videoScale && this.data.videoScale !== 1.0;
    const hasMutesToApply = !!muteSectionsForRequest;
    const needsReEncode = this.reEncode || hasScale || hasMutesToApply;

    this.pendingJobs = sections.map(section => {
      const isFullVideo = section.id === FULL_VIDEO_ID;
      const sectionLabel = section.description || 'Unnamed';
      // Use marker/section text as the primary name when available
      const isGenericLabel = !section.description || section.description === 'Current timeline selection';
      const displayName = isFullVideo
        ? `Export: ${this.data.videoTitle}`
        : isGenericLabel
          ? `Export: ${this.data.videoTitle} — ${sectionLabel}`
          : sectionLabel;
      return {
        videoPath: this.data.videoPath,
        videoId: this.data.videoId,
        displayName,
        tasks: [{
          type: 'export-clip',
          options: {
            videoPath: this.data.videoPath,
            startTime: isFullVideo ? null : section.startSeconds,
            endTime: isFullVideo ? null : section.endSeconds,
            title: section.description,
            description: section.description,
            category: section.category,
            customDirectory: this.outputDirectory || undefined,
            reEncode: needsReEncode,
            quality: needsReEncode ? this.exportQuality : undefined,
            scale: hasScale ? this.data.videoScale : undefined,
            cropAspectRatio: this.data.cropAspectRatio,
            muteSections: muteSectionsForRequest,
            outputSuffix: outputSuffix,
          }
        }]
      };
    });
  }

  /**
   * Build overwrite job payload (does NOT submit to backend)
   */
  private buildOverwriteJobs(section: ExportSection) {
    const isFullVideo = section.id === FULL_VIDEO_ID;

    const muteSectionsForRequest = this.applyMutes && this.hasMuteSections()
      ? this.muteSections.map(s => ({ startSeconds: s.startSeconds, endSeconds: s.endSeconds }))
      : undefined;

    const hasScale = this.data.videoScale && this.data.videoScale !== 1.0;
    const hasMutesToApply = !!muteSectionsForRequest;
    const needsReEncode = this.reEncode || hasScale || hasMutesToApply;

    this.pendingJobs = [{
      videoPath: this.data.videoPath,
      videoId: this.data.videoId,
      displayName: `Export: ${this.data.videoTitle} — overwriting original`,
      tasks: [{
        type: 'export-clip',
        options: {
          videoPath: this.data.videoPath,
          startTime: isFullVideo ? null : section.startSeconds,
          endTime: isFullVideo ? null : section.endSeconds,
          reEncode: needsReEncode,
          quality: needsReEncode ? this.exportQuality : undefined,
          scale: hasScale ? this.data.videoScale : undefined,
          cropAspectRatio: this.data.cropAspectRatio,
          muteSections: muteSectionsForRequest,
          isOverwrite: true,
          videoId: this.data.videoId,
        }
      }]
    }];
  }

  /**
   * Submit pending jobs to the backend queue.
   *
   * Does NOT call refreshFromBackend — the main window's QueueService picks
   * up new jobs when the user navigates to the queue tab (via setActiveTab →
   * refreshFromBackend). Calling it here caused zombie pending jobs when the
   * export dialog runs in a popout editor: the popout's QueueService created
   * a frontend job and persisted it to the same localStorage the main window
   * uses, stomping on the main window's copy.
   */
  private async submitJobs(paused: boolean): Promise<boolean> {
    if (this.pendingJobs.length === 0) return false;

    try {
      const result = await firstValueFrom(
        this.http.post<any>(`${this.API_BASE}/queue/jobs/bulk`, { jobs: this.pendingJobs, paused })
      );
      this.queuedJobIds = result.jobIds || [];
      return true;
    } catch (error) {
      console.error('Failed to submit export jobs:', error);
      this.notificationService.error('Export Failed', 'Failed to submit export jobs to queue');
      return false;
    }
  }

  private confirmOverwrite(): Promise<boolean> {
    return this.confirmDialog.confirm({
      title: 'Overwrite the Original?',
      message:
        'This permanently replaces the original video file with only the highlighted section, and deletes ALL its metadata:\n\n' +
        '• Transcript\n' +
        '• Analysis sections\n' +
        '• Custom markers\n' +
        '• All other metadata',
      detail: 'This cannot be undone.',
      icon: 'warning',
      confirmLabel: 'Overwrite',
      tone: 'danger',
    });
  }

  /**
   * Submit jobs and start them immediately, then close the dialog
   */
  async startQueue() {
    this.isExporting = true;
    const submitted = await this.submitJobs(false);
    if (!submitted) {
      this.isExporting = false;
      return;
    }
    this.notificationService.success(
      'Export Started',
      `${this.queuedJobCount} clip${this.queuedJobCount !== 1 ? 's' : ''} queued and processing.`
    );
    this.close.emit({ exported: true });
  }

  /**
   * Cancel — just close without submitting anything
   */
  cancelQueue() {
    this.pendingJobs = [];
    this.close.emit({ exported: false });
  }

  /**
   * Submit jobs as paused and navigate to queue tab
   */
  async goToQueue() {
    this.isExporting = true;
    const submitted = await this.submitJobs(true);
    if (!submitted) {
      this.isExporting = false;
      return;
    }
    this.close.emit({ exported: true, navigateToQueue: true });
  }

  closeDialog() {
    this.close.emit({ exported: this.exportQueued });
  }
}
