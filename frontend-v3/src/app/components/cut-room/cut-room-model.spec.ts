import {
  CutProject, CutRoomState, EMPTY_CUT_ROOM, NewId, SourcedHighlight, UNTITLED,
  addHighlights, addSource, clipFromHighlight, commonJoin, createProject, deleteProjects, duplicateProjects, insertClips,
  joinTargets, keptSectionIds, keptSpans, layoutProject, markExported, moveClip, nameFromText, openProject, parseCutRoomState,
  projectById, projectExportState, projectFromSelection, projectLength, projectsFromEach, projectsUsing, removeClips,
  removeHighlightEverywhere, removeSource, renameProject, replaceProject, setJoins, setOpenProject, toStored, trimClip,
  usageLabel, videosUsed, withExportsOf,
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

    it('rename tidies the name, and an empty or unchanged one changes nothing', () => {
      const s = coldOpen();
      expect(projectById(renameProject(s, 'p1', '  The   opening '), 'p1')!.name).toBe('The opening');
      expect(renameProject(s, 'p1', '   ')).toBe(s);
      expect(renameProject(s, 'p1', 'Cold open')).toBe(s);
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
      expect(p.clips.slice(1).map(c => c.join)).toEqual(['fade', 'fade']);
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

    it('with no project open, a new Untitled Project is made for them', () => {
      const s = addHighlights(EMPTY_CUT_ROOM, [B], durationOf, null, ids());
      expect(s.projects.map(p => p.name)).toEqual([UNTITLED]);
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

    it('reorders: a clip moved first loses its join, one moved off the front gets the default', () => {
      const moved = moveClip(p(), 'c3', 0);
      expect(order(moved)).toEqual(['c', 'a', 'b']);
      expect(moved.clips.map(c => c.join)).toEqual([null, 'fade', 'fade']);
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
      expect(set.clips.map(c => c.join)).toEqual([null, 'crossfade', 'fade']);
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
      expect(layout.clips.map(c => [c.start, c.end, c.joinBefore])).toEqual([[0, 100, null], [100, 160, 'fade'], [160, 220, 'fade']]);
      expect(layout.duration).toBe(220);
      expect(layoutProject(null).clips).toEqual([]);
    });

    it('inserts at a gap', () => {
      const out = insertClips(p(), [clipFromHighlight(X, DUR, 'k')], 0);
      expect(order(out)).toEqual(['x', 'a', 'b', 'c']);
      expect(out.clips[1].join).toBe('fade');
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

    it('an older Cut Room, null or garbage reads as empty', () => {
      expect(parseCutRoomState({ version: 2, clips: {}, items: [], files: [] })).toBe(EMPTY_CUT_ROOM);
      expect(parseCutRoomState(null)).toBe(EMPTY_CUT_ROOM);
      expect(parseCutRoomState('x')).toBe(EMPTY_CUT_ROOM);
    });
  });
});
