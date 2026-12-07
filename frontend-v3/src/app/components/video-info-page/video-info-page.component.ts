import { Component, OnInit, OnDestroy, Input, inject, ViewChild, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpClientModule } from '@angular/common/http';
import { ActivatedRoute, Router } from '@angular/router';
import { ScrollingModule } from '@angular/cdk/scrolling';
import { forkJoin } from 'rxjs';
import {
  VideoInfo,
  VideoTag,
  AIAnalysis,
  TranscriptionSegment,
  TranscriptionSearchResult
} from '../../models/video-info.model';
import { closeMatches } from '@search/close-match';
import { highlightPieces } from '../../models/library-search.model';
import { VideoItem, VideoWeek } from '../../models/video.model';
import { LibraryService } from '../../services/library.service';
import { TourService } from '../../services/tour.service';
import { CascadeComponent } from '../cascade/cascade.component';
import { getApiBase } from '../../core/runtime-url';
import { ConfirmDialogService } from '../../ui/confirm/confirm-dialog.service';
import { NotificationService } from '../../services/notification.service';

@Component({
  selector: 'app-video-info-page',
  standalone: true,
  imports: [CommonModule, FormsModule, HttpClientModule, ScrollingModule, CascadeComponent],
  templateUrl: './video-info-page.component.html',
  styleUrls: ['./video-info-page.component.scss']
})
export class VideoInfoPageComponent implements OnInit, OnDestroy {
  private destroyed = false;
  private transcriptCopiedTimeout?: ReturnType<typeof setTimeout>;
  private contextMenuCloseHandler?: () => void;

  private readonly notifications = inject(NotificationService);

  private readonly confirmDialog = inject(ConfirmDialogService);

  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private libraryService = inject(LibraryService);
  private http = inject(HttpClient);
  private cdr = inject(ChangeDetectorRef);
  private tourService = inject(TourService);

  @Input() videoId?: string;

  // Loading state
  loading = true;
  error: string | null = null;

  videoInfo: VideoInfo | null = null;

  // Tag Management
  isAddingTag = false;
  newTagName = '';
  newTagCategory: VideoTag['category'] = 'custom';
  suggestedTags: string[] = ['Tutorial', 'Interview', 'Product Demo', 'Webinar', 'Educational'];

  // Description Editing
  isEditingDescription = false;
  editedDescription = '';

  // Thumbnail
  isRefreshingThumbnail = false;

  // Date Editing
  isEditingDates = false;
  editedUploadDate = '';
  editedDownloadDate = '';

  // AI Analysis
  selectedAnalysis: AIAnalysis | null = null;
  analysisConfig: {
    model: string;
    provider?: string;
    analyzedAt?: Date;
    analysisTime?: number; // in seconds
    detectedCategories?: string[];
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    estimatedCost?: number;
    apiCalls?: number;
  } | null = null;

  // Transcription
  transcriptionSearchQuery = '';
  transcriptionSearchResults: TranscriptionSearchResult[] = [];
  highlightedSegmentId: string | null = null;
  showTimestamps = true;
  transcriptionView: 'continuous' | 'segments' = 'segments';
  playbackPosition = 0; // Current video position in seconds
  // Children Management
  childVideos: any[] = [];
  parentVideos: any[] = [];
  isAddingChildren = false;
  showVideoSelector = false;
  availableVideos: VideoItem[] = [];
  availableVideosWeek: VideoWeek[] = [];
  selectedVideosForLink: Set<string> = new Set();
  videoSearchQuery = '';

  @ViewChild('videoSelectorCascade') videoSelectorCascade?: CascadeComponent;

  // Context menu state
  showRelationshipContextMenu = false;
  contextMenuPosition = { x: 0, y: 0 };
  contextMenuTarget: { video: any; type: 'parent' | 'child' } | null = null;

  // UI State
  activeTab: 'overview' | 'metadata' | 'ai-analysis' | 'transcription' = 'transcription';
  transcriptCopied = false;
  expandedSections = {
    tags: true,
    description: true,
    children: true,
    metadata: false,
    analyses: true,
    transcription: true
  };

