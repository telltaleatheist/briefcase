import {
  CutProject, CutRoomState, EMPTY_CUT_ROOM, NewId, SourcedHighlight, UNTITLED,
  addHighlights, addSource, clipFromHighlight, commonJoin, createProject, deleteProjects, duplicateProjects, insertClips,
  joinTargets, keptSectionIds, keptSpans, layoutProject, markExported, moveClip, nameFromText, openProject, parseCutRoomState,
  projectById, projectExportState, projectFromSelection, projectLength, projectsFromEach, projectsUsing, removeClips,
  removeHighlightEverywhere, removeSource, renameProject, replaceProject, setJoins, setOpenProject, toStored, trimClip,
  usageLabel, videosUsed, withExportsOf, DEFAULT_JOIN, JOIN_SECONDS, copyClips, copyToProject, joinProblem, nearestSeam, pasteClips,
  pasteGap, pasteIntoOpen, splitClip, splitProblem, CutRoomState as State, MIN_CLIP_SECONDS, bladeTargets, clipOrder, connectHighlights,
  connectedAt, copySelection, laneMove, liftClip, lowerClip, moveConnected, pasteCopied, projectFingerprint, settleConnected, trimConnected,
  autoName, legacyNamed, settleNames,
  FULL_VIDEO_ID, canReplaceSource, setFraming, setShape, withFullVideo,
} from './cut-room-model';

/** Ids p1, p2, ... and c1, c2, ... in the order they are made (after `prefix`, for a second series). */
function ids(prefix = ''): NewId {
  const n = { project: 0, clip: 0 };
  return kind => `${prefix}${kind === 'project' ? 'p' : 'c'}${++n[kind]}`;
}

const DUR = 10_000;
const durationOf = () => DUR;
const hl = (id: string, start: number, end: number, videoId = 'v1', text = `Text ${id}`, category = 'hate'): SourcedHighlight =>
  ({ id, videoId, startTime: start, endTime: end, description: text, category });

const A = hl('a', 100, 200);
const B = hl('b', 500, 560, 'v1', 'Globalists poison the water', 'conspiracy');
const C = hl('c', 900, 960);
const X = hl('x', 40, 70, 'v2', 'From the other stream');

/** One project "Cold open" holding a, b, c, open. */
function coldOpen(): CutRoomState {
  const make = ids();
  const s = createProject(EMPTY_CUT_ROOM, make('project'), 'Cold open');
  return addHighlights(s, [A, B, C], durationOf, null, make);
}

const order = (p: CutProject | null) => p?.clips.map(c => c.sectionId) ?? [];

