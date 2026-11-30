import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import type { TimelineSection } from '../../../models/video-editor.model';
import { LibraryService } from '../../../services/library.service';
import { AnalysisPanelComponent } from './analysis-panel.component';

/** Scout's side panel: double-click a marker's text to rename it in place. */
const SECTIONS: TimelineSection[] = [
  { id: 'm1', startTime: 176, endTime: 299, category: 'marker', description: 'New marker', color: '#3b82f6', source: 'user' },
  { id: 's1', startTime: 400, endTime: 420, category: 'hate', description: 'a passage', color: '#dc2626', source: 'ai' },
];

describe('AnalysisPanelComponent: renaming a marker in place', () => {
  let fixture: ComponentFixture<AnalysisPanelComponent>;
  let panel: AnalysisPanelComponent;
  let renamed: Array<{ id: string; text: string }>;
  let clicked: string[];

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [AnalysisPanelComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), { provide: LibraryService, useValue: {} }],
    });
    fixture = TestBed.createComponent(AnalysisPanelComponent);
    panel = fixture.componentInstance;
    panel.sections = SECTIONS;
    panel.hasAnalysis = true;
    renamed = [];
    clicked = [];
    panel.sectionTextChange.subscribe((e) => renamed.push(e));
    panel.sectionClick.subscribe((s) => clicked.push(s.id));
    fixture.detectChanges();
  });

  const rows = () => Array.from(fixture.nativeElement.querySelectorAll('.section-item')) as HTMLElement[];
  const input = () => fixture.nativeElement.querySelector('.section-text-input') as HTMLTextAreaElement | null;

  function startEditing(row: number): HTMLTextAreaElement {
    rows()[row].querySelector('.section-description')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    fixture.detectChanges();
    tick();
    return input()!;
  }

  function key(el: HTMLElement, k: string, init: KeyboardEventInit = {}) {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));
    fixture.detectChanges();
  }

  it('double-clicking the text turns it into a focused input holding the text', fakeAsync(() => {
    const field = startEditing(0);
    expect(field).not.toBeNull();
    expect(field.value).toBe('New marker');
    expect(document.activeElement).toBe(field);
    // Only that row is editing; the other still reads as text.
    expect(rows()[1].querySelector('.section-text-input')).toBeNull();
  }));

  it('Enter saves the new text once, even though leaving the input follows', fakeAsync(() => {
    const field = startEditing(0);
    field.value = '  The good bit  ';
    key(field, 'Enter');
    field.dispatchEvent(new Event('blur'));
    expect(renamed).toEqual([{ id: 'm1', text: 'The good bit' }]);
    expect(input()).toBeNull();
  }));

  it('Shift+Enter is a new line, not a save', fakeAsync(() => {
    const field = startEditing(0);
    key(field, 'Enter', { shiftKey: true });
    expect(renamed).toEqual([]);
    expect(input()).not.toBeNull();
  }));

  it('Escape puts the old text back and saves nothing', fakeAsync(() => {
    const field = startEditing(0);
    field.value = 'something else';
    key(field, 'Escape');
    field.dispatchEvent(new Event('blur'));
    expect(renamed).toEqual([]);
    expect(input()).toBeNull();
    expect(rows()[0].querySelector('.section-description')!.textContent!.trim()).toBe('New marker');
  }));

  it('leaving the input saves; unchanged or empty text saves nothing', fakeAsync(() => {
    let field = startEditing(1);
    field.value = 'what was said';
    field.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(renamed).toEqual([{ id: 's1', text: 'what was said' }]);

    field = startEditing(0);
    field.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    field = startEditing(0);
    field.value = '   ';
    field.dispatchEvent(new Event('blur'));
    expect(renamed.length).toBe(1);
  }));

  it('a single click still selects the row (and seeks), it does not edit', fakeAsync(() => {
    (rows()[0].querySelector('.section-content') as HTMLElement).click();
    fixture.detectChanges();
    expect(clicked).toEqual(['m1']);
    expect(input()).toBeNull();
  }));
});