  ngOnInit(): void {
    // Get video ID from route params or input
    const routeId = this.route.snapshot.paramMap.get('id');
    const id = this.videoId || routeId;

    if (!id) {
      this.error = 'No video ID provided';
      this.loading = false;
      return;
    }

    // Check for tab query param to auto-select tab
    const tabParam = this.route.snapshot.queryParamMap.get('tab');
    if (tabParam === 'transcription' || tabParam === 'ai-analysis' || tabParam === 'metadata' || tabParam === 'overview') {
      this.activeTab = tabParam;
    }

    this.loadVideoInfo(id);

    // Try to start the video info tour after content loads
    setTimeout(() => {
      this.tourService.tryAutoStartTour('video-info', 500);
    }, 1000);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (this.transcriptCopiedTimeout) {
      clearTimeout(this.transcriptCopiedTimeout);
      this.transcriptCopiedTimeout = undefined;
    }
    if (this.contextMenuCloseHandler) {
      document.removeEventListener('click', this.contextMenuCloseHandler);
      this.contextMenuCloseHandler = undefined;
    }
  }

  goBack(): void {
    this.router.navigate(['/library']);
  }

  getVideoStreamUrl(): string {
    const id = this.videoId || this.route.snapshot.paramMap.get('id');
    if (!id) return '';
    return `${getApiBase()}/database/videos/${id}/stream`;
  }

  private loadVideoInfo(videoId: string): void {
    this.loading = true;
    this.error = null;

    // Fetch all video data in parallel
    forkJoin({
      video: this.libraryService.getVideo(videoId),
      transcript: this.libraryService.getVideoTranscript(videoId),
      analysis: this.libraryService.getVideoAnalysis(videoId),
      tags: this.libraryService.getVideoTags(videoId),
      sections: this.libraryService.getVideoSections(videoId)
    }).subscribe({
      next: (results) => {
        if (!results.video.success || !results.video.data) {
          this.error = 'Video not found';
          this.loading = false;
          return;
        }

        const video = results.video.data;
        const transcript = results.transcript.data;
        const analysis = results.analysis.data;
        const tags = results.tags.data || [];
        const sections = results.sections.data || [];

        // Transform backend data to VideoInfo format
        this.videoInfo = this.transformToVideoInfo(video, transcript, analysis, tags, sections);

        // Extract analysis configuration
        if (analysis) {
          const uniqueCategories = [...new Set(
            sections
              .filter((s: any) => s.category)
              .map((s: any) => s.category.toLowerCase())
          )];

          this.analysisConfig = {
            model: analysis.ai_model || analysis.model || 'Unknown',
            provider: analysis.ai_provider || analysis.provider,
            analyzedAt: analysis.analyzed_at ? new Date(analysis.analyzed_at) : undefined,
            analysisTime: analysis.analysis_time_seconds,
            detectedCategories: uniqueCategories.length > 0 ? uniqueCategories : undefined,
            inputTokens: analysis.input_tokens,
            outputTokens: analysis.output_tokens,
            totalTokens: analysis.total_tokens,
            estimatedCost: analysis.estimated_cost,
            apiCalls: analysis.api_calls,
          };
        } else {
          this.analysisConfig = null;
        }

        // Auto-expand the first analysis by default
        if (this.videoInfo.aiAnalyses.length > 0) {
          this.selectedAnalysis = this.videoInfo.aiAnalyses[0];
        }

        // Load children
        this.loadChildren(videoId);

        this.loading = false;
      },
      error: (err) => {
        console.error('Failed to load video info:', err);
        this.error = 'Failed to load video information';
        this.loading = false;
      }
    });
  }

