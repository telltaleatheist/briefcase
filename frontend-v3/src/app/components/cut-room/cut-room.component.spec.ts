import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TimelineSection } from '../../models/video-editor.model';
import { NotificationService } from '../../services/notification.service';
import { CutRoomComponent, CutRoomEdit } from './cut-room.component';
import { EMPTY_CUT_ROOM, NewId, addHighlights, createProject, openProject, projectById, projectExportState, projectsUsing } from './cut-room-model';
import { CutRoomService } from './cut-room.service';
import { CutRoomExportDialog } from './export-dialog/cut-room-export-dialog.component';
import { HighlightsPanelComponent } from './highlights-panel/highlights-panel.component';
import { UiIconComponent } from '../../ui/icon/ui-icon.component';

const row = (id: string, start: number, end: number, description: string): TimelineSection =>
  ({ id, startTime: start, endTime: end, description, category: 'marker', color: '#3b82f6', source: 'user' });

const ROWS = [
  row('a', 10, 20, 'The flood is coming'),
  row('b', 30, 40, 'Says the protesters are demons'),
  row('c', 50, 60, 'The flood prophecy again'),
  row('d', 70, 80, 'Christmas prophecy'),
];

function ids(): NewId {
  let n = 0;
  return kind => `${kind}${++n}`;
}

