export interface VideoItem {
  id: string;
  name: string;
  suggestedFilename?: string;
  duration?: string; // hh:mm:ss format
  size?: number;
  uploadDate?: Date; // When content was filmed/created
  downloadDate?: Date; // When you downloaded the file
  addedAt?: Date; // When video was added to the database/library
  lastProcessedDate?: Date; // When any task was last run on this video
  thumbnailUrl?: string;
  selected?: boolean;
  // Additional fields for context menu actions
  filePath?: string;
  suggestedTitle?: string;          // AI-generated title suggestion (only set after AI analysis)
  webPageTitle?: string;            // For webpage items: the original page title from MHTML (display only, not editable)
  hasTranscript?: boolean;
  hasAnalysis?: boolean;
  /** Confirmed highlights (flags) the video has; undefined where the list did not say (search hits). */
  highlightCount?: number;
  /** Whether its transcript's words have times (undefined: not known here). */
  hasWords?: boolean;
  /** Pipeline steps already done on the file (the Process menu's "N need it"). */
  audioNormalized?: boolean;
  aspectRatioFixed?: boolean;
  /** Length in seconds (`duration` is the formatted text). */
  durationSeconds?: number;
  // Searchable fields
  aiDescription?: string;
  sourceUrl?: string;
  errorMessage?: string; // Error message for failed downloads/operations
  warnings?: string[]; // Non-fatal issues from processing (queue items)
  statusNote?: string; // Neutral one-line status (queue items), e.g. why a job is waiting; drawn grey, never as an error
  tags?: string[];
  // Media type info
  mediaType?: string;
  fileExtension?: string;
  // Video metadata from ffprobe
  width?: number;
  height?: number;
  fps?: number;
  // Connections (flat, undirected links between items)
  hasConnections?: boolean; // Item participates in at least one connection

  // Parent-child relationships
  parentIds?: string[]; // Array of parent video IDs (many-to-many)
  childIds?: string[]; // Array of child video IDs (many-to-many)
  children?: VideoItem[]; // Populated child video objects
  parents?: VideoItem[]; // Populated parent video objects
  // Queue-specific fields
  titleLoading?: boolean; // True when title/filename is being fetched
  videoId?: string; // Actual database video ID (for queue items where id has a prefix)
}

export interface VideoWeek {
  weekLabel: string; // e.g., "Week of Nov 11-17, 2024"
  weekNumber?: number;
  videos: VideoItem[];
}

export interface VideoContextMenuAction {
  label: string;
  icon: string;
  action: string;
  divider?: boolean;
  disabled?: boolean;
  /** Tooltip, e.g. why a disabled item can't run. */
  title?: string;
  submenu?: VideoContextMenuAction[]; // For nested submenu items
  hasArrow?: boolean; // Show arrow indicator for submenu
}

/**
 * Delete mode options for cascade items
 */
export type DeleteMode = 'database-only' | 'file-only' | 'everything';

/**
 * Item progress for visual progress bar indicator
 */
export interface ItemProgress {
  value: number; // Progress value 0-100
  color?: string; // Optional custom color (defaults to accent color)
  label?: string; // Optional label for accessibility
  indeterminate?: boolean; // Show spinner/indeterminate progress instead of bar
  taskLabel?: string;     // Human-readable task name (e.g., "Transcribing...")
  etaLabel?: string;      // Formatted ETA (e.g., "~2:30 remaining")
  recording?: boolean;    // A live recording: offer "Stop recording"
}

/**
 * Status of a child task/item
 */
export type ChildStatus = 'pending' | 'active' | 'completed' | 'failed' | 'skipped';

/**
 * Child item that belongs to a parent video
 * Represents a sub-task, step, or related item
 */
export interface VideoChild {
  id: string;
  parentId: string;
  label: string;
  icon?: string;
  progress?: ItemProgress;
  status?: ChildStatus;
  metadata?: string;
  data?: any;
}

/**
 * Configuration for children/sub-items
 */
export interface ChildrenConfig {
  enabled: boolean;
  expandable: boolean;
  defaultExpanded: boolean;
  generator?: (video: VideoItem) => VideoChild[];
  showMasterProgress: boolean;
  masterProgressCalculator?: (video: VideoItem) => number;
  clickable?: boolean;
  showStatus?: boolean;
}