  private transformToVideoInfo(
    video: any,
    transcript: any,
    analysis: any,
    tags: string[],
    sections: any[]
  ): VideoInfo {
    // Parse duration from various formats
    const parseDuration = (duration: string | number): number => {
      if (typeof duration === 'number') return duration;
      if (!duration) return 0;

      // Handle hh:mm:ss or mm:ss format
      const parts = duration.split(':').map(p => parseInt(p, 10));
      if (parts.length === 3) {
        return parts[0] * 3600 + parts[1] * 60 + parts[2];
      } else if (parts.length === 2) {
        return parts[0] * 60 + parts[1];
      }
      return parseInt(duration, 10) || 0;
    };

    // Transform tags to VideoTag format
    // Backend returns TagRecord[] with tag_name, tag_type, etc.
    const videoTags: VideoTag[] = tags.map((tag: any, index: number) => ({
      id: tag.id || `tag-${index}`,
      name: tag.tag_name || tag,
      category: (tag.tag_type || 'custom') as VideoTag['category'],
      color: this.generateTagColor()
    }));

    // Transform transcript to TranscriptionSegment format
    let transcriptionSegments: TranscriptionSegment[] = [];
    if (transcript) {
      // Parse SRT format if available (database uses srt_format)
      const srtContent = transcript.srt_format || transcript.srt_content;
      const plainText = transcript.plain_text || transcript.txt_content;

      if (srtContent) {
        transcriptionSegments = this.parseSrtToSegments(srtContent);
      } else if (plainText) {
        // Simple text format - create single segment
        transcriptionSegments = [{
          id: 'seg-0',
          startTime: 0,
          endTime: parseDuration(video.duration || '0'),
          text: plainText,
          confidence: 1
        }];
      }
    }

    // Transform analysis to AIAnalysis format
    const aiAnalyses: AIAnalysis[] = [];
    if (analysis) {
      // Get the AI analysis content (database uses ai_analysis field)
      let analysisContent = analysis.ai_analysis || analysis.content || '';
      if (typeof analysisContent === 'string') {
        try {
          analysisContent = JSON.parse(analysisContent);
        } catch {
          // Keep as string
        }
      }

      // Only add sections that have valid categories as highlights
      const categorizedSections = sections.filter(section => section.category);
      if (categorizedSections.length > 0) {
        const highlights = categorizedSections.map(section => ({
          text: section.description || section.content,
          timestamp: section.start_seconds || section.start_time || 0,
          duration: (section.end_seconds || section.end_time || 0) - (section.start_seconds || section.start_time || 0),
          importance: 'medium' as const,
          category: section.category.toLowerCase()
        }));

        aiAnalyses.push({
          id: 'highlights-1',
          type: 'highlights',
          model: analysis.ai_model || analysis.model || 'Unknown',
          timestamp: new Date(analysis.analyzed_at || analysis.created_at || Date.now()),
          title: 'Video Sections',
          content: '',
          highlights,
          confidence: 0.85
        });
      }
    }

    // Get duration from database field
    const durationSeconds = video.duration_seconds || video.durationSeconds || parseDuration(video.duration || '0');

    // Get file size from database field
    const fileSize = video.file_size_bytes || video.fileSizeBytes || video.size || 0;

    // Get file extension/format
    const format = video.file_extension || video.fileExtension || '';

    // Get video dimensions and fps
    const width = video.width || 0;
    const height = video.height || 0;
    const fps = video.fps || 0;
    const resolution = width && height ? `${width}x${height}` : 'N/A';
    const aspectRatio = width && height ? this.calculateAspectRatio(width, height) : (video.aspect_ratio_fixed ? 'Fixed' : 'Original');

    return {
      id: video.id,
      title: video.name || video.filename || 'Untitled',
      description: video.ai_description || video.aiDescription || '',
      tags: videoTags,
      metadata: {
        duration: durationSeconds,
        fileSize: fileSize,
        resolution: resolution,
        frameRate: fps,
        bitrate: 0,
        codec: 'N/A',
        format: format,
        aspectRatio: aspectRatio,
        audioChannels: 0,
        audioBitrate: 0,
        audioCodec: 'N/A',
        audioSampleRate: 0,
        capturedDate: video.download_date ? new Date(video.download_date) :
                     video.downloadDate ? new Date(video.downloadDate) : undefined
      },
      aiAnalyses,
      transcription: transcriptionSegments,
      thumbnail: video.thumbnailUrl || video.thumbnail_url,
      videoUrl: video.current_path || video.filePath,
      uploadDate: video.upload_date ? new Date(video.upload_date) :
                 video.uploadDate ? new Date(video.uploadDate) : undefined,
      downloadDate: video.download_date ? new Date(video.download_date) :
                   video.downloadDate ? new Date(video.downloadDate) : new Date(),
      createdAt: video.download_date ? new Date(video.download_date) :
                video.downloadDate ? new Date(video.downloadDate) : new Date(),
      updatedAt: video.last_verified ? new Date(video.last_verified) : new Date(),
      processingStatus: {
        transcription: {
          status: transcriptionSegments.length > 0 ? 'completed' : 'pending',
          progress: transcriptionSegments.length > 0 ? 100 : 0
        },
        aiAnalysis: {
          status: aiAnalyses.length > 0 ? 'completed' : 'pending',
          progress: aiAnalyses.length > 0 ? 100 : 0
        },
        metadata: { status: 'completed', progress: 100 },
        overall: (transcriptionSegments.length > 0 && aiAnalyses.length > 0) ? 'completed' : 'pending'
      }
    };
  }

