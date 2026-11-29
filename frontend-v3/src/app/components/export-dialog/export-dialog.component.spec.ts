import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { NotificationService } from '../../services/notification.service';
import { TourService } from '../../services/tour.service';
import { ExportDialogComponent, ExportDialogData } from './export-dialog.component';

/** The export dialog's clip list: the side panel's order, one flat list, a search. */
const DATA: ExportDialogData = {
  videoId: 'v1',
  videoTitle: 'Stream',
  selectionStart: 176,
  selectionEnd: 299,
  sections: [
    { id: 'm1', category: 'marker', description: 'The good bit', startSeconds: 176, endSeconds: 299, color: '#3b82f6' },
    { id: 's1', category: 'hate', description: 'Says the protesters are demons', startSeconds: 400, endSeconds: 420, color: '#dc2626' },
    { id: 'm2', category: 'marker', description: 'Pastor says the flood is coming', startSeconds: 500, endSeconds: 530, color: '#3b82f6' },
  ],
};

describe('ExportDialogComponent: the clip list', () => {
  let fixture: ComponentFixture<ExportDialogComponent>;
  let dialog: ExportDialogComponent;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [ExportDialogComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: TourService, useValue: { tryAutoStartTour: () => undefined } },
        { provide: NotificationService, useValue: { success: () => undefined, error: () => undefined, info: () => undefined } },
      ],
    });
    fixture = TestBed.createComponent(ExportDialogComponent);
    dialog = fixture.componentInstance;
    dialog.data = DATA;
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  const cards = () => Array.from(fixture.nativeElement.querySelectorAll('.clip-card')) as HTMLElement[];
  const titles = () => cards().map((c) => c.querySelector('.clip-title')!.textContent!.trim());

  async function type(text: string) {
    const input = fixture.nativeElement.querySelector('.search-input') as HTMLInputElement;
    input.value = text;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('lists the whole video, the highlight, then the clips in the order given, with no category headers', () => {
    expect(titles()).toEqual([
      'Export with changes',
      'The good bit', // the highlight, named after the marker it covers
      'The good bit',
      'Says the protesters are demons',
      'Pastor says the flood is coming',
    ]);
    expect(fixture.nativeElement.querySelector('app-cascade')).toBeNull();
  });

  it('each row shows its own category, in its timeline color, and its HH:MM:SS range and length', () => {
    const hate = cards()[3];
    const chip = hate.querySelector('.clip-category') as HTMLElement;
    expect(chip.textContent!.trim()).toBe('hate');
    expect(chip.style.getPropertyValue('--chip-color')).toBe('#dc2626');
    expect(hate.querySelector('.clip-range')!.textContent!.trim()).toBe('00:06:40 - 00:07:00');
    expect(hate.querySelector('.clip-length')!.textContent!.trim()).toBe('00:00:20');
  });

  it('the search keeps the rows whose text has every word typed, in the same order', async () => {
    await type('says');
    expect(titles()).toEqual(['Says the protesters are demons', 'Pastor says the flood is coming']);
    await type('zzz');
    expect(cards().length).toBe(0);
    expect(fixture.nativeElement.querySelector('.no-matches').textContent).toContain('No clips match "zzz"');
  });

  it('clicking anywhere on a row toggles it, with the orange border when on', () => {
    cards()[3].querySelector('.clip-title')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    fixture.detectChanges();
    expect(dialog.getSelectedSections().map((s) => s.id)).toEqual(['s1']);
    expect(cards()[3].classList.contains('on')).toBeTrue();
  });

  it('with a search on, select all selects only the rows shown, says so, and the hidden ones stay as they were', async () => {
    dialog.toggleSection(DATA.sections[0]); // m1, hidden by the search below
    await type('says');
    const toggle = fixture.nativeElement.querySelector('.select-toggle') as HTMLButtonElement;
    expect(toggle.textContent!.trim()).toBe('Select all shown (2)');
    toggle.click();
    fixture.detectChanges();
    expect(dialog.getSelectedSections().map((s) => s.id).sort()).toEqual(['m1', 'm2', 's1']);
    expect(fixture.nativeElement.querySelector('.hidden-selected-note').textContent).toContain('1 selected clip is hidden');

    expect(toggle.textContent!.trim()).toBe('Deselect all shown (2)');
    toggle.click();
    fixture.detectChanges();
    expect(dialog.getSelectedSections().map((s) => s.id)).toEqual(['m1']);
  });

  it('with no filter, select all selects every row', fakeAsync(() => {
    const toggle = fixture.nativeElement.querySelector('.select-toggle') as HTMLButtonElement;
    expect(toggle.textContent!.trim()).toBe('Select all');
    toggle.click();
    fixture.detectChanges();
    tick();
    expect(dialog.getSelectedCount()).toBe(5);
  }));

  describe('Escape', () => {
    let closed: Array<{ exported: boolean }>;
    beforeEach(() => {
      closed = [];
      dialog.close.subscribe((e) => closed.push(e));
    });
    const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    it('closes the dialog, as its close button does', () => {
      escape();
      expect(closed).toEqual([{ exported: false }]);
    });

    it('closes it from the search box too', () => {
      (fixture.nativeElement.querySelector('.search-input') as HTMLInputElement)
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(closed).toEqual([{ exported: false }]);
    });

    it('on the "Ready to Export" screen it cancels, like its Cancel button (nothing was submitted)', () => {
      dialog.exportQueued = true;
      escape();
      expect(closed).toEqual([{ exported: false }]);
    });

    it('does nothing while the jobs are being submitted, when the close controls are disabled too', () => {
      dialog.isExporting = true;
      escape();
      dialog.exportQueued = true;
      escape();
      expect(closed).toEqual([]);
    });
  });
});
