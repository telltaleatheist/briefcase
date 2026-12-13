import { VideoItem } from '../models/video.model';
import { PIPELINE_STEPS, PipelinePreset, PipelineStepType } from './stores/pipeline-presets.service';
import { classifyItemKind } from './item-kind';
import { formatHms } from './format';
import type { MenuEntry, MenuItem } from '../ui/menu/menu-entry';

export type { MenuEntry, MenuItem };

const divider: MenuEntry = { kind: 'divider' };

/** A step a video can still use: the Process menu's "N need it". */
export type NeedStep = PipelineStepType;

/** Whether a video still needs a step (documents and web archives need none). */
export function needsStep(video: VideoItem, step: NeedStep): boolean {
  if (classifyItemKind(video) !== 'video') return false;
  switch (step) {
    case 'fix-aspect-ratio': return video.aspectRatioFixed !== true;
    case 'normalize-audio': return video.audioNormalized !== true;
    case 'transcribe': return video.hasTranscript !== true;
    case 'ai-analyze': return video.hasAnalysis !== true;
    // Placing words needs a transcript, and only helps one whose words have no times.
    case 'align-words': return video.hasTranscript === true && video.hasWords === false;
  }
}

/** How many of the videos need a step. */
export function stepNeeds(videos: readonly VideoItem[], step: NeedStep): number {
  return videos.filter(v => needsStep(v, step)).length;
}

/** What a selection adds up to: the multi-select inspector's totals and the menu's header. */
export interface SelectionTotals {
  count: number;
  videos: number;
  /** Seconds of the items with a length. */
  length: number;
  /** Bytes on disk of the items with a size. */
  bytes: number;
  transcribed: number;
  analyzed: number;
  /** Videos whose transcript's words have times. */
  wordsAligned: number;
}

export function selectionTotals(items: readonly VideoItem[]): SelectionTotals {
  const totals: SelectionTotals = { count: items.length, videos: 0, length: 0, bytes: 0, transcribed: 0, analyzed: 0, wordsAligned: 0 };
  for (const item of items) {
    totals.length += item.durationSeconds ?? 0;
    totals.bytes += item.size ?? 0;
    if (classifyItemKind(item) !== 'video') continue;
    totals.videos++;
    if (item.hasTranscript) totals.transcribed++;
    if (item.hasAnalysis) totals.analyzed++;
    if (item.hasWords) totals.wordsAligned++;
  }
  return totals;
}

/** "5 videos · 03:12:40", "1 web archive", "3 items · 00:40:00". */
export function selectionHeader(items: readonly VideoItem[]): string {
  const totals = selectionTotals(items);
  const kinds = new Set(items.map(classifyItemKind));
  const noun =
    kinds.size === 1 && kinds.has('video') ? ['video', 'videos'] :
    kinds.size === 1 && kinds.has('web') ? ['web archive', 'web archives'] :
    kinds.size === 1 && kinds.has('doc') ? ['document', 'documents'] : ['item', 'items'];
  const head = `${totals.count} ${totals.count === 1 ? noun[0] : noun[1]}`;
  return totals.length > 0 ? `${head} · ${formatHms(totals.length)}` : head;
}

export interface SelectionMenuContext {
  readonly items: readonly VideoItem[];
  readonly presets: readonly PipelinePreset[];
  /** The collections to offer under Add to Collection (most recent first). */
  readonly collections: readonly { id: string; name: string }[];
  /** Why AI steps cannot run now (Crucible not ready), or null when they can. */
  readonly aiBlocked: string | null;
  /** Running in the desktop app (Show in Finder, Open in Media Player). */
  readonly desktop: boolean;
  /**
   * Shown in Collections: the collection the rows are listed under (its name), or `'listed'` in
   * the all-collections view, where each row comes out of the collection it is listed in.
   * Absent elsewhere: no Remove from Collection.
   */
  readonly inCollection?: string | 'listed';
}

const AI_STEPS: readonly NeedStep[] = ['transcribe', 'ai-analyze', 'align-words'];

function needHint(n: number): string {
  return n === 0 ? 'none need it' : `${n} need it`;
}

/** A Process ▸ entry for one step or a preset: greyed when no one needs it, or Crucible is down for an AI step. */
function processEntry(id: string, label: string, steps: readonly NeedStep[], ctx: SelectionMenuContext): MenuItem {
  const need = ctx.items.filter(v => steps.some(step => needsStep(v, step))).length;
  const needsAi = steps.some(step => AI_STEPS.includes(step));
  if (need > 0 && needsAi && ctx.aiBlocked) {
    return { kind: 'item', id, label, hint: needHint(need), disabled: true, reason: ctx.aiBlocked };
  }
  return need > 0
    ? { kind: 'item', id, label, hint: needHint(need) }
    : { kind: 'item', id, label, hint: needHint(0), disabled: true, reason: 'Every selected video already has this.' };
}

/**
 * The Library's right-click menu for a selection, in the order the redesign
 * lays it out. Pure: the host runs the chosen item's `id`:
 *
 * open-scout, open-browser, process:step:<type>, process:preset:<id>,
 * process-reveal, collection:new, collection:<id>, connect, show-in-finder,
 * copy-titles, info, transcript, media-player, rename, suggested-title,
 * discard-suggestions, refresh-thumbnail, generate-title, remove-from-collection, remove.
 */