/** The Cut Room with its Highlights: + and Add all put highlights on the open project, never using them up. */
describe('CutRoomComponent: adding highlights', () => {
  let fixture: ComponentFixture<CutRoomComponent>;
  let room: CutRoomComponent;
  let edits: CutRoomEdit[];
  let fullAdded: CutRoomEdit[];

  const start = createProject(EMPTY_CUT_ROOM, 'p1', 'Cold open');
  const withB = addHighlights(start, [{ ...ROWS[1], videoId: 'v1' }], () => 600, null, ids());

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [CutRoomComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: NotificationService, useValue: { success: () => undefined, error: () => undefined, info: () => undefined } },
      ],
    });
    // The highlights are under test, not the timeline (it measures its host, which a test page doesn't size).
    TestBed.overrideComponent(CutRoomComponent, { set: { imports: [HighlightsPanelComponent, UiIconComponent], schemas: [NO_ERRORS_SCHEMA] } });
    fixture = TestBed.createComponent(CutRoomComponent);
    room = fixture.componentInstance;
    fixture.componentRef.setInput('videoId', 'v1');
    fixture.componentRef.setInput('highlights', ROWS);
    fixture.componentRef.setInput('duration', 600);
    fixture.componentRef.setInput('ready', true);
    fixture.componentRef.setInput('state', withB);
    edits = [];
    room.edit.subscribe(e => edits.push(e));
    fixture.detectChanges();
    // The first look adds the Full video project (tested below); the tests after it start from here.
    fullAdded = edits.splice(0);
  });

  it('adds the Full video project once the video\'s length is known: first, the whole video, not an undo step', () => {
    expect(fullAdded.length).toBe(1);
    expect(fullAdded[0].label).toBeNull();
    const full = fullAdded[0].next.projects[0];
    expect(full).toEqual(jasmine.objectContaining({ full: true }));
    expect(full.clips.map(c => [c.in, c.out])).toEqual([[0, 600]]);
    // The project that was open stays open.
    expect(fullAdded[0].next.openProjectId).toBe('p1');
  });

  afterEach(() => fixture.destroy());

  const el = () => fixture.nativeElement as HTMLElement;
  const addAll = () => Array.from(el().querySelectorAll<HTMLButtonElement>('app-highlights-panel .head-btn')).find(b => b.textContent!.includes('Add'))!;
  const order = (e: CutRoomEdit) => openProject(e.next)!.clips.map(c => c.sectionId);

  it('every highlight stays listed, and a used one says where', () => {
    const rows = el().querySelectorAll('app-highlights-panel .row');
    expect(rows.length).toBe(4);
    expect(rows[1].querySelector('.used')!.textContent!.trim()).toBe('in Cold open');
    expect(rows[0].querySelector('.used')).toBeNull();
  });

  const rowButtons = (i: number) => el().querySelectorAll('app-highlights-panel .row')[i].querySelectorAll<HTMLButtonElement>('.plus');
  const headButton = (text: string) => Array.from(el().querySelectorAll<HTMLButtonElement>('app-highlights-panel .head-btn')).find(b => b.textContent!.includes(text))!;

  it('the button beside + adds a highlight to the end of the open project, and its tooltip names it', () => {
    const add = rowButtons(1)[0];
    expect(add.title).toBe('Add to the end of Cold open (E, or drag it onto the timeline)');
    add.click();
    expect(edits.length).toBe(1);
    expect(order(edits[0])).toEqual(['b', 'b']);
    expect(edits[0].label).toBe('Add highlight to Cold open');
  });

  it('Project from each makes one project per highlight listed, as one undo step', () => {
    const before = room.state().projects.length;
    headButton('Project from each').click();
    expect(edits.length).toBe(1);
    expect(edits[0].next.projects.length).toBe(before + 4);
    expect(edits[0].label).toBe('New Project from each (4)');
  });

  it('+ makes a new project of that highlight alone, leaving the open one as it was', () => {
    const plus = rowButtons(1)[1];
    expect(plus.title).toBe('New project from this highlight');
    const before = room.state().projects.length;
    plus.click();
    expect(edits.length).toBe(1);
    expect(edits[0].next.projects.length).toBe(before + 1);
    expect(order(edits[0])).toEqual(['b']);
    expect(edits[0].next.projects.find(p => p.name === 'Cold open')!.clips.map(c => c.sectionId)).toEqual(['b']);
    expect(edits[0].label).toBe('New Project from highlight');
  });

  it('Export sends and records the names from the window, and the keep-a-copy choice', async () => {
    const id = openProject(withB)!.id;
    spyOn(TestBed.inject(CutRoomService), 'libraryOf').and.returnValue('lib1');
    spyOn(TestBed.inject(CutRoomExportDialog), 'open').and.resolveTo({ names: { [id]: 'Says "they are demons"' }, replace: false });
    const http = TestBed.inject(HttpTestingController);
    const done = room.export();
    await new Promise(resolve => setTimeout(resolve));
    const req = http.expectOne(r => r.url.endsWith('/queue/jobs/bulk'));
    const job = req.request.body.jobs[0];
    expect(job.tasks[0].options.name).toBe('Says "they are demons"');
    expect(job.tasks[0].options.keepPrevious).toBe(true);
    req.flush({});
    await done;
    expect(edits[0].label).toBe('Rename project');
    const renamed = projectById(edits[0].next, id)!;
    // Recorded as exported as renamed: the badge says Exported, not Changed.
    expect(projectExportState(edits[edits.length - 1].next, renamed)).toBe('exported');
  });

  it('Add all adds everything listed, in order, as one undo step', () => {
    expect(addAll().textContent!.trim()).toBe('Add all to project');
    addAll().click();
    expect(edits.length).toBe(1);
    expect(order(edits[0])).toEqual(['b', 'a', 'b', 'c', 'd']);
    expect(edits[0].label).toBe('Add 4 highlights to Cold open');
  });

  it('adds only what a search shows, and says so', () => {
    const search = el().querySelector<HTMLInputElement>('app-highlights-panel input[type=search]')!;
    search.value = 'flood';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(addAll().textContent!.trim()).toBe('Add 2 shown to project');
    addAll().click();
    expect(order(edits[0])).toEqual(['b', 'a', 'c']);
  });

  it('E adds the selected highlights; New Project from each makes one project per highlight', () => {
    room.onHighlightPick({ key: 'v1:a', additive: false, range: false, order: ['v1:a', 'v1:b', 'v1:c', 'v1:d'] });
    room.onHighlightPick({ key: 'v1:c', additive: true, range: false, order: ['v1:a', 'v1:b', 'v1:c', 'v1:d'] });
    room.onKeydown(new KeyboardEvent('keydown', { key: 'e' }));
    expect(order(edits[0])).toEqual(['b', 'a', 'c']);

    const rows = room.highlightGroups()[0].rows.filter(r => r.highlight.id === 'a' || r.highlight.id === 'c');
    room.newProjectsFromEach(rows);
    const made = edits[1].next;
    expect(made.projects.map(p => p.name)).toEqual(['Cold open', 'The flood is coming', 'The flood prophecy again']);
    expect(projectsUsing(made, 'v1', 'a').length).toBe(1);
    expect(edits[1].label).toBe('New Project from each (2)');
  });

  it('nothing is edited before the Cut Room has loaded', () => {
    fixture.componentRef.setInput('ready', false);
    fixture.detectChanges();
    expect(addAll().disabled).toBeTrue();
    room.addRows(room.highlightGroups()[0].rows);
    room.newProject();
    expect(edits.length).toBe(0);
  });
});
