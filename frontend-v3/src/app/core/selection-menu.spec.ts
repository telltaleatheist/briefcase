import { VideoItem } from '../models/video.model';
import { MenuEntry, MenuItem, SelectionMenuContext, buildSelectionMenu, selectionHeader, selectionTotals, stepNeeds } from './selection-menu';

const v = (id: string, over: Partial<VideoItem> = {}): VideoItem => ({ id, name: `${id}.mp4`, filePath: `/x/${id}.mp4`, ...over } as VideoItem);

const ctx = (items: VideoItem[], over: Partial<SelectionMenuContext> = {}): SelectionMenuContext => ({
  items,
  presets: [],
  collections: [],
  aiBlocked: null,
  desktop: true,
  ...over,
});

const item = (entries: readonly MenuEntry[], id: string): MenuItem | undefined =>
  entries.find((e): e is MenuItem => e.kind === 'item' && e.id === id);
const ids = (entries: readonly MenuEntry[]) => entries.map(e => (e.kind === 'item' ? e.id : e.kind));

describe('stepNeeds', () => {
  const items = [
    v('a', { hasTranscript: true, hasAnalysis: true, hasWords: true, audioNormalized: true, aspectRatioFixed: true }),
    v('b', { hasTranscript: true, hasWords: false }),
    v('c'),
    v('w', { mediaType: 'webpage' }),
  ];

  it('counts the videos each step would still do something for', () => {
    expect(stepNeeds(items, 'transcribe')).toBe(1);
    expect(stepNeeds(items, 'ai-analyze')).toBe(2);
    expect(stepNeeds(items, 'normalize-audio')).toBe(2);
    expect(stepNeeds(items, 'fix-aspect-ratio')).toBe(2);
  });

  it('only offers Align Words for a transcript whose words have no times', () => {
    expect(stepNeeds(items, 'align-words')).toBe(1);
    expect(stepNeeds([v('d', { hasTranscript: true })], 'align-words')).toBe(0); // not known: not offered
  });
});

describe('selectionTotals and the header', () => {
  const items = [
    v('a', { durationSeconds: 3600, size: 1000, hasTranscript: true, hasAnalysis: true, hasWords: true }),
    v('b', { durationSeconds: 1800, size: 500, hasTranscript: true }),
    v('w', { mediaType: 'webpage', size: 20 }),
  ];

  it('adds up length, size and what is done', () => {
    expect(selectionTotals(items)).toEqual({
      count: 3, videos: 2, length: 5400, bytes: 1520, transcribed: 2, analyzed: 1, wordsAligned: 1,
    });
  });

  it('heads the menu with what is selected and how long it runs', () => {
    expect(selectionHeader(items.slice(0, 2))).toBe('2 videos · 01:30:00');
    expect(selectionHeader(items)).toBe('3 items · 01:30:00');
    expect(selectionHeader([items[2]])).toBe('1 web archive');
  });
});

