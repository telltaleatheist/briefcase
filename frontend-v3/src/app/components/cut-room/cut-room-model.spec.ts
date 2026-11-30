import {
  CutRoomState, CutSource, EMPTY_CUT_ROOM, JOIN_SECONDS, MIN_CLIP_SECONDS,
  appendClip, breakStory, clipFromSection, clipOrder, filesOf, insertClipAt, keptLength, keptSpans,
  layoutTimeline, makeStory, moveClip, nextJoin, parseCutRoomState, placedAt, removeClips, renameStory,
  setJoin, storyOf, syncWithSections, trimClip,
} from './cut-room-model';

const DUR = 11560;
const row = (id: string, start: number, end: number, text = `Text ${id}`, category = 'conspiracy'): CutSource =>
  ({ id, startTime: start, endTime: end, description: text, category });

const ROWS = {
  a: row('a', 176, 299),
  b: row('b', 700, 805),
  c: row('c', 1090, 1302, 'Christmas prophecy', 'false-prophecy'),
  d: row('d', 2465, 2610),
  e: row('e', 4064, 4202),
};

/** A timeline with the given rows appended in order. */
function withClips(...ids: Array<keyof typeof ROWS>): CutRoomState {
  return ids.reduce((s, id) => appendClip(s, clipFromSection(ROWS[id], DUR)), EMPTY_CUT_ROOM);
}

/** Play order with stories in brackets: "a [b c] d". */
function shape(s: CutRoomState): string {
  return s.items.map(it => (it.kind === 'clip' ? it.clipId : `[${it.story.clipIds.join(' ')}]`)).join(' ');
}