describe('Cut Room projects', () => {
  describe('create, open, rename', () => {
    it('a new project is blank, at the end of the list, and opens', () => {
      const s = createProject(coldOpen(), 'n1');
      expect(s.projects.map(p => p.name)).toEqual(['Cold open', UNTITLED]);
      expect(s.openProjectId).toBe('n1');
      expect(openProject(s)!.clips).toEqual([]);
    });

    it('names stay apart: Untitled Project, then Untitled Project 2', () => {
      const s = createProject(createProject(EMPTY_CUT_ROOM, 'n1'), 'n2');
      expect(s.projects.map(p => p.name)).toEqual([UNTITLED, `${UNTITLED} 2`]);
    });

    it('opening is a choice of project, not of anything else', () => {
      const s = createProject(coldOpen(), 'n1');
      expect(setOpenProject(s, 'p1').openProjectId).toBe('p1');
      expect(setOpenProject(s, 'nope').openProjectId).toBeNull();
      expect(setOpenProject(s, 'n1')).toBe(s);
    });

    it('rename tidies the name, and an unchanged one changes nothing', () => {
      const s = coldOpen();
      expect(projectById(renameProject(s, 'p1', '  The   opening '), 'p1')!.name).toBe('The opening');
      expect(renameProject(s, 'p1', 'Cold open')).toBe(s);
      expect(renameProject(s, 'nope', 'X')).toBe(s);
    });
  });

  describe('duplicate and delete', () => {
    it('a duplicate is a copy right after its original, with its own clips, and the open project stays open', () => {
      const s = coldOpen();
      const d = duplicateProjects(s, ['p1'], ids('d'));
      expect(d.projects.map(p => p.name)).toEqual(['Cold open', 'Cold open copy']);
      const [orig, copy] = d.projects;
      expect(copy.id).not.toBe(orig.id);
      expect(order(copy)).toEqual(order(orig));
      expect(copy.clips.map(c => c.id).some(id => orig.clips.some(o => o.id === id))).toBeFalse();
      expect(d.openProjectId).toBe('p1');
      // Changing the copy never changes the original.
      const trimmed = replaceProject(d, trimClip(copy, copy.clips[0].id, 'in', 120, DUR));
      expect(projectById(trimmed, 'p1')!.clips[0].in).toBe(100);
      expect(duplicateProjects(duplicateProjects(s, ['p1'], ids('d')), ['p1'], ids('e')).projects.map(p => p.name))
        .toEqual(['Cold open', 'Cold open copy 2', 'Cold open copy']);
    });

    it('deleting the open project opens the next one, else the one before, else none', () => {
      let s = createProject(createProject(coldOpen(), 'n1', 'Two'), 'n2', 'Three');
      s = setOpenProject(s, 'n1');
      expect(deleteProjects(s, ['n1']).openProjectId).toBe('n2');
      expect(deleteProjects(setOpenProject(s, 'n2'), ['n2']).openProjectId).toBe('n1');
      expect(deleteProjects(s, ['p1', 'n1', 'n2'])).toEqual({ ...s, projects: [], openProjectId: null });
      expect(deleteProjects(s, ['nope'])).toBe(s);
      // Another project going leaves the open one open.
      expect(deleteProjects(s, ['p1']).openProjectId).toBe('n1');
    });
  });

  describe('adding highlights: never used up', () => {
    it('+ adds to the end of the open project, a copy of the highlight from its own video', () => {
      const s = coldOpen();
      const p = openProject(s)!;
      expect(order(p)).toEqual(['a', 'b', 'c']);
      expect(p.clips[0]).toEqual({ id: 'c1', videoId: 'v1', sectionId: 'a', in: 100, out: 200, text: 'Text a', category: 'hate', boxStart: 100, boxEnd: 200, join: null });
      expect(p.clips.slice(1).map(c => c.join)).toEqual(['cut', 'cut']);
    });

    it('the same highlight goes into as many projects as you like, and twice into one', () => {
      let s = coldOpen();
      s = addHighlights(s, [A], durationOf, null, ids('n'));
      expect(order(openProject(s))).toEqual(['a', 'b', 'c', 'a']);
      s = addHighlights(createProject(s, 'n1', 'Short'), [A], durationOf);
      expect(projectsUsing(s, 'v1', 'a').map(p => p.name)).toEqual(['Cold open', 'Short']);
      expect(usageLabel(s, 'v1', 'a')).toBe('in 2 projects');
      expect(usageLabel(s, 'v1', 'b')).toBe('in Cold open');
      expect(usageLabel(s, 'v1', 'zzz')).toBeNull();
      // The same id in another video is another highlight.
      expect(usageLabel(s, 'v2', 'a')).toBeNull();
    });

    it('a drop puts them where they land, in the order given', () => {
      const s = addHighlights(coldOpen(), [X, A], durationOf, 1, ids('n'));
      expect(order(openProject(s))).toEqual(['a', 'x', 'a', 'b', 'c']);
      expect(openProject(s)!.clips[1].videoId).toBe('v2');
    });

    it('with no project open, a new project is made for them, named after the first', () => {
      const s = addHighlights(EMPTY_CUT_ROOM, [B], durationOf, null, ids());
      expect(s.projects.map(p => [p.name, p.named])).toEqual([['Globalists poison the water', false]]);
      expect(s.openProjectId).toBe('p1');
      expect(order(openProject(s))).toEqual(['b']);
    });

    it('a point marker gets the shortest clip, held to its video', () => {
      expect(clipFromHighlight(hl('m', 50, 50), 1000, 'k')).toEqual(jasmine.objectContaining({ in: 50, out: 51 }));
      expect(clipFromHighlight(hl('m', 999.5, 999.5), 1000, 'k')).toEqual(jasmine.objectContaining({ in: 999, out: 1000 }));
    });
  });

  describe('New Project from each, and from the selection', () => {
    it('from each: one project per highlight, named after its text, in order, one change; the first opens', () => {
      const before = coldOpen();
      const s = projectsFromEach(before, [B, X], durationOf, ids('n'));
      expect(s.projects.map(p => p.name)).toEqual(['Cold open', 'Globalists poison the water', 'From the other stream']);
      expect(s.projects.slice(1).map(order)).toEqual([['b'], ['x']]);
      expect(s.openProjectId).toBe(s.projects[1].id);
      expect(projectsFromEach(before, [], durationOf)).toBe(before);
    });

    it('from the selection: one project of them all, in list order, named after the first', () => {
      const s = projectFromSelection(EMPTY_CUT_ROOM, [B, A, X], durationOf, ids());
      expect(s.projects.length).toBe(1);
      expect(openProject(s)!.name).toBe('Globalists poison the water');
      expect(order(openProject(s))).toEqual(['b', 'a', 'x']);
    });

    it('a long text makes a name cut at a word, without a dangling comma', () => {
      const long = 'Says blockchain will absolutely be the Mark of the Beast, Antichrist will use it, and tells viewers not to be scared of any of it';
      const name = nameFromText(long);
      expect(name.length).toBeLessThanOrEqual(80);
      expect(long.startsWith(name)).toBeTrue();
      expect(/[ ,]$/.test(name)).toBeFalse();
      expect(nameFromText('   ')).toBe(UNTITLED);
    });
  });

  describe('editing the open project', () => {
    const p = () => openProject(coldOpen())!;

    it('removes clips; the new first clip loses its join', () => {
      const out = removeClips(p(), ['c1']);
      expect(order(out)).toEqual(['b', 'c']);
      expect(out.clips[0].join).toBeNull();
      expect(removeClips(p(), ['nope'])).toEqual(p());
    });

    it('reorders: a clip moved first loses its join, one moved off the front gets a cut', () => {
      const moved = moveClip(p(), 'c3', 0);
      expect(order(moved)).toEqual(['c', 'a', 'b']);
      expect(moved.clips.map(c => c.join)).toEqual([null, 'cut', 'cut']);
      expect(order(moveClip(p(), 'c1', 2))).toEqual(['b', 'c', 'a']);
      const same = p();
      expect(moveClip(same, 'c2', 1)).toBe(same);
    });

    it('trims, held to the minimum length and the video', () => {
      const project = p();
      expect(trimClip(project, 'c1', 'in', 90, DUR).clips[0].in).toBe(90);
      expect(trimClip(project, 'c1', 'in', 199.5, DUR).clips[0].in).toBe(199);
      expect(trimClip(project, 'c1', 'out', 99999, 300).clips[0].out).toBe(300);
      expect(trimClip(project, 'c1', 'in', -5, DUR).clips[0].in).toBe(0);
      expect(trimClip(project, 'c1', 'in', 100, DUR)).toBe(project);
    });

    it('sets joins: never on the first clip; Between clips picks what it sets', () => {
      const project = p();
      const set = setJoins(project, ['c1', 'c2'], 'crossfade');
      expect(set.clips.map(c => c.join)).toEqual([null, 'crossfade', 'cut']);
      expect(projectLength(set)).toBe(100 + 60 + 60 - 0.5);
      expect(joinTargets(project, new Set())).toEqual(['c2', 'c3']);
      expect(joinTargets(project, new Set(['c2']))).toEqual(['c2']);
      expect(joinTargets(project, new Set(['c1']))).toEqual([]);
      expect(joinTargets(project, new Set(['c1', 'c2']))).toEqual(['c2']);
      expect(joinTargets(project, new Set(['c1', 'c3']))).toEqual(['c3']);
      expect(commonJoin(set, ['c2', 'c3'])).toBeNull();
      expect(commonJoin(set, ['c2'])).toBe('crossfade');
    });

    it('lays the clips end to end, each its own piece', () => {
      const layout = layoutProject(p());
      expect(layout.clips.map(c => [c.start, c.end, c.joinBefore])).toEqual([[0, 100, null], [100, 160, 'cut'], [160, 220, 'cut']]);
      expect(layout.duration).toBe(220);
      expect(layoutProject(null).clips).toEqual([]);
    });

    it('inserts at a gap', () => {
      const out = insertClips(p(), [clipFromHighlight(X, DUR, 'k')], 0);
      expect(order(out)).toEqual(['x', 'a', 'b', 'c']);
      expect(out.clips[1].join).toBe('cut');
    });
  });

  describe('imported sources', () => {
    it('adds another video once (never the Cut Room\'s own), and removing it leaves the projects\' clips', () => {
      let s = addSource(coldOpen(), 'v2', 'v1');
      expect(s.sources).toEqual(['v2']);
      expect(addSource(s, 'v2', 'v1')).toBe(s);
      expect(addSource(s, 'v1', 'v1')).toBe(s);
      s = addHighlights(s, [X], durationOf);
      const gone = removeSource(s, 'v2');
      expect(gone.sources).toEqual([]);
      expect(order(openProject(gone))).toEqual(['a', 'b', 'c', 'x']);
      expect(videosUsed(gone, 'v1')).toEqual(['v2']);
      expect(removeSource(gone, 'v2')).toBe(gone);
    });
  });

  describe('Scout: kept means used in any project', () => {
    it('ticks the highlights of this video in any project, and outlines each distinct trim', () => {
      let s = addHighlights(coldOpen(), [X], durationOf);
      s = duplicateProjects(s, ['p1'], ids('d'));
      expect([...keptSectionIds(s, 'v1')].sort()).toEqual(['a', 'b', 'c']);
      expect([...keptSectionIds(s, 'v2')]).toEqual(['x']);
      expect(keptSpans(s, 'v1').length).toBe(3);
    });

    it('untick takes the highlight out of every project', () => {
      let s = addHighlights(createProject(coldOpen(), 'n1'), [A, A], durationOf);
      s = removeHighlightEverywhere(s, 'v1', 'a');
      expect(projectsUsing(s, 'v1', 'a')).toEqual([]);
      expect(order(projectById(s, 'p1'))).toEqual(['b', 'c']);
    });
  });

  describe('export state', () => {
    it('new until exported, exported as it is, changed after an edit (a rename counts)', () => {
      const s = coldOpen();
      const p = openProject(s)!;
      expect(projectExportState(s, p)).toBe('new');
      const done = markExported(s, [p]);
      expect(projectExportState(done, p)).toBe('exported');
      const renamed = renameProject(done, 'p1', 'Opening');
      expect(projectExportState(renamed, projectById(renamed, 'p1')!)).toBe('changed');
    });

    it('undo and redo keep what has been exported since', () => {
      const before = coldOpen();
      const after = renameProject(before, 'p1', 'Opening');
      const exported = markExported(after, [projectById(after, 'p1')!]);
      expect(withExportsOf(before, exported).exported).toBe(exported.exported);
      expect(withExportsOf(before, before)).toBe(before);
    });
  });

  describe('stored form', () => {
    it('round-trips through what the backend stores', () => {
      let s = addSource(addHighlights(coldOpen(), [X], durationOf), 'v2', 'v1');
      s = markExported(s, [openProject(s)!]);
      s = createProject(s, 'n1');
      const stored = toStored(s);
      expect(stored.projects.map(p => p.exported === null)).toEqual([false, true]);
      expect(parseCutRoomState(JSON.parse(JSON.stringify(stored)))).toEqual(s);
    });

    it('drops what is malformed instead of trusting it', () => {
      const raw = {
        version: 3,
        openProjectId: 'gone',
        sources: ['v2', 'v2', 7],
        projects: [
          { id: 'p1', name: '  ', clips: [
            { id: 'k1', videoId: 'v1', sectionId: 's', in: 5, out: 3 },
            { id: 'k2', videoId: 'v1', sectionId: 's', in: 5, out: 9, join: 'wipe' },
            { id: 'k2', videoId: 'v1', sectionId: 's', in: 1, out: 9 },
          ] },
          { id: 'p1', name: 'Twice' },
          null,
        ],
      };
      const s = parseCutRoomState(raw);
      expect(s.projects.length).toBe(1);
      expect(s.projects[0].name).toBe(UNTITLED);
      expect(s.projects[0].clips.map(c => [c.id, c.join])).toEqual([['k2', null]]);
      expect(s.openProjectId).toBeNull();
      expect(s.sources).toEqual(['v2']);
    });

    it('a version 3 Cut Room (before connected clips) reads as having none', () => {
      const raw = { ...toStored(coldOpen()), version: 3 } as any;
      for (const p of raw.projects) delete p.connected;
      const s = parseCutRoomState(JSON.parse(JSON.stringify(raw)));
      expect(order(openProject(s))).toEqual(['a', 'b', 'c']);
      expect(openProject(s)!.connected).toEqual([]);
      expect(s.version).toBe(4);
    });

    it('an older Cut Room, null or garbage reads as empty', () => {
      expect(parseCutRoomState({ version: 2, clips: {}, items: [], files: [] })).toBe(EMPTY_CUT_ROOM);
      expect(parseCutRoomState(null)).toBe(EMPTY_CUT_ROOM);
      expect(parseCutRoomState('x')).toBe(EMPTY_CUT_ROOM);
    });
  });

  describe('joins: cuts unless the user puts a transition there', () => {
    const p = () => openProject(coldOpen())!;

    it('every new seam is a plain cut', () => {
      expect(DEFAULT_JOIN).toBe('cut');
      expect(p().clips.map(c => c.join)).toEqual([null, 'cut', 'cut']);
    });

    it('a stored fade stays a fade; a stored seam with no join reads as a cut, not a fade', () => {
      const raw = toStored(coldOpen());
      raw.projects[0].clips[1].join = 'fade';
      raw.projects[0].clips[2].join = null;
      const s = parseCutRoomState(JSON.parse(JSON.stringify(raw)));
      expect(s.projects[0].clips.map(c => c.join)).toEqual([null, 'fade', 'cut']);
    });

    it('says why a join can\'t be: the first clip, a gone clip, a crossfade with no room', () => {
      const project = p();
      expect(joinProblem(project, 'c2', 'fade')).toBeNull();
      expect(joinProblem(project, 'c2', 'crossfade')).toBeNull();
      expect(joinProblem(project, 'c1', 'fade')).toContain('first clip');
      expect(joinProblem(project, 'nope', 'fade')).toContain('no longer');
      // A clip shorter than its crossfades (a video under a second long).
      const tiny: CutProject = { ...project, clips: project.clips.map((c, i) => (i === 1 ? { ...c, in: 0, out: JOIN_SECONDS / 2 } : c)) };
      expect(joinProblem(tiny, 'c2', 'crossfade')).toContain('too short');
      expect(joinProblem(tiny, 'c3', 'crossfade')).toContain('too short');
      expect(joinProblem(tiny, 'c2', 'fade')).toBeNull();
    });

    it('finds the seam nearest the pointer, within reach', () => {
      const layout = layoutProject(p());
      expect(nearestSeam(layout, 103, 5)?.clip.id).toBe('c2');
      expect(nearestSeam(layout, 150, 5)).toBeNull();
      expect(nearestSeam(layout, 158, 5)?.clip.id).toBe('c3');
      // Never before the first clip.
      expect(nearestSeam(layout, 0, 5)).toBeNull();
    });
  });

  describe('the Blade', () => {
    const p = () => setJoins(setJoins(openProject(coldOpen())!, ['c2'], 'fade'), ['c3'], 'crossfade');

    it('cuts a clip in two: the first keeps its id and the join in, the second a new id, a cut, and the join out', () => {
      const project = p();
      const out = splitClip(project, 'c2', 520, 'k');
      expect(out.clips.map(c => [c.id, c.in, c.out, c.join])).toEqual([
        ['c1', 100, 200, null], ['c2', 500, 520, 'fade'], ['k', 520, 560, 'cut'], ['c3', 900, 960, 'crossfade'],
      ]);
      const [first, second] = [out.clips[1], out.clips[2]];
      for (const half of [first, second]) {
        expect([half.videoId, half.sectionId, half.text, half.category, half.boxStart, half.boxEnd])
          .toEqual(['v1', 'b', 'Globalists poison the water', 'conspiracy', 500, 560]);
      }
      expect(projectLength(out)).toBe(projectLength(project));
      expect(splitProblem(project, 'c2', 520)).toBeNull();
    });

    it('refuses a half under the minimum, a cut outside the clip, a gone clip', () => {
      const project = p();
      expect(splitProblem(project, 'c2', 500.5)).toContain('at least');
      expect(splitProblem(project, 'c2', 559.5)).toContain('at least');
      expect(splitProblem(project, 'c2', 600)).toContain('inside');
      expect(splitProblem(project, 'nope', 520)).toContain('no longer');
      expect(splitClip(project, 'c2', 500.5, 'k')).toBe(project);
      expect(splitClip(project, 'nope', 520, 'k')).toBe(project);
    });
  });

  describe('copy, cut, paste, copy to another project', () => {
    const p = () => setJoins(openProject(coldOpen())!, ['c2', 'c3'], 'crossfade');

    it('copies in play order: joins between neighbours kept, the first none, a gap a cut', () => {
      const project = p();
      expect(copyClips(project, ['c3', 'c2']).map(c => [c.id, c.join])).toEqual([['c2', null], ['c3', 'crossfade']]);
      expect(copyClips(project, ['c1', 'c3']).map(c => [c.id, c.join])).toEqual([['c1', null], ['c3', 'cut']]);
      expect(copyClips(project, [])).toEqual([]);
    });

    it('pastes with new ids, a cut into the first, the joins between kept, the next clip\'s join kept', () => {
      const project = p();
      const copied = copyClips(project, ['c2', 'c3']);
      const out = pasteClips(project, copied, 1, ids('n'));
      expect(out.clips.map(c => [c.id, c.join])).toEqual([
        ['c1', null], ['nc1', 'cut'], ['nc2', 'crossfade'], ['c2', 'crossfade'], ['c3', 'crossfade'],
      ]);
      expect(pasteClips(project, copied, 0, ids('n')).clips.map(c => c.join)).toEqual([null, 'crossfade', 'cut', 'crossfade', 'crossfade']);
      expect(pasteClips(project, [], 0)).toBe(project);
    });

    it('pastes after the clip the playhead is in, else at the nearest seam', () => {
      const layout = layoutProject(p());
      expect(pasteGap(layout, 50)).toBe(1);
      expect(pasteGap(layout, 100)).toBe(1);
      expect(pasteGap(layout, 0)).toBe(0);
      expect(pasteGap(layout, 219.9)).toBe(3);
      expect(pasteGap(layout, 220)).toBe(3);
      expect(pasteGap(layoutProject(null), 5)).toBe(0);
    });

    it('a paste from another video\'s Cut Room lists that video as a source', () => {
      const s = coldOpen();
      const other = clipFromHighlight(X, DUR, 'x1');
      const { state: next, ids: pasted } = pasteIntoOpen(s, { clips: [other], connected: [] }, null, 0, 'v1', ids('n'));
      expect(order(openProject(next))).toEqual(['a', 'b', 'c', 'x']);
      expect(pasted).toEqual(['nc1']);
      expect(next.sources).toEqual(['v2']);
      expect(pasteIntoOpen(s, { clips: [], connected: [] }, null, 0, 'v1').state).toBe(s);
    });

    it('copies to the end of another project, leaving the open one as it is', () => {
      let s = createProject(coldOpen(), 'p2', 'Short');
      s = setOpenProject(s, 'p1');
      const before = openProject(s)!;
      const next = copyToProject(s, 'p2', ['c3', 'c2'], ids('n'));
      expect(openProject(next)).toBe(before);
      expect(projectById(next, 'p2')!.clips.map(c => [c.id, c.sectionId, c.join])).toEqual([['nc1', 'b', null], ['nc2', 'c', 'cut']]);
      expect(copyToProject(s, 'p1', ['c1'])).toBe(s);
      expect(copyToProject(s, 'gone', ['c1'])).toBe(s);
    });
  });

  // ── Connected clips: lanes above and below the storyline ──────────────────
  // coldOpen's storyline: a (c1) 0-100, b (c2) 100-160, c (c3) 160-220. X is 30 s of v2.
  describe('connected clips', () => {
    /** Each connected clip of the open project: [id, lane, start, end, anchor]. */
    const lanes = (s: State) => layoutProject(openProject(s)).connected.map(p => [p.clip.id, p.lane, p.start, p.end, p.clip.anchorId]);
    const Y = hl('y', 10, 20, 'v2', 'Music');
    /** coldOpen with X connected above a at 50 (k1: 50-80). */
    const withX = (lane = 1, t = 50) => connectHighlights(coldOpen(), [X], durationOf, lane, t, ids('k'));
    const p = (s: State) => openProject(s)!;

    describe('placing', () => {
      it('a highlight dropped above or below connects to the storyline clip it starts over, at its place on it', () => {
        expect(lanes(withX())).toEqual([['kc1', 1, 50, 80, 'c1']]);
        expect(lanes(withX(-1, 130))).toEqual([['kc1', -1, 130, 160, 'c2']]);
        expect(p(withX()).connected[0]).toEqual(jasmine.objectContaining({ videoId: 'v2', sectionId: 'x', in: 40, out: 70, offset: 50 }));
        // The storyline is as it was.
        expect(order(p(withX()))).toEqual(['a', 'b', 'c']);
      });

      it('several go one after another from the drop', () => {
        const s = connectHighlights(coldOpen(), [X, Y], durationOf, 2, 90, ids('k'));
        expect(lanes(s)).toEqual([['kc1', 2, 90, 120, 'c1'], ['kc2', 2, 120, 130, 'c2']]);
      });

      it('starts inside the storyline: a drop past its end is held a second before it (the clip may hang past)', () => {
        expect(lanes(withX(1, 500))).toEqual([['kc1', 1, 219, 249, 'c3']]);
        expect(lanes(withX(1, -20))).toEqual([['kc1', 1, 0, 30, 'c1']]);
      });

      it('with nothing to connect to (no storyline, no project, lane 0) they go onto the storyline', () => {
        const empty = createProject(EMPTY_CUT_ROOM, 'p1');
        expect(p(connectHighlights(empty, [X], durationOf, 1, 0, ids('k'))).clips.map(c => c.sectionId)).toEqual(['x']);
        expect(openProject(connectHighlights(EMPTY_CUT_ROOM, [X], durationOf, 1, 0, ids('k')))!.clips.length).toBe(1);
        expect(order(p(connectHighlights(coldOpen(), [X], durationOf, 0, 0, ids('k'))))).toEqual(['a', 'b', 'c', 'x']);
      });
    });

    describe('lanes', () => {
      it('a clip dropped onto an occupied spot goes to the next free lane outward; edge to edge shares the lane', () => {
        let s = withX();
        s = connectHighlights(s, [X], durationOf, 1, 60, ids('m'));
        s = connectHighlights(s, [X], durationOf, 1, 80, ids('n'));
        s = connectHighlights(s, [X], durationOf, -1, 60, ids('o'));
        s = connectHighlights(s, [X], durationOf, -1, 70, ids('q'));
        expect(lanes(s).map(([id, lane]) => [id, lane])).toEqual([['kc1', 1], ['mc1', 2], ['nc1', 1], ['oc1', -1], ['qc1', -2]]);
      });

      it('laneMove steps over the storyline', () => {
        expect(laneMove(1, 1)).toBe(2);
        expect(laneMove(1, -1)).toBe(-1);
        expect(laneMove(-1, 1)).toBe(1);
        expect(laneMove(-2, 3)).toBe(2);
        expect(laneMove(3, 0)).toBe(3);
      });
    });

    describe('connected to their storyline clip', () => {
      it('move with it when it moves, keeping their place on it', () => {
        const s = withX();
        const moved = moveClip(p(s), 'c1', 2);
        expect(moved.clips.map(c => c.sectionId)).toEqual(['b', 'c', 'a']);
        expect(lanes(replaceProject(s, moved))).toEqual([['kc1', 1, 170, 200, 'c1']]);
      });

      it('move when a clip before it is trimmed, and stay put when their own is trimmed at its start', () => {
        const s = connectHighlights(coldOpen(), [X], durationOf, 1, 110, ids('k')); // over b, 10 s in
        expect(lanes(replaceProject(s, trimClip(p(s), 'c1', 'out', 150, DUR)))).toEqual([['kc1', 1, 60, 90, 'c2']]);
        expect(lanes(replaceProject(s, trimClip(p(s), 'c2', 'in', 520, DUR)))).toEqual([['kc1', 1, 110, 140, 'c2']]);
      });

      it('go to the clip they now start over when theirs is trimmed out from under them', () => {
        const s = withX(); // 50 s into a
        expect(lanes(replaceProject(s, trimClip(p(s), 'c1', 'out', 130, DUR)))).toEqual([['kc1', 1, 50, 80, 'c2']]);
        expect(p(replaceProject(s, trimClip(p(s), 'c1', 'out', 130, DUR))).connected[0].offset).toBe(20);
      });

      it('are deleted with it; deleting one of them leaves the storyline alone', () => {
        const s = withX();
        expect(removeClips(p(s), ['c1']).connected).toEqual([]);
        expect(removeClips(p(s), ['c2']).connected.length).toBe(1);
        const gone = removeClips(p(s), ['kc1']);
        expect(gone.connected).toEqual([]);
        expect(gone.clips).toBe(p(s).clips);
        // Scout's untick takes them too.
        expect(openProject(removeHighlightEverywhere(s, 'v2', 'x'))!.connected).toEqual([]);
      });

      it('a blade through their clip leaves them on the half they are over', () => {
        const s = withX(); // 50 s into a (100-200 source)
        const cut = splitClip(p(s), 'c1', 140, 'h');
        expect(lanes(replaceProject(s, cut))).toEqual([['kc1', 1, 50, 80, 'h']]);
        expect(cut.connected[0].offset).toBe(10);
        expect(lanes(replaceProject(s, splitClip(p(s), 'c1', 160, 'h')))).toEqual([['kc1', 1, 50, 80, 'c1']]);
      });

      it('settling with nothing to change changes nothing', () => {
        const project = p(withX());
        expect(settleConnected(project)).toBe(project);
      });
    });

    describe('moving and trimming them', () => {
      it('slide along a lane and up or down lanes, stepping over the storyline; where they land on one, they move outward', () => {
        const s = connectHighlights(withX(), [Y], durationOf, 1, 100, ids('m')); // mc1: 100-110, lane 1
        expect(lanes(replaceProject(s, moveConnected(p(s), ['kc1'], 10, 0)))).toEqual([['mc1', 1, 100, 110, 'c2'], ['kc1', 1, 60, 90, 'c1']]);
        expect(lanes(replaceProject(s, moveConnected(p(s), ['kc1'], 0, -1)))).toEqual([['mc1', 1, 100, 110, 'c2'], ['kc1', -1, 50, 80, 'c1']]);
        // Onto mc1: the moved one gives way.
        expect(lanes(replaceProject(s, moveConnected(p(s), ['kc1'], 45, 0)))).toEqual([['mc1', 1, 100, 110, 'c2'], ['kc1', 2, 95, 125, 'c1']]);
        // Several at once keep their spacing.
        expect(lanes(replaceProject(s, moveConnected(p(s), ['kc1', 'mc1'], 20, 1))).map(([id, lane, start]) => [id, lane, start]))
          .toEqual([['kc1', 2, 70], ['mc1', 2, 120]]);
        expect(moveConnected(p(s), ['kc1'], 0, 0)).toBe(p(s));
      });

      it('trimming the start moves where it starts (its end stays); neither side runs over a clip beside it in its lane', () => {
        const s = connectHighlights(withX(), [Y], durationOf, 1, 100, ids('m')); // kc1 50-80 (40-70 source), mc1 100-110
        expect(lanes(replaceProject(s, trimConnected(p(s), 'kc1', 'in', 50, DUR)))[0]).toEqual(['kc1', 1, 60, 80, 'c1']);
        expect(lanes(replaceProject(s, trimConnected(p(s), 'kc1', 'in', 0, DUR)))[0]).toEqual(['kc1', 1, 10, 80, 'c1']);
        // Out: stops at mc1's start (20 s more).
        expect(lanes(replaceProject(s, trimConnected(p(s), 'kc1', 'out', 200, DUR)))[0]).toEqual(['kc1', 1, 50, 100, 'c1']);
        // mc1's start: as far back as its footage goes (source 0: 10 s earlier) ...
        expect(lanes(replaceProject(s, trimConnected(p(s), 'mc1', 'in', 0, DUR)))[1]).toEqual(['mc1', 1, 90, 110, 'c1']);
        // ... and no further than kc1's end, once kc1 is longer.
        const longer = trimConnected(p(s), 'kc1', 'out', 85, DUR); // kc1 now ends at 95
        expect(lanes(replaceProject(s, trimConnected(longer, 'mc1', 'in', 0, DUR)))[1]).toEqual(['mc1', 1, 95, 110, 'c1']);
        // Never under the minimum length; trimClip trims them too.
        expect(trimConnected(p(s), 'kc1', 'out', 0, DUR).connected[0].out).toBe(40 + MIN_CLIP_SECONDS);
        expect(trimClip(p(s), 'kc1', 'out', 60, DUR)).toEqual(trimConnected(p(s), 'kc1', 'out', 60, DUR));
      });
    });

    describe('in and out of the storyline', () => {
      it('a storyline clip lifted out closes the gap and connects where it was dropped, its own connected clips going with it', () => {
        const s = connectHighlights(coldOpen(), [Y], durationOf, 1, 110, ids('k')); // kc1 over b, 10 s in
        const lifted = liftClip(p(s), 'c2', 1, 100);
        expect(lifted.clips.map(c => c.sectionId)).toEqual(['a', 'c']);
        expect(lanes(replaceProject(s, lifted))).toEqual([['c2', 1, 100, 160, 'c3'], ['kc1', 2, 110, 120, 'c3']]);
        // A drop after the clip lands where that footage is once the gap closes.
        expect(lanes(replaceProject(s, liftClip(p(s), 'c2', -1, 200)))[0]).toEqual(['c2', -1, 140, 200, 'c3']);
        // The storyline's only clip stays.
        const one = replaceProject(s, removeClips(p(s), ['c1', 'c3']));
        expect(liftClip(p(one), 'c2', 1, 0)).toBe(p(one));
      });

      it('a connected clip put into the storyline goes in at the seam, meeting the clip before with a cut', () => {
        const s = connectHighlights(withX(), [Y], durationOf, 1, 170, ids('m')); // mc1 over c
        const lowered = lowerClip(p(s), 'kc1', 1);
        expect(lowered.clips.map(c => [c.sectionId, c.join])).toEqual([['a', null], ['x', 'cut'], ['b', 'cut'], ['c', 'cut']]);
        expect(lowered.clips[1]).toEqual(jasmine.objectContaining({ id: 'kc1', in: 40, out: 70 }));
        // What was connected after it moves right with its clip.
        expect(lanes(replaceProject(s, lowered))).toEqual([['mc1', 1, 200, 210, 'c3']]);
      });
    });

    describe('blade at the playhead', () => {
      it('cuts the selected clips under it in any lane, else the storyline clip under it', () => {
        const layout = layoutProject(p(withX()));
        expect(bladeTargets(layout, new Set(), 60)).toEqual([{ id: 'c1', time: 160 }]);
        expect(bladeTargets(layout, new Set(['kc1']), 60)).toEqual([{ id: 'kc1', time: 50 }]);
        expect(bladeTargets(layout, new Set(['kc1', 'c1']), 60)).toEqual([{ id: 'c1', time: 160 }, { id: 'kc1', time: 50 }]);
        // Selected but not under the playhead: the storyline's.
        expect(bladeTargets(layout, new Set(['kc1']), 90)).toEqual([{ id: 'c1', time: 190 }]);
      });

      it('splits a connected clip into two in its lane, the second starting at the cut', () => {
        const s = withX();
        expect(splitProblem(p(s), 'kc1', 50)).toBeNull();
        expect(splitProblem(p(s), 'kc1', 40.5)).toContain('at least');
        const cut = splitClip(p(s), 'kc1', 50, 'h');
        expect(lanes(replaceProject(s, cut))).toEqual([['kc1', 1, 50, 60, 'c1'], ['h', 1, 60, 80, 'c1']]);
      });
    });

    describe('copy and paste', () => {
      it('copying a storyline clip takes its connected clips; a connected clip alone is loose, keeping its spacing', () => {
        const s = connectHighlights(withX(), [Y], durationOf, -1, 120, ids('m')); // mc1 over b
        const both = copySelection(p(s), ['c1']);
        expect(both.clips.map(c => c.id)).toEqual(['c1']);
        expect(both.connected.map(c => [c.id, c.anchorId, c.offset])).toEqual([['kc1', 'c1', 50]]);
        const loose = copySelection(p(s), ['mc1', 'kc1']);
        expect(loose.clips).toEqual([]);
        expect(loose.connected.map(c => [c.id, c.anchorId, c.offset, c.lane])).toEqual([['kc1', '', 0, 1], ['mc1', '', 70, -1]]);
      });

      it('pastes storyline clips at the gap with their connected clips, and loose ones at the playhead in their lanes', () => {
        const s = withX();
        const copied = copySelection(p(s), ['c1']);
        const out = pasteCopied(p(s), copied, 3, 0, ids('n'));
        expect(out.ids).toEqual(['nc1', 'nc2']);
        expect(lanes(replaceProject(s, out.project))).toEqual([['kc1', 1, 50, 80, 'c1'], ['nc2', 1, 270, 300, 'nc1']]);
        const loose = pasteCopied(p(s), copySelection(p(s), ['kc1']), null, 150, ids('n'));
        expect(lanes(replaceProject(s, loose.project))[1]).toEqual(['nc1', 1, 150, 180, 'c2']);
        // Into an empty project there is nothing to connect to: onto the storyline.
        const blank = { id: 'e', name: 'E', named: true, clips: [], connected: [] };
        expect(pasteCopied(blank, copySelection(p(s), ['kc1']), null, 0, ids('n')).project.clips.map(c => c.sectionId)).toEqual(['x']);
      });

      it('copies to another project with the connected clips', () => {
        let s = createProject(withX(), 'p2', 'Short');
        s = setOpenProject(s, 'p1');
        const next = copyToProject(s, 'p2', ['c1'], ids('n'));
        const target = projectById(next, 'p2')!;
        expect(target.clips.map(c => c.id)).toEqual(['nc1']);
        expect(target.connected.map(c => [c.id, c.anchorId, c.offset])).toEqual([['nc2', 'nc1', 50]]);
      });
    });

    describe('the rest of the Cut Room sees them', () => {
      it('selection order: the storyline, then connected clips by start', () => {
        const s = connectHighlights(withX(), [Y], durationOf, 2, 10, ids('m'));
        expect(clipOrder(p(s))).toEqual(['c1', 'c2', 'c3', 'mc1', 'kc1']);
        expect(clipOrder(null)).toEqual([]);
      });

      it('what plays at a time: none past the storyline\'s end', () => {
        const layout = layoutProject(p(withX(1, 500)));
        expect(connectedAt(layout, 219.5).map(c => c.clip.id)).toEqual(['kc1']);
        expect(connectedAt(layout, 220)).toEqual([]);
        expect(connectedAt(layout, 218)).toEqual([]);
      });

      it('kept, used and exported: they count like clips', () => {
        const s = withX();
        expect(keptSectionIds(s, 'v2')).toEqual(new Set(['x']));
        expect(videosUsed(s, 'v1')).toEqual(['v2']);
        expect(projectFingerprint(p(coldOpen()))).toBe(JSON.stringify(['Cold open', ['cut', 'cut'], p(coldOpen()).clips.map(c => [c.videoId, c.in, c.out])]));
        expect(projectFingerprint(p(s))).not.toBe(projectFingerprint(p(coldOpen())));
        expect(projectFingerprint(moveConnected(p(s), ['kc1'], 5, 0))).not.toBe(projectFingerprint(p(s)));
      });

      it('a duplicate project has its own connected clips, attached to its own clips', () => {
        const s = duplicateProjects(withX(), ['p1'], ids('d'));
        const copy = s.projects[1];
        expect(copy.connected.map(c => [c.id, c.anchorId])).toEqual([['dc4', 'dc1']]);
      });

      it('round-trip through the stored form; what is malformed is dropped', () => {
        const s = withX();
        expect(parseCutRoomState(JSON.parse(JSON.stringify(toStored(s))))).toEqual(s);
        const raw = toStored(s) as any;
        raw.projects[0].connected.push(
          { ...raw.projects[0].connected[0], id: 'bad1', lane: 0 },
          { ...raw.projects[0].connected[0], id: 'bad2', anchorId: 'nope' },
          { ...raw.projects[0].connected[0], id: 'c2' },
        );
        expect(openProject(parseCutRoomState(raw))!.connected.map(c => c.id)).toEqual(['kc1']);
      });
    });
  });
});