describe('buildSelectionMenu', () => {
  const five = ['a', 'b', 'c', 'd', 'e'].map((id, i) => v(id, { hasTranscript: i < 3, hasAnalysis: i < 1, durationSeconds: 600 }));

  it('in Collections, offers taking the selection out of the collection, just before Remove from Library', () => {
    const one = buildSelectionMenu(ctx([v('a')], { inCollection: 'Run of show' }));
    expect(ids(one).slice(-3)).toEqual(['divider', 'remove-from-collection', 'remove']);
    expect(item(one, 'remove-from-collection')?.label).toBe('Remove from "Run of show"');
    expect(item(one, 'remove-from-collection')?.danger).toBeFalsy();
    expect(item(buildSelectionMenu(ctx([v('a'), v('b')], { inCollection: 'listed' })), 'remove-from-collection')?.label).toBe('Remove 2 from their Collections');
    expect(item(buildSelectionMenu(ctx([v('a')])), 'remove-from-collection')).toBeUndefined();
  });

  it('lays the menu out in order, Remove last and red', () => {
    const menu = buildSelectionMenu(ctx(five, { collections: [{ id: 't1', name: 'Run of show' }] }));
    expect(ids(menu)).toEqual([
      'header', 'open-scout',
      'divider', 'process', 'process-reveal',
      'divider', 'add-to-collection', 'connect',
      'divider', 'show-in-finder', 'copy-titles',
      'refresh-thumbnail',
      'divider', 'remove',
    ]);
    expect(menu[0]).toEqual({ kind: 'header', label: '5 videos · 00:50:00' });
    expect(item(menu, 'open-scout')?.label).toBe('Open in Scout as tabs, in order');
    expect(item(menu, 'process-reveal')?.label).toBe('Process 5…');
    expect(item(menu, 'connect')?.label).toBe('Connect these 5');
    expect(item(menu, 'remove')).toEqual(jasmine.objectContaining({ label: 'Remove 5 from Library…', danger: true }));
    expect(ids(item(menu, 'add-to-collection')?.submenu ?? [])).toEqual(['collection:new', 'divider', 'collection:t1']);
  });

  it('says how many need each step, and greys a step none need', () => {
    const done = v('z', { hasTranscript: true, hasAnalysis: true, audioNormalized: true, aspectRatioFixed: true, hasWords: true });
    const process = item(buildSelectionMenu(ctx([...five, done])), 'process')?.submenu ?? [];
    expect(item(process, 'process:step:transcribe')).toEqual(jasmine.objectContaining({ hint: '2 need it' }));
    expect(item(process, 'process:step:ai-analyze')?.hint).toBe('4 need it');
    const all = item(buildSelectionMenu(ctx([done])), 'process')?.submenu ?? [];
    expect(item(all, 'process:step:transcribe')).toEqual(jasmine.objectContaining({ disabled: true, hint: 'none need it' }));
  });

  it('greys AI steps with the reason while Crucible is down, but not the file steps', () => {
    const process = item(buildSelectionMenu(ctx(five, { aiBlocked: 'Crucible is not running.' })), 'process')?.submenu ?? [];
    expect(item(process, 'process:step:transcribe')).toEqual(jasmine.objectContaining({ disabled: true, reason: 'Crucible is not running.' }));
    expect(item(process, 'process:step:normalize-audio')?.disabled).toBeUndefined();
  });

  it('counts a preset by the videos that need any of its steps', () => {
    const presets = [{ id: 'p', name: 'Transcribe + Analyze', steps: [{ type: 'transcribe' as const, config: {} }, { type: 'ai-analyze' as const, config: {} }] }];
    const process = item(buildSelectionMenu(ctx(five, { presets })), 'process')?.submenu ?? [];
    expect(item(process, 'process:preset:p')?.hint).toBe('4 need it');
  });

  it('gives one video its own items, and Show in Finder only for one', () => {
    const one = buildSelectionMenu(ctx([v('a', { hasTranscript: true, suggestedTitle: 'Better' })]));
    expect(item(one, 'open-scout')?.label).toBe('Open in Scout');
    expect(item(one, 'connect')).toBeUndefined();
    expect(item(one, 'show-in-finder')?.disabled).toBeFalse();
    for (const id of ['info', 'transcript', 'media-player', 'rename', 'suggested-title', 'discard-suggestions']) {
      expect(item(one, id)).withContext(id).toBeDefined();
    }
    expect(item(buildSelectionMenu(ctx(five)), 'show-in-finder')?.disabled).toBeTrue();
    expect(item(buildSelectionMenu(ctx(five, { desktop: false })), 'show-in-finder')).toBeUndefined();
  });

  it('offers web archives the browser and a title, not Scout or Process', () => {
    const menu = buildSelectionMenu(ctx([v('w', { mediaType: 'webpage' })]));
    expect(item(menu, 'open-browser')).toBeDefined();
    expect(item(menu, 'generate-title')).toBeDefined();
    expect(item(menu, 'open-scout')).toBeUndefined();
    expect(item(menu, 'process')).toBeUndefined();
  });
});
