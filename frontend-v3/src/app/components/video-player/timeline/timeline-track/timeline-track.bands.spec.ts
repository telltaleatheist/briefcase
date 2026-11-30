import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SimpleChange } from '@angular/core';
import { TimelineSection } from '../../../../models/video-editor.model';
import { TimelineTrackComponent } from './timeline-track.component';

/** Scout's timeline: highlights and markers each in a band of their own over the waveform. */
describe('TimelineTrackComponent: the highlight and marker bands', () => {
  let fixture: ComponentFixture<TimelineTrackComponent>;
  let track: TimelineTrackComponent;

  const ai = (id: string, startTime: number, endTime: number, description = id): TimelineSection =>
    ({ id, startTime, endTime, category: 'hate', description, color: '#dc2626', source: 'ai' });
  const marker = (id: string, startTime: number, endTime: number, description = id): TimelineSection =>
    ({ id, startTime, endTime, category: 'custom', description, color: '#3b82f6', source: 'user' });

  const show = (sections: TimelineSection[]) => {
    track.sections = sections;
    track.ngOnChanges({ sections: new SimpleChange(undefined, sections, false) });
    fixture.detectChanges();
  };
  const band = (kind: string) => fixture.nativeElement.querySelector(`.track-band[data-band="${kind}"]`) as HTMLElement | null;
  const blocks = (kind: string) => Array.from(band(kind)?.querySelectorAll('.band-block') ?? []) as HTMLElement[];
  const labels = (kind: string) => blocks(kind).map(b => b.querySelector('.band-label')!.textContent!.trim());

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [TimelineTrackComponent] });
    fixture = TestBed.createComponent(TimelineTrackComponent);
    track = fixture.componentInstance;
    track.duration = 1000;
    track.zoomState = { level: 1, offset: 0 };
  });

  it("puts the analysis's sections in the highlights band and custom markers in the markers band", () => {
    show([ai('a1', 100, 200, 'Opening claim'), marker('m1', 150, 180, 'New marker'), marker('ask', 400, 450, 'From Ask')]);
    expect(labels('highlights')).toEqual(['Opening claim']);
    expect(labels('markers')).toEqual(['New marker', 'From Ask']);
    // Highlights above markers, both above the waveform.
    const rows = Array.from(fixture.nativeElement.querySelector('.timeline-track-container').children) as HTMLElement[];
    const order = rows.map(r => r.getAttribute('data-band') ?? r.className);
    expect(order).toEqual(['highlights', 'markers', 'track-waveform-container']);
  });

  it('no longer draws sections over the waveform', () => {
    show([ai('a1', 100, 200)]);
    expect(fixture.nativeElement.querySelector('.track-waveform-container .band-block')).toBeNull();
  });

  it('a band with nothing in it takes no room', () => {
    show([ai('a1', 100, 200)]);
    expect(band('highlights')).not.toBeNull();
    expect(band('markers')).toBeNull();
  });

  it('stacks overlapping blocks into sub-rows, and the band is as tall as its rows', () => {
    show([ai('a', 100, 220), ai('b', 150, 300), ai('c', 250, 400), ai('d', 500, 600)]);
    const top = (id: string) => blocks('highlights').find(b => b.querySelector('.band-label')!.textContent!.trim() === id)!.style.top;
    expect([top('a'), top('b'), top('c'), top('d')]).toEqual(['1px', '19px', '1px', '1px']);
    expect(band('highlights')!.querySelector('app-timeline-band')!.getBoundingClientRect().height).toBe(36);
  });

  it('places a block at its time, its text along it', () => {
    show([marker('m', 100, 300, 'Cold open for the show')]);
    const [block] = blocks('markers');
    expect(block.style.left).toBe('10%');
    expect(block.style.width).toBe('20%');
    expect(block.title).toBe('custom: Cold open for the show (00:01:40 - 00:05:00)');
    expect(block.querySelectorAll('.resize-handle').length).toBe(2);
  });

  it('scrolled past its start, only the part in view is drawn, with no handle on the cut edge', () => {
    show([ai('a', 100, 300)]);
    // 4x zoom shows 250 s; scrolled to 200 s, 200-300 s of the section is in view.
    track.zoomState = { level: 4, offset: 200 };
    fixture.detectChanges();
    const [block] = blocks('highlights');
    expect(block.style.left).toBe('0%');
    expect(parseFloat(block.style.width)).toBeCloseTo(40);
    expect(block.classList).toContain('clipped-left');
    expect(Array.from(block.querySelectorAll('.resize-handle')).map(h => h.className)).toEqual(['resize-handle right']);
  });

  it("clicking a block selects that section, and its stretch shows on the waveform", () => {
    const sections = [ai('a', 100, 300), marker('m', 400, 500)];
    show(sections);
    const clicked: TimelineSection[] = [];
    track.sectionClick.subscribe(s => clicked.push(s));
    blocks('markers')[0].click();
    expect(clicked.map(s => s.id)).toEqual(['m']);

    track.selectedSection = sections[1];
    fixture.detectChanges();
    expect(blocks('markers')[0].classList).toContain('selected');
    const range = fixture.nativeElement.querySelector('.track-waveform-container .selected-range') as HTMLElement;
    expect(range.style.left).toBe('40%');
    expect(range.style.width).toBe('10%');
  });

  it('a press on an edge starts a resize of that section', () => {
    show([ai('a', 100, 300)]);
    const starts: Array<{ id: string; handle: string }> = [];
    track.sectionResizeStart.subscribe(e => starts.push({ id: e.section.id, handle: e.handle }));
    const right = blocks('highlights')[0].querySelector('.resize-handle.right') as HTMLElement;
    right.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    expect(starts).toEqual([{ id: 'a', handle: 'right' }]);
  });
});
