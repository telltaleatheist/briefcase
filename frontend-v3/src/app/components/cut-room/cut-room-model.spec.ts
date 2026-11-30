import {
  CutRoomState, CutSource, EMPTY_CUT_ROOM, JOIN_SECONDS, MIN_CLIP_SECONDS,
  appendClip, appendSections, breakStory, clipFromSection, clipOrder, deleteFile, editFile, fileExportState, fileHolding, fileOutput,
  finalize, insertClipAt, isKept, isOnTimeline, itemClipIds, keptLength, keptSpans, layoutTimeline, makeStory,
  markExported, moveClip, nextJoin, parseCutRoomState, pieceFileLinks, piecesOf, placedAt, removeClips, renameStory,
  returnToBin, setJoin, storyOf, syncWithSections, trimClip, withExportsOf,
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

/** Play order with merged groups in brackets: "a [b c] d". */
function shape(s: CutRoomState): string {
  return s.items.map(it => (it.kind === 'clip' ? it.clipId : `[${it.story.clipIds.join(' ')}]`)).join(' ');
}

/** Files as "id:[a b]" / "id:c", an editing file marked with "*". */
function filesShape(s: CutRoomState): string {
  return s.files.map(f => `${f.id}${f.editing ? '*' : ''}:${f.item.kind === 'clip' ? f.item.clipId : `[${f.item.story.clipIds.join(' ')}]`}`).join(' ');
}

/** New file ids f1, f2, ... in order. */
function ids(): () => string {
  let n = 0;
  return () => `f${++n}`;
}

/**
 * Every row is in exactly one place: the bin, the timeline, or a finished file. (A file being
 * edited has its clips on the timeline; its own copy is what Export uses meanwhile.)
 */
function expectOnePlaceEach(s: CutRoomState): void {
  for (const id of Object.keys(ROWS)) {
    const onTimeline = clipOrder(s).filter(c => c === id).length;
    const inFiles = s.files.filter(f => !f.editing && itemClipIds(f.item).includes(id)).length;
    const inBin = isKept(s, id) ? 0 : 1;
    expect(onTimeline + inFiles + inBin).withContext(`row ${id}`).toBe(1);
  }
  expect(Object.keys(s.clips).sort()).toEqual(clipOrder(s).sort());
  for (const [clipId, fileId] of Object.entries(s.editing)) {
    expect(isOnTimeline(s, clipId)).withContext(`tagged ${clipId}`).toBeTrue();
    expect(s.files.find(f => f.id === fileId)?.editing).withContext(`file of ${clipId}`).toBeTrue();
  }
  for (const f of s.files.filter(x => x.editing)) {
    expect(Object.values(s.editing)).withContext(`clips of ${f.id}`).toContain(f.id);
  }
}

describe('Cut Room model', () => {
  describe('adding and removing', () => {
    it('appends a ticked row at the end, once', () => {
      let s = withClips('a', 'b');
      s = appendClip(s, clipFromSection(ROWS.a, DUR));
      expect(shape(s)).toBe('a b');
      expect(s.clips['a']).toEqual(jasmine.objectContaining({ in: 176, out: 299, boxStart: 176, boxEnd: 299, text: 'Text a' }));
    });

    it('appends several rows at the end in the order given, skipping ones already kept', () => {
      const s = appendSections(withClips('b'), [ROWS.d, ROWS.b, ROWS.a], DUR);
      expect(shape(s)).toBe('b d a');
      expect(s.clips['d']).toEqual(jasmine.objectContaining({ in: 2465, out: 2610 }));
      expect(appendSections(s, [], DUR)).toBe(s);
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

  describe('pieces: what each top-level item exports as', () => {
    it('one file per story, one per loose clip, even when loose clips sit side by side', () => {
      const s = makeStory(withClips('a', 'b', 'c', 'd'), ['a', 'b'], 's1');
      const files = piecesOf(renameStory(s, 's1', 'Voting machines'));
      expect(files.map(f => [f.kind, f.name])).toEqual([
        ['story', 'Voting machines'], ['clip', 'Christmas prophecy'], ['clip', 'Text d'],
      ]);
      expect(files[0].length).toBe(123 + 105); // fade to black: no change in length
      expect(files[1].length).toBe(212);
    });

    it('a crossfade overlaps its two clips by 0.5 s; a cut and a fade change nothing', () => {
      let s = makeStory(withClips('a', 'b', 'c'), ['a', 'b', 'c'], 's1');
      s = setJoin(setJoin(s, 'b', 'crossfade'), 'c', 'cut');
      expect(piecesOf(s)[0].length).toBe(123 + 105 + 212 - JOIN_SECONDS);
      expect(piecesOf(s)[0].joins).toEqual(['crossfade', 'cut']);
    });

    it('layout places clips end to end and finds the clip under a time', () => {
      const s = makeStory(withClips('a', 'b', 'c'), ['b', 'c'], 's1');
      const layout = layoutTimeline(s);
      expect(layout.pieces.map(f => [f.start, f.end])).toEqual([[0, 123], [123, 123 + 105 + 212]]);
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

  describe('Files: finalize, edit again, delete', () => {
    /** a b c d e on the timeline, [a b] merged and renamed, with a trim and a crossfade. */
    const bench = (): CutRoomState => {
      let s = makeStory(withClips('a', 'b', 'c', 'd', 'e'), ['a', 'b'], 's1');
      s = renameStory(s, 's1', 'Voting machines');
      s = setJoin(trimClip(s, 'a', 'in', 170, DUR), 'b', 'crossfade');
      return s;
    };

    it('Finalize all: each merged group is one file, each loose clip its own, and the timeline is empty', () => {
      const s = finalize(bench(), null, ids());
      expect(shape(s)).toBe('');
      expect(filesShape(s)).toBe('f1:[a b] f2:c f3:d f4:e');
      expect(fileOutput(s.files[0])).toEqual(jasmine.objectContaining({ kind: 'story', name: 'Voting machines', joins: ['crossfade'] }));
      expect(fileOutput(s.files[0]).clips[0].in).toBe(170);
      expect(fileOutput(s.files[1]).name).toBe('Christmas prophecy');
      expectOnePlaceEach(s);
    });

    it('Finalize selected: only the pieces holding a selected clip (all of a merged group), added at the end in play order', () => {
      const newId = ids();
      let s = finalize(bench(), ['b', 'd'], newId);
      expect(shape(s)).toBe('c e');
      expect(filesShape(s)).toBe('f1:[a b] f2:d');
      s = finalize(s, ['e', 'c'], newId);
      expect(shape(s)).toBe('');
      expect(filesShape(s)).toBe('f1:[a b] f2:d f3:c f4:e');
      expectOnePlaceEach(s);
    });

    it('Finalize with nothing to pick changes nothing', () => {
      const s = bench();
      expect(finalize(s, ['zzz'])).toBe(s);
      expect(finalize(EMPTY_CUT_ROOM, null)).toBe(EMPTY_CUT_ROOM);
    });

    it('a row in a file is not in the bin, and ticking or dropping it again does nothing', () => {
      const s = finalize(withClips('a'), null, ids());
      expect(isKept(s, 'a')).toBeTrue();
      expect(fileHolding(s, 'a')?.id).toBe('f1');
      expect(appendClip(s, clipFromSection(ROWS.a, DUR))).toBe(s);
      expect(insertClipAt(s, clipFromSection(ROWS.a, DUR), 0)).toBe(s);
      expect(keptSpans(s)).toEqual([{ id: 'a', startTime: 176, endTime: 299 }]);
    });

    it('edit again: the file comes back to the end of the timeline with its trims, order, merge, joins and name', () => {
      let s = appendClip(finalize(bench(), ['a'], ids()), clipFromSection(ROWS.e, DUR));
      s = editFile(s, 'f1');
      expect(shape(s)).toBe('c d e [a b]');
      expect(storyOf(s, 'a')).toEqual(jasmine.objectContaining({ id: 's1', name: 'Voting machines', joinBefore: { b: 'crossfade' } }));
      expect(s.clips['a'].in).toBe(170);
      expect(filesShape(s)).toBe('f1*:[a b]');
      expect(pieceFileLinks(s)).toEqual([null, null, null, { fileId: 'f1', updates: true }]);
      // Its last finalized copy is still what Export makes.
      expect(fileOutput(s.files[0]).clips.map(c => c.sectionId)).toEqual(['a', 'b']);
      expect(editFile(s, 'f1')).toBe(s); // already being edited
      expectOnePlaceEach(s);
    });

    it('finalizing it again updates that same file in place, and only then does Export see the change', () => {
      let s = finalize(bench(), null, ids()); // f1 [a b], f2 c, f3 d, f4 e
      s = markExported(s, s.files);
      s = editFile(s, 'f1');
      s = trimClip(s, 'b', 'out', 820, DUR);
      expect(fileExportState(s, s.files[0])).toBe('exported'); // not finalized yet
      s = finalize(s, null, ids());
      expect(filesShape(s)).toBe('f1:[a b] f2:c f3:d f4:e');
      expect(fileOutput(s.files[0]).clips[1].out).toBe(820);
      expect(fileExportState(s, s.files[0])).toBe('changed');
      expect(fileExportState(s, s.files[1])).toBe('exported');
      expect(shape(s)).toBe('');
      expectOnePlaceEach(s);
    });

    it('edited and finalized back unchanged, a file is still as exported', () => {
      let s = finalize(bench(), null, ids());
      s = markExported(s, s.files);
      s = finalize(editFile(s, 'f2'), null, ids());
      expect(filesShape(s)).toBe('f1:[a b] f2:c f3:d f4:e');
      expect(s.files.map(f => fileExportState(s, f))).toEqual(['exported', 'exported', 'exported', 'exported']);
    });

    it('a highlight merged into a file being edited goes into that file', () => {
      let s = finalize(bench(), ['a'], ids()); // f1 [a b]; timeline c d e
      s = editFile(s, 'f1');                   // c d e [a b]
      s = makeStory(s, ['a', 'b', 'e'], 's2');
      s = finalize(s, ['a'], ids());
      expect(filesShape(s)).toBe('f1:[e a b]');
      expect(fileOutput(s.files[0]).name).toBe('Voting machines');
      expect(shape(s)).toBe('c d');
      expectOnePlaceEach(s);
    });

    it('unmerged while being edited: the first piece keeps the file\'s place, the rest become new files right after it', () => {
      let s = finalize(bench(), null, ids()); // f1 [a b], f2 c, f3 d, f4 e
      s = editFile(s, 'f1');
      s = breakStory(s, 's1');
      expect(pieceFileLinks(s)).toEqual([{ fileId: 'f1', updates: true }, { fileId: 'f1', updates: false }]);
      s = finalize(s, null, () => 'n1');
      expect(filesShape(s)).toBe('f1:a n1:b f2:c f3:d f4:e');
      expectOnePlaceEach(s);
    });

    it('taking all of a file being edited off the timeline leaves the file in Files as last finalized', () => {
      let s = finalize(bench(), null, ids());
      const before = filesShape(s);
      s = editFile(s, 'f1');
      s = trimClip(s, 'a', 'in', 100, DUR); // an edit, then given up
      s = removeClips(s, ['a']);
      expect(filesShape(s)).toContain('f1*'); // b is still on the timeline
      s = removeClips(s, ['b']);
      expect(filesShape(s)).toBe(before);
      expect(s.files[0].clips['a'].in).not.toBe(100);
      expect(isKept(s, 'a') && isKept(s, 'b')).toBeTrue();
      expectOnePlaceEach(s);
    });

    it('a clip of a file being edited finalized into another file stays there; the file reverts without it', () => {
      let s = finalize(bench(), null, ids()); // f1:[a b] f2:c f3:d f4:e
      expect(filesShape(s)).toBe('f1:[a b] f2:c f3:d f4:e');
      const story = (s.files[0].item as { kind: 'story'; story: { id: string } }).story.id;
      s = editFile(editFile(s, 'f1'), 'f2');      // timeline: [a b] c
      s = breakStory(s, story);                    // a b c
      s = makeStory(s, ['b', 'c'], 'st-bc');       // a [b c]
      s = finalize(s, ['c'], ids());               // [b c] updates f2; a still being edited for f1
      expect(filesShape(s)).toBe('f1*:[a b] f2:[b c] f3:d f4:e');
      s = removeClips(s, ['a']);                   // done with f1: back as last finalized, less b
      expect(filesShape(s)).toBe('f1:a f2:[b c] f3:d f4:e');
      expectOnePlaceEach(s);
    });

    it('only the x deletes a file: its highlights go back to the bin', () => {
      let s = finalize(bench(), null, ids());
      s = deleteFile(s, 'f1');
      expect(filesShape(s)).toBe('f2:c f3:d f4:e');
      expect(isKept(s, 'a') || isKept(s, 'b')).toBeFalse();
      expectOnePlaceEach(s);
    });

    it('moving a file\'s only clip along the timeline keeps it being edited', () => {
      let s = appendClip(finalize(withClips('c'), null, ids()), clipFromSection(ROWS.d, DUR));
      s = editFile(s, 'f1'); // d c
      s = moveClip(s, 'c', 0);
      expect(shape(s)).toBe('c d');
      expect(s.editing).toEqual({ c: 'f1' });
      expect(filesShape(s)).toBe('f1*:c');
    });

    it('delete file: its highlights go back to the bin; deleting one being edited takes its clips off the timeline', () => {
      let s = finalize(bench(), null, ids());
      s = deleteFile(s, 'f1');
      expect(filesShape(s)).toBe('f2:c f3:d f4:e');
      expect(isKept(s, 'a') || isKept(s, 'b')).toBeFalse();
      expectOnePlaceEach(s);
      s = appendClip(editFile(s, 'f2'), clipFromSection(ROWS.a, DUR)); // c a
      s = deleteFile(s, 'f2');
      expect(shape(s)).toBe('a');
      expect(filesShape(s)).toBe('f3:d f4:e');
      expectOnePlaceEach(s);
      expect(deleteFile(s, 'nope')).toBe(s);
    });

    it('back to the bin from a file: a merged file left with one clip is that clip\'s file, one left with none is gone', () => {
      let s = finalize(bench(), ['a', 'c'], ids()); // f1 [a b], f2 c; timeline d e
      s = returnToBin(s, ['a', 'c', 'd']);
      expect(filesShape(s)).toBe('f1:b');
      expect(fileOutput(s.files[0])).toEqual(jasmine.objectContaining({ kind: 'clip', name: 'Text b' }));
      expect(shape(s)).toBe('e');
      expectOnePlaceEach(s);
    });

    it('undo and redo keep what was exported: exporting is not an edit', () => {
      const before = finalize(bench(), null, ids());
      const exported = markExported(before, before.files);
      const undone = withExportsOf(EMPTY_CUT_ROOM, exported);
      expect(undone.exported).toBe(exported.exported);
      expect(withExportsOf(exported, exported)).toBe(exported);
    });

    it('Scout\'s rows update in files too', () => {
      const s = finalize(withClips('a'), null, ids());
      const next = syncWithSections(s, [{ ...ROWS.a, description: 'Renamed' }]);
      expect(fileOutput(next.files[0]).name).toBe('Renamed');
      expect(syncWithSections(next, [{ ...ROWS.a, description: 'Renamed' }])).toBe(next);
    });

    it('keeps every row in one place through a long session', () => {
      let s = bench();
      const steps: Array<(x: CutRoomState) => CutRoomState> = [
        x => finalize(x, ['c'], () => 'n1'),
        x => editFile(x, 'n1'),
        x => makeStory(x, ['c', 'd'], 's2'),
        x => finalize(x, null, () => 'n2'),
        x => editFile(x, 'n2'),
        x => breakStory(x, storyOf(x, 'a')!.id),
        x => finalize(x, ['b'], () => 'n3'),
        x => returnToBin(x, ['e']),
        x => deleteFile(x, 'n3'),
        x => appendClip(x, clipFromSection(ROWS.b, DUR)),
        x => finalize(x, null, () => 'n4'),
      ];
      for (const step of steps) {
        s = step(s);
        expectOnePlaceEach(s);
      }
    });
  });

  describe('stored form', () => {
    it('reads back what it wrote', () => {
      const s = setJoin(makeStory(withClips('a', 'b', 'c'), ['a', 'b'], 's1'), 'b', 'crossfade');
      expect(parseCutRoomState(JSON.parse(JSON.stringify(s)))).toEqual(s);
    });

    it('reads back files, a file being edited and the export record', () => {
      let s = setJoin(makeStory(withClips('a', 'b', 'c', 'd'), ['a', 'b'], 's1'), 'b', 'crossfade');
      s = finalize(s, null, ids());
      s = markExported(s, s.files);
      s = trimClip(editFile(s, 'f1'), 'a', 'in', 100, DUR);
      const read = parseCutRoomState(JSON.parse(JSON.stringify(s)));
      expect(read).toEqual(s);
      expectOnePlaceEach(read);
    });

    it('a saved version 1 Cut Room (timeline only) loads with its timeline as it was, and no files', () => {
      const v1 = {
        version: 1,
        clips: {
          a: { sectionId: 'a', in: 170, out: 299, text: 'Text a', category: 'conspiracy', boxStart: 176, boxEnd: 299 },
          b: { sectionId: 'b', in: 700, out: 805, text: 'Text b', category: 'conspiracy', boxStart: 700, boxEnd: 805 },
          c: { sectionId: 'c', in: 1090, out: 1302, text: 'Christmas prophecy', category: 'false-prophecy', boxStart: 1090, boxEnd: 1302 },
        },
        items: [
          { kind: 'story', story: { id: 's1', name: 'Voting machines', clipIds: ['a', 'b'], joinBefore: { b: 'cut' } } },
          { kind: 'clip', clipId: 'c' },
        ],
      };
      const s = parseCutRoomState(v1);
      expect(s.version).toBe(2);
      expect(shape(s)).toBe('[a b] c');
      expect(storyOf(s, 'a')).toEqual(jasmine.objectContaining({ name: 'Voting machines', joinBefore: { b: 'cut' } }));
      expect(s.clips['a'].in).toBe(170);
      expect(s.files).toEqual([]);
      expect(s.editing).toEqual({});
      expect(s.exported).toEqual({});
      // A version 1 document never had files: any it carries are ignored.
      expect(parseCutRoomState({ ...v1, files: [{ id: 'x', item: { kind: 'clip', clipId: 'c' }, clips: v1.clips }] }).files).toEqual([]);
    });

    it('a stored row in two places is kept in the first only; tags and records with nothing to point at are dropped', () => {
      const clip = (id: string, at: number) => ({ in: at, out: at + 10, text: id });
      const raw = {
        version: 2,
        clips: { a: clip('a', 0) },
        items: [{ kind: 'clip', clipId: 'a' }],
        files: [
          { id: 'f1', item: { kind: 'clip', clipId: 'a' }, clips: { a: clip('a', 0) }, editing: false }, // a is on the timeline
          { id: 'f2', item: { kind: 'clip', clipId: 'b' }, clips: { b: clip('b', 50) }, editing: false },
          { id: 'f2', item: { kind: 'clip', clipId: 'c' }, clips: { c: clip('c', 90) }, editing: false }, // id seen twice
          { id: 'f3', item: { kind: 'clip', clipId: 'd' }, clips: { d: clip('d', 120) }, editing: true }, // nothing on the timeline
        ],
        editing: { a: 'f9', zz: 'f2' },
        exported: { f2: '["x"]', f9: '["y"]' },
      };
      const s = parseCutRoomState(raw);
      expect(shape(s)).toBe('a');
      expect(filesShape(s)).toBe('f2:b f3:d'); // f3 was being edited with nothing on the timeline: back as last finalized
      expect(s.editing).toEqual({});
      expect(s.exported).toEqual({ f2: '["x"]' });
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
      expect(parseCutRoomState({ version: 3, clips: {}, items: [] })).toBe(EMPTY_CUT_ROOM);
    });
  });
});