describe('Cut Room project names: a project is named after its first clip until someone names it', () => {
  const names = (s: CutRoomState) => s.projects.map(p => p.name);
  const open = (s: CutRoomState) => openProject(s)!;
  /** A new project (not named), holding a, b, c, open. */
  function auto(): CutRoomState {
    const make = ids();
    return addHighlights(createProject(EMPTY_CUT_ROOM, make('project')), [A, B, C], durationOf, null, make);
  }

  it('a new project is Untitled Project, then takes its first clip\'s name', () => {
    const blank = createProject(EMPTY_CUT_ROOM, 'p1');
    expect(open(blank)).toEqual(jasmine.objectContaining({ name: UNTITLED, named: false }));
    expect(names(auto())).toEqual(['Text a']);
    expect(autoName(open(auto()))).toBe('Text a');
  });

  it('follows the first storyline clip through every edit, and undo is just the state before', () => {
    const s = auto();
    const p = open(s);
    // Reordered: b first.
    const moved = replaceProject(s, moveClip(p, p.clips[1].id, 0));
    expect(names(moved)).toEqual(['Globalists poison the water']);
    // The first removed.
    expect(names(replaceProject(s, removeClips(p, [p.clips[0].id])))).toEqual(['Globalists poison the water']);
    // Something put in front of it.
    expect(names(addHighlights(s, [X], durationOf, 0, ids('n')))).toEqual(['From the other stream']);
    // Pasted in front.
    expect(names(replaceProject(s, pasteClips(p, copyClips(p, [p.clips[2].id]), 0, ids('n'))))).toEqual(['Text c']);
    // Bladed: both halves are the same highlight, so the name stays.
    expect(names(replaceProject(s, splitClip(p, p.clips[0].id, 150, 'half')))).toEqual(['Text a']);
    // Lifted into a lane: a lane clip names nothing; the new first storyline clip does.
    const lifted = replaceProject(s, liftClip(p, p.clips[0].id, 1, 0));
    expect(open(lifted).connected.map(c => c.sectionId)).toEqual(['a']);
    expect(names(lifted)).toEqual(['Globalists poison the water']);
    // Every clip gone: Untitled Project again.
    expect(names(replaceProject(s, removeClips(p, p.clips.map(c => c.id))))).toEqual([UNTITLED]);
    // A connected clip dropped in names nothing either.
    expect(names(connectHighlights(s, [X], durationOf, 1, 0, ids('n')))).toEqual(['Text a']);
  });

  it('a name typed sticks whatever the clips do; an empty one hands it back to its first clip', () => {
    const named = renameProject(auto(), 'p1', 'My cut');
    expect(open(named)).toEqual(jasmine.objectContaining({ name: 'My cut', named: true }));
    const p = open(named);
    expect(names(replaceProject(named, moveClip(p, p.clips[2].id, 0)))).toEqual(['My cut']);
    expect(names(replaceProject(named, removeClips(p, p.clips.map(c => c.id))))).toEqual(['My cut']);
    const cleared = renameProject(named, 'p1', '   ');
    expect(open(cleared)).toEqual(jasmine.objectContaining({ name: 'Text a', named: false }));
    // Clearing a project that follows its clip already changes nothing.
    expect(renameProject(cleared, 'p1', '')).toBe(cleared);
    // Confirming the name it follows (Enter in the rename box) does not pin it.
    expect(renameProject(cleared, 'p1', 'Text a')).toBe(cleared);
    // createProject with a name is a name given.
    expect(open(createProject(EMPTY_CUT_ROOM, 'p1', 'Given')).named).toBeTrue();
  });

  it('automatic names stay apart, by list order, and do not swap or move on later edits', () => {
    // Two projects whose first clip is a.
    let s = projectsFromEach(EMPTY_CUT_ROOM, [A, A], durationOf, ids());
    expect(names(s)).toEqual(['Text a', 'Text a 2']);
    // Editing the second (not its first clip) leaves both names where they were.
    const second = projectById(s, 'p2')!;
    s = replaceProject(s, insertClips(second, [clipFromHighlight(B, DUR, 'x1')]));
    expect(names(s)).toEqual(['Text a', 'Text a 2']);
    expect(settleNames(s)).toBe(s);
    // Edit the first: still the same.
    s = replaceProject(s, insertClips(projectById(s, 'p1')!, [clipFromHighlight(C, DUR, 'x2')]));
    expect(names(s)).toEqual(['Text a', 'Text a 2']);
    // A name typed takes its name first: an automatic one already called that moves aside.
    s = createProject(s, 'p3', 'Text a 2');
    expect(names(s)).toEqual(['Text a', 'Text a 3', 'Text a 2']);
    // The first going, the next takes its name.
    expect(names(deleteProjects(s, ['p1']))).toEqual(['Text a', 'Text a 2']);
  });

  it('a duplicate of an automatic project is automatic, numbered; of a named one, "<name> copy"', () => {
    const d = duplicateProjects(auto(), ['p1'], ids('d'));
    expect(d.projects.map(p => [p.name, p.named])).toEqual([['Text a', false], ['Text a 2', false]]);
    const n = duplicateProjects(renameProject(auto(), 'p1', 'Mine'), ['p1'], ids('d'));
    expect(n.projects.map(p => [p.name, p.named])).toEqual([['Mine', true], ['Mine copy', true]]);
  });

  it('new projects from highlights follow their first clip', () => {
    const each = projectsFromEach(EMPTY_CUT_ROOM, [A, B], durationOf, ids());
    expect(each.projects.map(p => [p.name, p.named])).toEqual([['Text a', false], ['Globalists poison the water', false]]);
    const sel = projectFromSelection(EMPTY_CUT_ROOM, [B, A], durationOf, ids());
    expect(sel.projects.map(p => [p.name, p.named])).toEqual([['Globalists poison the water', false]]);
    // Moving a to the front renames it.
    const p = openProject(sel)!;
    expect(names(replaceProject(sel, moveClip(p, p.clips[1].id, 0)))).toEqual(['Text a']);
  });

  it('round-trips named through the stored form', () => {
    const s = renameProject(projectsFromEach(EMPTY_CUT_ROOM, [A, B], durationOf, ids()), 'p2', 'Mine');
    const stored = JSON.parse(JSON.stringify(toStored(s)));
    expect(stored.projects.map((p: { named: boolean }) => p.named)).toEqual([false, true]);
    expect(parseCutRoomState(stored)).toEqual(s);
  });

  describe('a project stored before names were kept (no named)', () => {
    const clip = (text: string) => ({ text });
    it('is automatic when called Untitled Project or its first clip\'s name, with or without a number', () => {
      expect(legacyNamed('Untitled Project', [])).toBeFalse();
      expect(legacyNamed('Untitled Project 3', [clip('Text a')])).toBeFalse();
      expect(legacyNamed('untitled project 12', [])).toBeFalse();
      expect(legacyNamed('Text a', [clip('Text a')])).toBeFalse();
      expect(legacyNamed('Text a 2', [clip('  Text   a ')])).toBeFalse();
      expect(legacyNamed('', [clip('Text a')])).toBeFalse();
      const long = 'word '.repeat(30);
      expect(legacyNamed(nameFromText(long), [clip(long)])).toBeFalse();
    });

    it('is named when the name is anything else', () => {
      expect(legacyNamed('Cold open', [clip('Text a')])).toBeTrue();
      expect(legacyNamed('Cold open', [])).toBeTrue();
      expect(legacyNamed('Text a copy', [clip('Text a')])).toBeTrue();
      expect(legacyNamed('Text a 1', [clip('Text a')])).toBeTrue();
      expect(legacyNamed('Text a 02', [clip('Text a')])).toBeTrue();
      expect(legacyNamed('Text b', [clip('Text a')])).toBeTrue();
      expect(legacyNamed('Untitled Project copy', [])).toBeTrue();
    });

    it('reads that way at load, and an automatic one is renamed after its first clip there', () => {
      const raw = JSON.parse(JSON.stringify(toStored(projectsFromEach(EMPTY_CUT_ROOM, [A, B], durationOf, ids()))));
      raw.projects.push({ ...raw.projects[0], id: 'p3', name: 'Untitled Project 2', clips: raw.projects[0].clips.map((c: object) => ({ ...c, id: 'k' })) });
      raw.projects.push({ ...raw.projects[1], id: 'p4', name: 'Hand typed', clips: [] });
      for (const p of raw.projects) delete p.named;
      const s = parseCutRoomState(raw);
      expect(s.projects.map(p => [p.name, p.named])).toEqual([
        ['Text a', false], ['Globalists poison the water', false], ['Text a 2', false], ['Hand typed', true],
      ]);
    });
  });

  it('export: an automatic name that changes is a change; one that does not is not', () => {
    const s = auto();
    const done = markExported(s, [open(s)]);
    expect(projectExportState(done, open(done))).toBe('exported');
    // A trim of the first clip keeps its name.
    const p = open(done);
    const trimmed = replaceProject(done, trimClip(p, p.clips[0].id, 'in', 120, DUR));
    expect(open(trimmed).name).toBe('Text a');
    // Reparsing (a reload) does not touch the record.
    const reloaded = parseCutRoomState(JSON.parse(JSON.stringify(toStored(done))));
    expect(projectExportState(reloaded, open(reloaded))).toBe('exported');
    const moved = replaceProject(done, moveClip(p, p.clips[1].id, 0));
    expect(projectExportState(moved, open(moved))).toBe('changed');
  });
});

