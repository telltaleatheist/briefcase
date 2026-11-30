import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import type { TimelineChapter, TimelineSection } from '../../../models/video-editor.model';
import { LibraryService } from '../../../services/library.service';
import { AnalysisPanelComponent } from './analysis-panel.component';

/** Scout's side panel: every row says how long it is, beside its range. */
const SECTIONS: TimelineSection[] = [
  { id: 'm1', startTime: 176, endTime: 299, category: 'marker', description: 'mine', color: '#3b82f6', source: 'user' },
  { id: 's1', startTime: 3600.4, endTime: 3725.9, category: 'hate', description: 'from the analysis', color: '#dc2626', source: 'ai' },
  { id: 'p1', startTime: 60, endTime: 60, category: 'marker', description: 'a point', color: '#3b82f6', source: 'user' },
];
const CHAPTERS: TimelineChapter[] = [
  { id: 'c1', videoId: 'v', sequence: 1, startTime: 0, endTime: 185, title: 'Opening', source: 'ai' },
];

describe('AnalysisPanelComponent: lengths beside the ranges', () => {
  let fixture: ComponentFixture<AnalysisPanelComponent>;
  let panel: AnalysisPanelComponent;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [AnalysisPanelComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), { provide: LibraryService, useValue: {} }],
    });
    fixture = TestBed.createComponent(AnalysisPanelComponent);
    panel = fixture.componentInstance;
    panel.sections = SECTIONS;
    panel.chapters = CHAPTERS;
    panel.hasAnalysis = true;
    panel.ngOnChanges({ chapters: { currentValue: CHAPTERS, previousValue: [], firstChange: true, isFirstChange: () => true } });
    fixture.detectChanges();
  });

  const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim();

  it('markers and analysis sections show HH:MM:SS start – end, the length, then the category; a point marker has no length', () => {
    const ranges = (Array.from(fixture.nativeElement.querySelectorAll('.section-time')) as Element[])
      .map(line => (Array.from(line.children) as Element[]).map(text).join(' '));
    expect(ranges).toEqual([
      '00:01:00 – 00:01:00 marker',
      '00:02:56 – 00:04:59 00:02:03 marker',
      '01:00:00 – 01:02:05 00:02:05 hate',
    ]);
  });

  it('a chapter shows its range and length the same way', () => {
    panel.setActiveTab('chapters');
    fixture.detectChanges();
    const meta = text(fixture.nativeElement.querySelector('.chapter-meta'));
    expect(meta).toBe('00:00:00 – 00:03:05 · 00:03:05');
  });
});
