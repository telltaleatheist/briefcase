import { EMPTY_CUT_ROOM, addHighlights, createProject } from '../cut-room-model';
import { matchVideos } from '../import-picker/import-picker.component';
import { HighlightGroup, categoryChips, pickKeys, rowsOf, shownGroups, shownRows } from './highlight-list';

const h = (id: string, category: string, description: string) => ({ id, startTime: 10, endTime: 20, category, description });

describe('Cut Room highlight list', () => {
  const state = addHighlights(createProject(EMPTY_CUT_ROOM, 'p1', 'Cold open'), [{ ...h('a', 'hate', 'x'), videoId: 'v1' }], () => 100);
  const own = rowsOf(state, 'v1', [h('a', 'hate', 'The flood is coming'), h('b', 'conspiracy', 'Globalists and the flood')], () => '#f00');
  const other = rowsOf(state, 'v2', [h('a', 'hate', 'Another video')], () => '#0f0');
  const groups: HighlightGroup[] = [
    { videoId: 'v1', title: 'One', own: true, status: 'ready', rows: own },
    { videoId: 'v2', title: 'Two', own: false, status: 'ready', rows: other },
  ];

  it('keys rows by video and highlight, and says where each is used', () => {
    expect(own.map(r => r.key)).toEqual(['v1:a', 'v1:b']);
    expect(own.map(r => r.usage)).toEqual(['in Cold open', null]);
    expect(other[0].usage).toBeNull();
    expect(other[0].highlight.videoId).toBe('v2');
  });

  it('counts the categories across every video', () => {
    expect(categoryChips(groups).map(c => [c.category, c.count])).toEqual([['conspiracy', 1], ['hate', 2]]);
  });

  it('searches every word in any order, and hides what a chip hides', () => {
    expect(shownRows(own, 'FLOOD globalists', new Set()).map(r => r.key)).toEqual(['v1:b']);
    expect(shownRows(own, '', new Set(['hate'])).map(r => r.key)).toEqual(['v1:b']);
    expect(shownGroups(groups, 'flood', new Set()).map(g => g.rows.length)).toEqual([2, 0]);
  });

  it('click picks one, ⌘ adds or takes away, Shift ranges from the anchor', () => {
    const order = ['a', 'b', 'c', 'd'];
    let s = pickKeys(order, new Set(), null, 'b', { additive: false, range: false });
    expect([...s.selected]).toEqual(['b']);
    s = pickKeys(order, s.selected, s.anchor, 'd', { additive: false, range: true });
    expect([...s.selected]).toEqual(['b', 'c', 'd']);
    s = pickKeys(order, s.selected, s.anchor, 'c', { additive: true, range: false });
    expect([...s.selected].sort()).toEqual(['b', 'd']);
    expect(s.anchor).toBe('c');
  });

  it('the import picker finds videos by every word of the title, leaving out those already here', () => {
    const videos = [
      { id: 'v1', title: 'Alex Jones at NCR', duration: 100, highlights: 4 },
      { id: 'v2', title: 'Jones live stream', duration: 50, highlights: 2 },
      { id: 'v3', title: 'Something else', duration: 10, highlights: 1 },
    ];
    expect(matchVideos(videos, 'jones', new Set()).map(v => v.id)).toEqual(['v1', 'v2']);
    expect(matchVideos(videos, 'ncr ALEX', new Set()).map(v => v.id)).toEqual(['v1']);
    expect(matchVideos(videos, '', new Set(['v1', 'v3'])).map(v => v.id)).toEqual(['v2']);
  });
});