describe('the Full video project, framing and shape', () => {
  const open = (s: CutRoomState) => openProject(s)!;
  const full = () => withFullVideo(coldOpen(), 'v1', 3600, 'The stream');

  it('puts the whole video first as its own project, named after it, and keeps one already there', () => {
    const s = full();
    expect(s.projects.map(p => p.id)).toEqual([FULL_VIDEO_ID, 'p1']);
    const f = s.projects[0];
    expect(f).toEqual(jasmine.objectContaining({ name: 'The stream', named: true, full: true }));
    expect(f.clips.map(c => [c.videoId, c.in, c.out])).toEqual([['v1', 0, 3600]]);
    expect(withFullVideo(s, 'v1', 3600, 'The stream')).toBe(s);
    // Moved back to the top if it is not there, as it was (its trims kept).
    const trimmed = replaceProject(s, trimClip(f, f.clips[0].id, 'out', 1800, 3600));
    const reordered = { ...trimmed, projects: [...trimmed.projects].reverse() };
    expect(withFullVideo(reordered, 'v1', 3600, 'x').projects[0].clips[0].out).toBe(1800);
    // No length known yet: none made.
    expect(withFullVideo(coldOpen(), 'v1', 0, 'x').projects.length).toBe(1);
  });

  it('can not be deleted (the others go), and a duplicate of it is an ordinary project', () => {
    const s = full();
    expect(deleteProjects(s, [FULL_VIDEO_ID])).toBe(s);
    expect(deleteProjects(s, [FULL_VIDEO_ID, 'p1']).projects.map(p => p.id)).toEqual([FULL_VIDEO_ID]);
    const copy = duplicateProjects(s, [FULL_VIDEO_ID], ids('d')).projects[1];
    expect(copy.full).toBeUndefined();
    expect(copy.name).toBe('The stream copy');
  });

  it('is not a highlight kept: Scout outlines nothing for it', () => {
    expect(keptSpans(full(), 'v1').length).toBe(keptSpans(coldOpen(), 'v1').length);
    expect(keptSectionIds(full(), 'v1').has('')).toBe(false);
  });

  it('can replace the video only while it is the whole video in one clip', () => {
    const s = full();
    const f = s.projects[0];
    expect(canReplaceSource(f, 'v1', 3600)).toBe(true);
    expect(canReplaceSource(setShape(setFraming(f, [f.clips[0].id], { zoom: 2.4, x: 0, y: -0.2 }), '9:16'), 'v1', 3600)).toBe(true);
    expect(canReplaceSource(trimClip(f, f.clips[0].id, 'in', 10, 3600), 'v1', 3600)).toBe(false);
    expect(canReplaceSource(splitClip(f, f.clips[0].id, 100, 'x'), 'v1', 3600)).toBe(false);
    expect(canReplaceSource(s.projects[1], 'v1', 3600)).toBe(false);
  });

  it('sets a framing on clips (plain takes it off) and a shape, and both change what it exports as', () => {
    const p = open(coldOpen());
    const framed = setFraming(p, [p.clips[1].id], { zoom: 2, x: 0, y: -0.25 });
    expect(framed.clips.map(c => c.framing ?? null)).toEqual([null, { zoom: 2, x: 0, y: -0.25 }, null]);
    expect(setFraming(framed, [p.clips[1].id], { zoom: 1, x: 0, y: 0 }).clips[1].framing).toBeUndefined();
    expect(projectFingerprint(framed)).not.toBe(projectFingerprint(p));
    expect(projectFingerprint(setShape(p, '9:16'))).not.toBe(projectFingerprint(p));
    // Neither: the fingerprint it had before there were framings.
    expect(projectFingerprint(setShape(setFraming(framed, [p.clips[1].id], null), null))).toBe(projectFingerprint(p));
  });

  it('a split clip keeps its framing on both halves', () => {
    const p = setFraming(open(coldOpen()), ['c1'], { zoom: 1.5, x: 0.1, y: 0 });
    const split = splitClip(p, 'c1', 150, 'c9');
    expect(split.clips.slice(0, 2).map(c => c.framing?.zoom)).toEqual([1.5, 1.5]);
  });

  it('stores and reads back the Full video project, the shape and each framing', () => {
    const s0 = full();
    const f = setShape(setFraming(s0.projects[0], [s0.projects[0].clips[0].id], { zoom: 2.4, x: 0, y: -0.18 }), '9:16');
    const s = replaceProject(s0, f);
    const stored = toStored(s);
    expect(stored.projects[0]).toEqual(jasmine.objectContaining({ full: true, shape: 9 / 16 }));
    expect(parseCutRoomState(JSON.parse(JSON.stringify(stored)))).toEqual(s);
  });
});