  /**
   * Parse SRT content to transcription segments
   */
  private parseSrtToSegments(srtContent: string): TranscriptionSegment[] {
    const segments: TranscriptionSegment[] = [];
    // Normalize line endings: convert \r\n (Windows) to \n (Unix)
    const normalizedContent = srtContent.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const blocks = normalizedContent.trim().split(/\n\n+/);

    for (const block of blocks) {
      const lines = block.split('\n');
      if (lines.length < 3) continue;

      // Parse timestamp line (00:00:00,000 --> 00:00:01,000)
      const timeLine = lines[1];
      const timeMatch = timeLine.match(/(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})/);
      if (!timeMatch) continue;

      const startTime = parseInt(timeMatch[1]) * 3600 + parseInt(timeMatch[2]) * 60 + parseInt(timeMatch[3]) + parseInt(timeMatch[4]) / 1000;
      const endTime = parseInt(timeMatch[5]) * 3600 + parseInt(timeMatch[6]) * 60 + parseInt(timeMatch[7]) + parseInt(timeMatch[8]) / 1000;

      // Get text (remaining lines)
      const text = lines.slice(2).join(' ').trim();

      segments.push({
        id: `seg-${segments.length}`,
        startTime,
        endTime,
        text,
        confidence: 1
      });
    }

