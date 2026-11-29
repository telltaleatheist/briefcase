import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TimelineTrackComponent } from './timeline-track.component';

/** The highlight on Scout's timeline stays on its stretch of video as the view scrolls. */
describe('TimelineTrackComponent: the highlight overlay', () => {
  let fixture: ComponentFixture<TimelineTrackComponent>;
  let track: TimelineTrackComponent;

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [TimelineTrackComponent] });
    fixture = TestBed.createComponent(TimelineTrackComponent);
    track = fixture.componentInstance;
    track.duration = 1000;
    track.selection = { startTime: 100, endTime: 300 };
  });

  const overlay = () => fixture.nativeElement.querySelector('.selection-overlay') as HTMLElement | null;
  const handles = () => Array.from(overlay()!.querySelectorAll('.selection-handle')).map((h) => (h as HTMLElement).className);

  it('in full view it sits at its time, with both handles', () => {
    track.zoomState = { level: 1, offset: 0 };
    fixture.detectChanges();
    expect(overlay()!.style.left).toBe('10%');
    expect(overlay()!.style.width).toBe('20%');
    expect(handles()).toEqual(['selection-handle left', 'selection-handle right']);
  });

  it('scrolled past its start, only the part still in view is drawn, and the cut edge has no handle', () => {
    // 4x zoom shows 250 s; scrolled to 200 s, 200-300 s of the highlight is in view.
    track.zoomState = { level: 4, offset: 200 };
    fixture.detectChanges();
    expect(overlay()!.style.left).toBe('0%');
    expect(parseFloat(overlay()!.style.width)).toBeCloseTo(40);
    expect(handles()).toEqual(['selection-handle right']);
  });

  it('scrolled past its end, it is gone rather than pinned to the edge', () => {
    track.zoomState = { level: 4, offset: 500 };
    fixture.detectChanges();
    expect(overlay()).toBeNull();
  });
});
