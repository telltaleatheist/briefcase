import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CutRoomExportDialog, CutRoomExportDialogComponent, ExportAnswer, ExportRow } from './cut-room-export-dialog.component';

const ROWS: ExportRow[] = [
  { id: 'p1', name: 'The news report', state: 'exported', length: 125 },
  { id: 'p2', name: 'Compares Trump', state: 'new', length: 122 },
];

describe('CutRoomExportDialogComponent', () => {
  let fixture: ComponentFixture<CutRoomExportDialogComponent>;
  let answers: Array<ExportAnswer | null>;
  const el = () => fixture.nativeElement as HTMLElement;
  const inputs = () => Array.from(el().querySelectorAll<HTMLInputElement>('input'));
  const exportButton = () => el().querySelector<HTMLButtonElement>('.confirm-submit-btn')!;
  const type = (i: number, text: string) => {
    inputs()[i].value = text;
    inputs()[i].dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(CutRoomExportDialogComponent);
    fixture.componentRef.setInput('rows', ROWS);
    answers = [];
    fixture.componentInstance.answered.subscribe(a => answers.push(a));
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  it('lists each project with its name, its .mp4 and its length, and a note only where exporting replaces a file', () => {
    expect(inputs().map(i => i.value)).toEqual(['The news report', 'Compares Trump']);
    const rows = el().querySelectorAll('.row');
    expect(rows[0].querySelector('.state')!.textContent).toContain('replaces that file');
    // A new one needs no note.
    expect(rows[1].querySelector('.state')).toBeNull();
    expect(rows[1].querySelector('.length')!.textContent!.trim()).toBe('00:02:02');
    expect(exportButton().textContent!.trim()).toBe('Export 2');
  });

  it('Export answers the names as typed (quotes and all: the backend makes the file name safe), spaces tidied', () => {
    type(0, '  The news:   "report"?  ');
    exportButton().click();
    expect(answers).toEqual([{ names: { p1: 'The news: "report"?', p2: 'Compares Trump' }, replace: true }]);
  });

  it('a name left alone comes back exactly as it was, so the project is not renamed', () => {
    fixture.componentRef.setInput('rows', [{ id: 'q', name: 'Israel is "God\'s prophetic calendar"', state: 'new', length: 76 }]);
    fixture.detectChanges();
    exportButton().click();
    expect(answers).toEqual([{ names: { q: 'Israel is "God\'s prophetic calendar"' }, replace: true }]);
  });

  it('with an earlier export, the replace card shows, on; off, the new file is a copy', () => {
    const card = el().querySelector<HTMLButtonElement>('.choice')!;
    expect(card.getAttribute('aria-checked')).toBe('true');
    card.click();
    fixture.detectChanges();
    expect(el().querySelector('.row .state')!.textContent).toContain('saves a new copy');
    exportButton().click();
    expect(answers[0]!.replace).toBe(false);
  });

  it('nothing exported before: no replace card', () => {
    fixture.componentRef.setInput('rows', [ROWS[1]]);
    fixture.detectChanges();
    expect(el().querySelector('.choice')).toBeNull();
  });

  it('will not export a blank name or two files with one name', () => {
    type(0, '   ');
    expect(exportButton().disabled).toBe(true);
    expect(el().querySelector('.problem')!.textContent).toContain('needs a name');
    type(0, 'compares trump');
    expect(exportButton().disabled).toBe(true);
    expect(el().querySelector('.problem')!.textContent).toContain('Two files');
    exportButton().click();
    expect(answers).toEqual([]);
  });

  it('the Full video row offers replacing the original, off until ticked, and answers it', () => {
    fixture.componentRef.setInput('rows', [{ id: 'full', name: 'The stream', state: 'new', length: 3600, canReplaceSource: true }]);
    fixture.detectChanges();
    const card = el().querySelector<HTMLButtonElement>('.choice.danger')!;
    expect(card.getAttribute('aria-checked')).toBe('false');
    card.click();
    fixture.detectChanges();
    expect(el().querySelector('.row .state')!.textContent).toContain('Replaces the original video file');
    exportButton().click();
    expect(answers).toEqual([{ names: { full: 'The stream' }, replace: true, replaceSource: true }]);
  });

  it('no Full video row: no replace-the-original card', () => {
    expect(el().querySelector('.choice.danger')).toBeNull();
  });

  it('Cancel answers null', () => {
    el().querySelector<HTMLButtonElement>('.confirm-cancel-btn')!.click();
    expect(answers).toEqual([null]);
  });
});

describe('CutRoomExportDialog', () => {
  it('opens over the app and resolves null on Escape, leaving nothing behind', async () => {
    const dialog = TestBed.inject(CutRoomExportDialog);
    const answer = dialog.open(ROWS);
    await Promise.resolve();
    const pane = document.querySelector('.cdk-overlay-pane app-cut-room-export-dialog');
    expect(pane).not.toBeNull();
    document.querySelector('.cdk-overlay-pane')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(await answer).toBeNull();
    expect(document.querySelector('app-cut-room-export-dialog')).toBeNull();
  });
});