    return segments;
  }

  private generateDemoTranscription(): TranscriptionSegment[] {
    // Generate demo transcription segments
    const segments: TranscriptionSegment[] = [];
    const speakers = ['CEO', 'CTO', 'Product Manager'];
    const sampleTexts = [
      "Good morning everyone, and welcome to our annual product launch event.",
      "Today, we're excited to announce groundbreaking features that will transform how you work with video content.",
      "Our new AI-powered editing capabilities reduce production time by up to 70%.",
      "Let me demonstrate the real-time collaboration features that our customers have been asking for.",
      "With support for over 50 languages, we're making video accessible to a global audience.",
      "Security has always been our top priority, and today we're introducing enterprise-grade encryption.",
      "Our analytics dashboard provides insights that were previously impossible to obtain.",
      "The feedback from our beta users has been overwhelmingly positive.",
      "Let's take a look at how Company X increased their productivity by 10x using our platform.",
      "These features will be available starting next month at competitive price points."
    ];

    for (let i = 0; i < 50; i++) {
      segments.push({
        id: `seg-${i}`,
        startTime: i * 10,
        endTime: (i + 1) * 10,
        text: sampleTexts[i % sampleTexts.length],
        speaker: speakers[i % speakers.length],
        confidence: 0.85 + Math.random() * 0.15
      });
    }

    return segments;
  }

  // Tag Management Methods
  addTag(): void {
    if (this.newTagName.trim() && this.videoInfo) {
      const newTag: VideoTag = {
        id: Math.random().toString(36).substr(2, 9),
        name: this.newTagName.trim(),
        category: this.newTagCategory,
        color: this.generateTagColor()
      };
      this.videoInfo.tags.push(newTag);
      this.newTagName = '';
      this.isAddingTag = false;
    }
  }

  removeTag(tagId: string): void {
    if (this.videoInfo) {
      this.videoInfo.tags = this.videoInfo.tags.filter(tag => tag.id !== tagId);
    }
  }

  addSuggestedTag(tagName: string): void {
    this.newTagName = tagName;
    this.addTag();
  }

  private generateTagColor(): string {
    const colors = ['#ff6b35', '#ffa366', '#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#8b5cf6'];
    return colors[Math.floor(Math.random() * colors.length)];
  }

  // Description Methods
  editDescription(): void {
    if (this.videoInfo) {
      this.editedDescription = this.videoInfo.description;
      this.isEditingDescription = true;
    }
  }

  saveDescription(): void {
    if (this.videoInfo) {
      this.videoInfo.description = this.editedDescription;
      this.isEditingDescription = false;
    }
  }

  cancelDescriptionEdit(): void {
    this.isEditingDescription = false;
    this.editedDescription = '';
  }

  // Date Methods
  editDates(): void {
    if (this.videoInfo) {
      this.editedUploadDate = this.videoInfo.uploadDate
        ? this.formatDateForInput(this.videoInfo.uploadDate)
        : '';
      this.editedDownloadDate = this.formatDateForInput(this.videoInfo.downloadDate);
      this.isEditingDates = true;
    }
  }

  saveDates(): void {
    if (this.videoInfo) {
      const id = this.videoId || this.route.snapshot.paramMap.get('id');
      if (!id) return;

      console.log('Saving dates:', {
        uploadDate: this.editedUploadDate || null,
        downloadDate: this.editedDownloadDate
      });

      // Call backend to update dates
      this.http.patch<any>(`${getApiBase()}/database/videos/${id}/metadata`, {
        uploadDate: this.editedUploadDate || null,
        downloadDate: this.editedDownloadDate
      }).subscribe({
        next: (result) => {
          console.log('Save result:', result);
          if (result.success) {
            // Reload the video info to get updated filename and dates
            this.loadVideoInfo(id);
            this.isEditingDates = false;
          } else {
            console.error('Failed to save dates:', result.error);
            this.notifications.error('Dates not saved', String(result.error), true);
          }
        },
        error: (err) => {
          console.error('Error saving dates:', err);
          this.notifications.error('Dates not saved', err.message, true);
        }
      });
    }
  }

  cancelDatesEdit(): void {
    this.isEditingDates = false;
    this.editedUploadDate = '';
    this.editedDownloadDate = '';
  }

  private formatDateForInput(date: Date): string {
    return new Date(date).toISOString().split('T')[0];
  }

  // AI Analysis Methods
  selectAnalysis(analysis: AIAnalysis): void {
    this.selectedAnalysis = this.selectedAnalysis?.id === analysis.id ? null : analysis;
  }

  getFilteredAnalyses(): AIAnalysis[] {
    if (!this.videoInfo) return [];
    return this.videoInfo.aiAnalyses;
  }

  formatAnalysisTime(seconds: number): string {
    if (seconds < 60) {
      return `${Math.round(seconds)}s`;
    }
    const mins = Math.floor(seconds / 60);
    const secs = Math.round(seconds % 60);
    if (mins < 60) {
      return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
    }
    const hours = Math.floor(mins / 60);
    const remainingMins = mins % 60;
    return remainingMins > 0 ? `${hours}h ${remainingMins}m` : `${hours}h`;
  }

  formatAnalysisContent(analysis: AIAnalysis): string {
    if (typeof analysis.content === 'string') {
      return analysis.content;
    }
    return JSON.stringify(analysis.content, null, 2);
  }

  deleteSection(index: number, event: Event): void {
    event.stopPropagation();
    if (!this.videoInfo) return;

    // Find the highlights analysis and remove the section at the given index
    const highlightsAnalysis = this.videoInfo.aiAnalyses.find(a => a.type === 'highlights');
    if (highlightsAnalysis && highlightsAnalysis.highlights) {
      highlightsAnalysis.highlights.splice(index, 1);

      // TODO: Call backend to delete the section from database
      // const videoId = this.videoId || this.route.snapshot.paramMap.get('id');
      // this.libraryService.deleteSection(videoId, sectionId).subscribe();
    }
  }

  // Transcription Methods
  /** The places closest to the query (search/close-match.ts: the library's rules, scored for misremembered quotes). */
  searchTranscription(): void {
    const query = this.transcriptionSearchQuery.trim();
    if (!this.videoInfo || !query) {
      this.transcriptionSearchResults = [];
      return;
    }
    const segments = this.videoInfo.transcription;
    this.transcriptionSearchResults = closeMatches(segments.map(s => ({ start: s.startTime, end: s.endTime, text: s.text })), query).map(hit => {
      const shown = segments.slice(hit.first, hit.last + 1);
      const ranges: Array<[number, number]> = [];
      let offset = 0;
      shown.forEach((s, k) => {
        for (const [segment, a, b] of hit.highlights) if (segment === hit.first + k) ranges.push([offset + a, offset + b]);
        offset += s.text.length + 1;
      });
      ranges.sort((x, y) => x[0] - y[0]);
      return { segment: shown[0], pieces: highlightPieces(shown.map(s => s.text).join(' '), ranges) };
    });
  }

  clearSearch(): void {
    this.transcriptionSearchQuery = '';
    this.transcriptionSearchResults = [];
    this.highlightedSegmentId = null;
  }

  jumpToSegment(segment: TranscriptionSegment): void {
    this.highlightedSegmentId = segment.id;
    this.playbackPosition = segment.startTime;
    // In real app, would trigger video player seek
    console.log(`Jumping to ${this.formatTime(segment.startTime)}`);

    // Scroll to segment
    setTimeout(() => {
      const element = document.getElementById(`segment-${segment.id}`);
      element?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 100);
  }

  exportTranscription(format: 'txt' | 'srt' | 'vtt' | 'json'): void {
    if (!this.videoInfo) return;

    let content = '';
    const transcription = this.videoInfo.transcription;

    switch (format) {
      case 'txt':
        content = transcription.map(seg =>
          `[${this.formatTime(seg.startTime)}] ${seg.speaker || 'Speaker'}: ${seg.text}`
        ).join('\n\n');
        break;

      case 'srt':
        content = transcription.map((seg, i) =>
          `${i + 1}\n${this.formatTimeSRT(seg.startTime)} --> ${this.formatTimeSRT(seg.endTime)}\n${seg.text}\n`
        ).join('\n');
        break;

      case 'vtt':
        content = 'WEBVTT\n\n' + transcription.map(seg =>
          `${this.formatTimeVTT(seg.startTime)} --> ${this.formatTimeVTT(seg.endTime)}\n${seg.text}\n`
        ).join('\n');
        break;

      case 'json':
        content = JSON.stringify(transcription, null, 2);
        break;
    }

    // Create download
    const blob = new Blob([content], { type: 'text/plain' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `transcription.${format}`;
    a.click();
    window.URL.revokeObjectURL(url);
  }

  getContinuousTranscription(): string {
    if (!this.videoInfo) return '';
    return this.videoInfo.transcription
      .map(seg => seg.text)
      .join(' ');
  }

  /**
   * Copy the full transcript to the clipboard as plain paragraph text,
   * with no timestamps or speaker labels — ready to paste into an AI tool.
   */
  copyTranscript(): void {
    const text = this.getContinuousTranscription()
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return;

    navigator.clipboard.writeText(text).then(() => {
      if (this.destroyed) return;
      this.transcriptCopied = true;
      this.transcriptCopiedTimeout = setTimeout(() => {
        if (this.destroyed) return;
        this.transcriptCopied = false;
        this.cdr.detectChanges();
      }, 2000);
      this.cdr.detectChanges();
    }).catch(err => {
      console.error('Failed to copy transcript:', err);
    });
  }

  // Utility Methods
  // ============================================================================
  // CHILDREN MANAGEMENT
  // ============================================================================

  private loadChildren(videoId: string): void {
    // Load children
    this.http.get<any>(`${getApiBase()}/database/videos/${videoId}/children`)
      .subscribe({
        next: (response) => {
          if (response.success && response.children) {
            this.childVideos = response.children;
            console.log(`Loaded ${this.childVideos.length} children for video ${videoId}`);
            // Force change detection to update the view immediately
            if (!this.destroyed) this.cdr.detectChanges();
          } else {
            console.warn('Failed to load children:', response.error || 'Unknown error');
            this.childVideos = [];
          }
        },
        error: (err) => {
          console.error('Failed to load children:', err);
          this.childVideos = [];
        }
      });

    // Load parents
    this.http.get<any>(`${getApiBase()}/database/videos/${videoId}/parents`)
      .subscribe({
        next: (response) => {
          if (response.success && response.parents) {
            this.parentVideos = response.parents;
            console.log(`Loaded ${this.parentVideos.length} parents for video ${videoId}`);
            // Force change detection to update the view immediately
            if (!this.destroyed) this.cdr.detectChanges();
          } else {
            console.warn('Failed to load parents:', response.error || 'Unknown error');
            this.parentVideos = [];
          }
        },
        error: (err) => {
          console.error('Failed to load parents:', err);
          this.parentVideos = [];
        }
      });
  }

  openVideoSelector(): void {
    this.showVideoSelector = true;

    const currentId = this.videoId || this.route.snapshot.paramMap.get('id');

    this.libraryService.getVideosByWeek([]).subscribe({
      next: (response) => {
        if (!response.success || !response.data) {
          console.error('Library load failed:', response);
          this.showVideoSelector = false;
          return;
        }

        const weeks = response.data;
        const childIds = new Set(this.childVideos.map(c => c.id));

        // Filter videos
        const filteredWeeks = weeks.map((week: VideoWeek) => ({
          ...week,
          videos: week.videos.filter((v: VideoItem) =>
            v.id !== currentId && !childIds.has(v.id)
          )
        }))
        .filter((week: VideoWeek) => week.videos.length > 0);

        // Keep weeks in original order (newest first: 2025 at top, 2016 at bottom)
        this.availableVideosWeek = filteredWeeks;
      },
      error: (err) => {
        console.error('Failed to load library:', err);
        this.showVideoSelector = false;
      }
    });
  }

  onVideoSelectorSelectionChanged(event: { count: number; ids: Set<string> }): void {
    this.selectedVideosForLink = event.ids;
  }

  get filteredAvailableVideosWeek(): VideoWeek[] {
    if (!this.videoSearchQuery || this.videoSearchQuery.trim() === '') {
      return this.availableVideosWeek;
    }

    const query = this.videoSearchQuery.toLowerCase();
    return this.availableVideosWeek.map(week => ({
      ...week,
      videos: week.videos.filter(v =>
        v.name?.toLowerCase().includes(query)
      )
    })).filter(week => week.videos.length > 0);
  }

  addSelectedChildren(): void {
    if (this.selectedVideosForLink.size === 0) return;

    const currentId = this.videoId || this.route.snapshot.paramMap.get('id');

    // Extract video IDs from itemIds (format: "weekLabel|videoId")
    // The cascade component uses itemIds in format "weekLabel|videoId" for uniqueness
    const childIds = Array.from(this.selectedVideosForLink).map(itemId => {
      // Extract video ID from itemId (everything after the last "|")
      const parts = itemId.split('|');
      return parts.length > 1 ? parts[parts.length - 1] : itemId;
    });

    this.http.post<any>(`${getApiBase()}/database/videos/${currentId}/add-children`, {
      childIds
    }).subscribe({
      next: (response) => {
        if (response.success) {
          // Reload children to get complete data with thumbnails
          this.loadChildren(currentId!);

          // Close selector and clear selection
          this.cancelVideoSelection();
        } else {
          console.error('Failed to add children:', response.error);
          this.notifications.error('Children not added', response.error || 'Unknown error', true);
        }
      },
      error: (err) => {
        console.error('Failed to add children:', err);
        this.notifications.error('Children not added', err.error?.error || err.message || 'Unknown error', true);
      }
    });
  }

  cancelVideoSelection(): void {
    this.showVideoSelector = false;
    this.selectedVideosForLink.clear();
    this.videoSearchQuery = '';
  }

  removeChild(childId: string): void {
    const currentId = this.videoId || this.route.snapshot.paramMap.get('id');
    this.http.post<any>(`${getApiBase()}/database/videos/${currentId}/remove-child/${childId}`, {})
      .subscribe({
        next: (response) => {
          if (response.success) {
            // Reload children
            this.loadChildren(currentId!);
          }
        },
        error: (err) => {
          console.error('Failed to remove child:', err);
        }
      });
  }

  async removeAllChildren(): Promise<void> {
    const go = await this.confirmDialog.confirm({
      title: 'Remove Children',
      message: 'Remove all children from this video?',
      icon: 'link',
      confirmLabel: 'Remove',
      tone: 'danger',
    });
    if (!go) return;

    const currentId = this.videoId || this.route.snapshot.paramMap.get('id');
    this.http.post<any>(`${getApiBase()}/database/videos/${currentId}/remove-all-children`, {})
      .subscribe({
        next: (response) => {
          if (response.success) {
            this.childVideos = [];
          }
        },
        error: (err) => {
          console.error('Failed to remove all children:', err);
        }
      });
  }

  removeParent(parentId: string): void {
    const currentId = this.videoId || this.route.snapshot.paramMap.get('id');
    if (!currentId) return;

    // Use the library service method to remove the parent-child relationship
    this.libraryService.removeParentChildRelationship(parentId, currentId).subscribe({
      next: (response) => {
        if (response.success) {
          // Reload parents to reflect the change
          this.loadChildren(currentId);
        }
      },
      error: (err) => {
        console.error('Failed to remove parent:', err);
      }
    });
  }

  async removeAllRelationships(): Promise<void> {
    const go = await this.confirmDialog.confirm({
      title: 'Remove Relationships',
      message: 'Remove all parent and child relationships from this video?',
      icon: 'link',
      confirmLabel: 'Remove',
      tone: 'danger',
    });
    if (!go) return;

    const currentId = this.videoId || this.route.snapshot.paramMap.get('id');

    // Remove all children
    this.http.post<any>(`${getApiBase()}/database/videos/${currentId}/remove-all-children`, {})
      .subscribe({
        next: (response) => {
          if (response.success) {
            this.childVideos = [];
          }
        },
        error: (err) => {
          console.error('Failed to remove all children:', err);
        }
      });

    // Remove all parents (remove this video as a child from all its parents)
    for (const parent of this.parentVideos) {
      this.libraryService.removeParentChildRelationship(parent.id, currentId!).subscribe({
        next: (response) => {
          if (response.success) {
            this.parentVideos = [];
          }
        },
        error: (err) => {
          console.error('Failed to remove parent:', err);
        }
      });
    }
  }

  getTotalRelationshipsCount(): number {
    return this.childVideos.length + this.parentVideos.length;
  }

  navigateToVideo(videoId: string): void {
    this.router.navigate(['/video', videoId]);
  }

  // ============================================================================
  // FORMATTING UTILITIES
  // ============================================================================

  formatFileSize(bytes: number): string {
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    if (bytes === 0) return '0 B';
    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    return `${(bytes / Math.pow(1024, i)).toFixed(2)} ${sizes[i]}`;
  }

  formatDuration(seconds: number): string {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);

    if (hours > 0) {
      return `${hours}h ${minutes}m ${secs}s`;
    } else if (minutes > 0) {
      return `${minutes}m ${secs}s`;
    } else {
      return `${secs}s`;
    }
  }

  calculateAspectRatio(width: number, height: number): string {
    const gcd = (a: number, b: number): number => b === 0 ? a : gcd(b, a % b);
    const divisor = gcd(width, height);
    return `${width / divisor}:${height / divisor}`;
  }

  formatTime(seconds: number): string {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);

    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }

  formatTimeSRT(seconds: number): string {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    const ms = Math.floor((seconds % 1) * 1000);

    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')},${ms.toString().padStart(3, '0')}`;
  }

  formatTimeVTT(seconds: number): string {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    const ms = Math.floor((seconds % 1) * 1000);

    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`;
  }

  formatDate(date: Date): string {
    return new Date(date).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  }

  toggleSection(section: keyof typeof this.expandedSections): void {
    this.expandedSections[section] = !this.expandedSections[section];
  }

  refreshThumbnail(): void {
    const id = this.videoId || this.route.snapshot.paramMap.get('id');
    if (!id || this.isRefreshingThumbnail) return;

    this.isRefreshingThumbnail = true;
    this.http.post<any>(`${getApiBase()}/database/videos/${id}/regenerate-thumbnail`, {})
      .subscribe({
        next: (response) => {
          this.isRefreshingThumbnail = false;
          if (response.success) {
            console.log('Thumbnail regenerated successfully');
          }
        },
        error: (err) => {
          this.isRefreshingThumbnail = false;
          console.error('Failed to regenerate thumbnail:', err);
        }
      });
  }

  onThumbnailError(event: Event): void {
    const img = event.target as HTMLImageElement;
    img.style.display = 'none';
  }

  // ============================================================================
  // CONTEXT MENU
  // ============================================================================

  onRelationshipContextMenu(event: MouseEvent, video: any, type: 'parent' | 'child'): void {
    event.preventDefault();
    event.stopPropagation();

    this.contextMenuPosition = { x: event.clientX, y: event.clientY };
    this.contextMenuTarget = { video, type };
    this.showRelationshipContextMenu = true;

    // Close context menu when clicking elsewhere
    const closeHandler = () => {
      this.showRelationshipContextMenu = false;
      this.contextMenuTarget = null;
      document.removeEventListener('click', closeHandler);
      this.contextMenuCloseHandler = undefined;
    };
    this.contextMenuCloseHandler = closeHandler;
    setTimeout(() => document.addEventListener('click', closeHandler), 0);
  }

  contextMenuAction(action: string): void {
    if (!this.contextMenuTarget) return;

    const { video, type } = this.contextMenuTarget;
    const videoId = video.id;
    const videoPath = video.current_path || video.filePath;

    switch (action) {
      case 'open':
        this.navigateToVideo(videoId);
        break;

      case 'edit':
        // Open in video editor - use electron IPC if available
        const electron = (window as any).electron;
        if (electron?.openVideoEditor) {
          electron.openVideoEditor(videoId);
        } else {
          // Fallback: navigate to editor route
          this.router.navigate(['/editor', videoId]);
        }
        break;

      case 'reveal':
        // Show in Finder - use electron IPC if available
        if ((window as any).electron?.showItemInFolder && videoPath) {
          (window as any).electron.showItemInFolder(videoPath);
        }
        break;

      case 'remove':
        if (type === 'parent') {
          this.removeParent(videoId);
        } else {
          this.removeChild(videoId);
        }
        break;
    }

    this.showRelationshipContextMenu = false;
    this.contextMenuTarget = null;
  }
}