export function buildSelectionMenu(ctx: SelectionMenuContext): MenuEntry[] {
  const items = ctx.items;
  const n = items.length;
  if (n === 0) return [];
  const single = n === 1;
  const first = items[0];
  const videos = items.filter(v => classifyItemKind(v) === 'video');
  const webs = items.filter(v => classifyItemKind(v) === 'web');
  const entries: MenuEntry[] = [{ kind: 'header', label: selectionHeader(items) }];

  // ── Open
  if (videos.length > 0) {
    entries.push({
      kind: 'item',
      id: 'open-scout',
      label: videos.length > 1 ? 'Open in Scout as tabs, in order' : 'Open in Scout',
      icon: 'scout',
      shortcut: '⌘O',
    });
  }
  if (webs.length > 0) {
    entries.push({ kind: 'item', id: 'open-browser', label: webs.length > 1 ? `Open ${webs.length} in Browser` : 'Open in Browser', icon: 'archive' });
  }

  // ── Process
  if (videos.length > 0) {
    const steps: MenuEntry[] = PIPELINE_STEPS.map(step => processEntry(`process:step:${step.type}`, step.label, [step.type], ctx));
    if (ctx.presets.length > 0) {
      steps.push(divider);
      for (const preset of ctx.presets) {
        steps.push(processEntry(`process:preset:${preset.id}`, preset.name, preset.steps.map(s => s.type), ctx));
      }
    }
    entries.push(divider);
    entries.push({ kind: 'item', id: 'process', label: 'Process', icon: 'bolt', submenu: steps });
    entries.push({ kind: 'item', id: 'process-reveal', label: single ? 'Process…' : `Process ${n}…`, shortcut: '⌘P' });
  }
  if (webs.length > 0 && webs.length === n) {
    entries.push(
      ctx.aiBlocked
        ? { kind: 'item', id: 'generate-title', label: 'Generate Title with AI', disabled: true, reason: ctx.aiBlocked }
        : { kind: 'item', id: 'generate-title', label: 'Generate Title with AI' },
    );
  }

  // ── Organize
  entries.push(divider);
  const collections: MenuEntry[] = [{ kind: 'item', id: 'collection:new', label: 'New Collection…', icon: 'plus' }];
  if (ctx.collections.length > 0) {
    collections.push(divider);
    for (const c of ctx.collections) collections.push({ kind: 'item', id: `collection:${c.id}`, label: c.name, icon: 'collection' });
  }
  entries.push({ kind: 'item', id: 'add-to-collection', label: 'Add to Collection', icon: 'collection', submenu: collections });
  if (n > 1) {
    entries.push({ kind: 'item', id: 'connect', label: `Connect these ${n}`, icon: 'link' });
  }

  // ── The files
  entries.push(divider);
  if (ctx.desktop) {
    entries.push(
      single
        ? { kind: 'item', id: 'show-in-finder', label: 'Show in Finder', icon: 'folder', shortcut: '⇧⌘R', disabled: !first.filePath, reason: first.filePath ? undefined : 'This item has no file.' }
        : { kind: 'item', id: 'show-in-finder', label: 'Show in Finder', icon: 'folder', disabled: true, reason: 'Finder shows one file at a time: select one item.' },
    );
  }
  entries.push({ kind: 'item', id: 'copy-titles', label: single ? 'Copy Title' : 'Copy Titles', icon: 'copy', shortcut: '⇧⌘C' });

  // ── One item: what the old menu had for it
  if (single) {
    const more: MenuEntry[] = [
      { kind: 'item', id: 'info', label: 'More Info', icon: 'info' },
    ];
    if (classifyItemKind(first) === 'video') {
      more.push({ kind: 'item', id: 'transcript', label: 'View Transcript', icon: 'text', disabled: !first.hasTranscript, reason: first.hasTranscript ? undefined : 'It has no transcript yet.' });
      if (ctx.desktop) more.push({ kind: 'item', id: 'media-player', label: 'Open in Media Player', icon: 'play' });
    }
    more.push({ kind: 'item', id: 'rename', label: 'Rename…', icon: 'edit' });
    if (first.suggestedTitle) more.push({ kind: 'item', id: 'suggested-title', label: 'Edit Suggested Title…', icon: 'edit' });
    entries.push(divider, ...more);
  }
  const withSuggestions = items.filter(v => v.suggestedTitle).length;
  if (withSuggestions > 0) {
    entries.push({ kind: 'item', id: 'discard-suggestions', label: withSuggestions > 1 ? `Discard ${withSuggestions} Suggestions` : 'Discard Suggestion' });
  }
  if (videos.length > 0) {
    entries.push({ kind: 'item', id: 'refresh-thumbnail', label: videos.length > 1 ? `Refresh ${videos.length} Thumbnails` : 'Refresh Thumbnail', icon: 'refresh' });
  }

  // ── Last, in red
  entries.push(divider);
  if (ctx.inCollection) {
    // Out of the collection only: the items stay in the library.
    const from = ctx.inCollection === 'listed' ? 'its Collection' : `"${ctx.inCollection}"`;
    entries.push({ kind: 'item', id: 'remove-from-collection', label: single ? `Remove from ${from}` : `Remove ${n} from ${ctx.inCollection === 'listed' ? 'their Collections' : from}`, icon: 'close' });
  }
  entries.push({ kind: 'item', id: 'remove', label: single ? 'Remove from Library…' : `Remove ${n} from Library…`, icon: 'trash', shortcut: '⌘⌫', danger: true });
  return entries;
}