describe('Cut Room model', () => {
  describe('adding and removing', () => {
    it('appends a ticked row at the end, once', () => {
      let s = withClips('a', 'b');
      s = appendClip(s, clipFromSection(ROWS.a, DUR));
      expect(shape(s)).toBe('a b');
      expect(s.clips['a']).toEqual(jasmine.objectContaining({ in: 176, out: 299, boxStart: 176, boxEnd: 299, text: 'Text a' }));
    });

    it('gives a point marker the minimum length, inside the video', () => {
      expect(clipFromSection(row('p', 50, 50), DUR)).toEqual(jasmine.objectContaining({ in: 50, out: 50 + MIN_CLIP_SECONDS }));
      expect(clipFromSection(row('q', DUR, DUR), DUR)).toEqual(jasmine.objectContaining({ in: DUR - MIN_CLIP_SECONDS, out: DUR }));
    });

    it('removes clips, and a story left with one clip becomes a loose clip', () => {
      let s = makeStory(withClips('a', 'b', 'c'), ['a', 'b'], 's1');
      expect(shape(s)).toBe('[a b] c');
      s = removeClips(s, ['b']);
      expect(shape(s)).toBe('a c');
      expect(s.clips['b']).toBeUndefined();
      expect(removeClips(s, ['zzz'])).toBe(s);
    });
  });

  describe('dropping onto the timeline', () => {
    it('inserts a loose clip at a gap between files', () => {
      const s = insertClipAt(withClips('a', 'c'), clipFromSection(ROWS.b, DUR), 1);
      expect(shape(s)).toBe('a b c');
    });

    it('a gap between two clips of a story puts the clip in that story, with a fade into it', () => {
      let s = makeStory(withClips('a', 'c'), ['a', 'c'], 's1');
      s = setJoin(s, 'c', 'crossfade');
      s = insertClipAt(s, clipFromSection(ROWS.b, DUR), 1);
      expect(shape(s)).toBe('[a b c]');
      const story = storyOf(s, 'b')!;
      expect(story.joinBefore).toEqual({ b: 'fade', c: 'crossfade' });
    });

    it('a gap at a story\'s edge is outside the story', () => {
      const s = makeStory(withClips('a', 'b'), ['a', 'b'], 's1');
      expect(shape(insertClipAt(s, clipFromSection(ROWS.c, DUR), 0))).toBe('c [a b]');
      expect(shape(insertClipAt(s, clipFromSection(ROWS.c, DUR), 2))).toBe('[a b] c');
    });

    it('moves a clip along the timeline, keeping its trim', () => {
      let s = trimClip(withClips('a', 'b', 'c'), 'a', 'in', 170, DUR);
      s = moveClip(s, 'a', 2); // order without a: b c; gap 2 = the end
      expect(shape(s)).toBe('b c a');
      expect(s.clips['a'].in).toBe(170);
    });

    it('dragging a clip into a story adds it; dragging it out again takes it out', () => {
      let s = makeStory(withClips('a', 'b', 'c'), ['a', 'b'], 's1');
      s = moveClip(s, 'c', 1); // between a and b
      expect(shape(s)).toBe('[a c b]');
      s = moveClip(s, 'c', 2); // after b, outside the story
      expect(shape(s)).toBe('[a b] c');
    });

    it('dropping a clip back where it was changes nothing', () => {
      const s = makeStory(withClips('a', 'b', 'c'), ['a', 'b'], 's1');
      expect(moveClip(s, 'b', 1)).toBe(s);
      expect(moveClip(s, 'c', 2)).toBe(s);
    });
  });

  describe('stories', () => {
    it('make story pulls the selected clips together at the first one\'s place, in play order', () => {
      const s = makeStory(withClips('a', 'b', 'c', 'd'), ['d', 'b'], 's1');
      expect(shape(s)).toBe('a [b d] c');
      expect(storyOf(s, 'b')!.name).toBe('Text b');
      expect(storyOf(s, 'd')!.joinBefore).toEqual({ d: 'fade' });
    });

    it('needs two clips, and making the same story again does nothing', () => {
      const one = withClips('a', 'b');
      expect(makeStory(one, ['a'], 's1')).toBe(one);
      const s = makeStory(one, ['a', 'b'], 's1');
      expect(makeStory(s, ['b', 'a'], 's2')).toBe(s);
    });

    it('a clip from an existing story keeps the story\'s name and its joins', () => {
      let s = makeStory(withClips('a', 'b', 'c'), ['a', 'b'], 's1');
      s = renameStory(s, 's1', 'Voting machines');
      s = setJoin(s, 'b', 'cut');
      s = makeStory(s, ['a', 'b', 'c'], 's2');
      expect(shape(s)).toBe('[a b c]');
      const story = storyOf(s, 'a')!;
      expect(story.name).toBe('Voting machines');
      expect(story.joinBefore).toEqual({ b: 'cut', c: 'fade' });
    });

    it('a story made from the middle of another goes after what is left of it', () => {
      const s = makeStory(makeStory(withClips('a', 'b', 'c', 'd'), ['a', 'b', 'c'], 's1'), ['b', 'd'], 's2');
      expect(shape(s)).toBe('[a c] [b d]');
    });

    it('break story splits it into loose clips in place', () => {
      const s = breakStory(makeStory(withClips('a', 'b', 'c', 'd'), ['b', 'c'], 's1'), 's1');
      expect(shape(s)).toBe('a b c d');
    });

    it('renames (trimmed, never to nothing) and cycles joins fade, cut, crossfade', () => {
      let s = makeStory(withClips('a', 'b'), ['a', 'b'], 's1');
      s = renameStory(s, 's1', '  The   machines ');
      expect(storyOf(s, 'a')!.name).toBe('The machines');
      expect(renameStory(s, 's1', '   ')).toBe(s);
      expect(nextJoin('fade')).toBe('cut');
      expect(nextJoin('cut')).toBe('crossfade');
      expect(nextJoin('crossfade')).toBe('fade');
      expect(setJoin(s, 'a', 'cut')).toBe(s); // no join into a story's first clip
    });
  });

  describe('trimming', () => {
    it('reaches past the analysis box, held to the video and the minimum length', () => {
      let s = withClips('a');
      s = trimClip(s, 'a', 'in', 100, DUR);
      expect(s.clips['a'].in).toBe(100);
      s = trimClip(s, 'a', 'in', -50, DUR);
      expect(s.clips['a'].in).toBe(0);
      s = trimClip(s, 'a', 'in', 9999, DUR);
      expect(s.clips['a'].in).toBe(299 - MIN_CLIP_SECONDS);
      s = trimClip(s, 'a', 'out', DUR + 100, DUR);
      expect(s.clips['a'].out).toBe(DUR);
      s = trimClip(s, 'a', 'out', 0, DUR);
      expect(s.clips['a'].out).toBe(s.clips['a'].in + MIN_CLIP_SECONDS);
    });

    it('ripples: a longer clip pushes the later ones along, nothing overlaps', () => {
      let s = withClips('a', 'b');
      const before = layoutTimeline(s);
      expect(before.clips[1].start).toBe(123);
      s = trimClip(s, 'a', 'out', 309, DUR);
      const after = layoutTimeline(s);
      expect(after.clips[0].end).toBe(133);
      expect(after.clips[1].start).toBe(133);
      expect(after.duration).toBe(133 + 105);
    });
  });

  describe('files', () => {
    it('one file per story, one per loose clip, even when loose clips sit side by side', () => {
      const s = makeStory(withClips('a', 'b', 'c', 'd'), ['a', 'b'], 's1');
      const files = filesOf(renameStory(s, 's1', 'Voting machines'));
      expect(files.map(f => [f.kind, f.name])).toEqual([
        ['story', 'Voting machines'], ['clip', 'Christmas prophecy'], ['clip', 'Text d'],
      ]);
      expect(files[0].length).toBe(123 + 105); // fade to black: no change in length
      expect(files[1].length).toBe(212);
    });

    it('a crossfade overlaps its two clips by 0.5 s; a cut and a fade change nothing', () => {
      let s = makeStory(withClips('a', 'b', 'c'), ['a', 'b', 'c'], 's1');
      s = setJoin(setJoin(s, 'b', 'crossfade'), 'c', 'cut');
      expect(filesOf(s)[0].length).toBe(123 + 105 + 212 - JOIN_SECONDS);
      expect(filesOf(s)[0].joins).toEqual(['crossfade', 'cut']);
    });

    it('layout places clips end to end and finds the clip under a time', () => {
      const s = makeStory(withClips('a', 'b', 'c'), ['b', 'c'], 's1');
      const layout = layoutTimeline(s);
      expect(layout.files.map(f => [f.start, f.end])).toEqual([[0, 123], [123, 123 + 105 + 212]]);
      expect(layout.clips.map(c => c.joinBefore)).toEqual([null, null, 'fade']);
      expect(placedAt(layout, 130)!.clip.sectionId).toBe('b');
      expect(placedAt(layout, 1e9)!.clip.sectionId).toBe('c');
      expect(placedAt(layoutTimeline(EMPTY_CUT_ROOM), 0)).toBeNull();
    });

    it('Scout sees the trimmed ranges and their total', () => {
      const s = trimClip(withClips('a', 'b'), 'a', 'in', 172, DUR);
      expect(keptSpans(s)).toEqual([{ id: 'a', startTime: 172, endTime: 299 }, { id: 'b', startTime: 700, endTime: 805 }]);
      expect(keptLength(s)).toBe(127 + 105);
      expect(clipOrder(s)).toEqual(['a', 'b']);
    });
  });

  describe('keeping up with Scout', () => {
    it('takes a renamed or re-filed row\'s text, and an untrimmed clip follows its row\'s edges', () => {
      const s = trimClip(withClips('a', 'b'), 'b', 'out', 810, DUR);
      const next = syncWithSections(s, [
        { ...ROWS.a, startTime: 170, endTime: 300, description: 'Renamed' },
        { ...ROWS.b, startTime: 690 },
      ]);
      expect(next.clips['a']).toEqual(jasmine.objectContaining({ in: 170, out: 300, text: 'Renamed', boxStart: 170 }));
      expect(next.clips['b']).toEqual(jasmine.objectContaining({ in: 700, out: 810, boxStart: 690 }));
    });

    it('returns the same state when nothing changed, and keeps clips whose row is gone', () => {
      const s = withClips('a', 'b');
      expect(syncWithSections(s, [ROWS.a, ROWS.b])).toBe(s);
      expect(syncWithSections(s, [])).toBe(s);
    });
  });

  describe('stored form', () => {
    it('reads back what it wrote', () => {
      const s = setJoin(makeStory(withClips('a', 'b', 'c'), ['a', 'b'], 's1'), 'b', 'crossfade');
      expect(parseCutRoomState(JSON.parse(JSON.stringify(s)))).toEqual(s);
    });

    it('drops what is malformed instead of trusting it', () => {
      const raw = {
        version: 1,
        clips: {
          a: { in: 1, out: 5, text: 'A' },
          b: { in: 9, out: 3 },          // out before in
          c: { in: 10, out: 20, text: 'C' },
          d: { in: 30, out: 40, text: 'D' },
        },
        items: [
          { kind: 'clip', clipId: 'a' },
          { kind: 'clip', clipId: 'a' }, // seen twice
          { kind: 'clip', clipId: 'b' },
          { kind: 'story', story: { id: 's', name: '', clipIds: ['c', 'zz'], joinBefore: {} } }, // one real clip
          { kind: 'weird' },
        ],
      };
      const s = parseCutRoomState(raw);
      expect(shape(s)).toBe('a c');
      expect(Object.keys(s.clips).sort()).toEqual(['a', 'c']); // d is in no item
      expect(parseCutRoomState(null)).toBe(EMPTY_CUT_ROOM);
      expect(parseCutRoomState({ version: 2, clips: {}, items: [] })).toBe(EMPTY_CUT_ROOM);
    });
  });
});
