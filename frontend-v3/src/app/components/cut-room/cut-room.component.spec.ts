import { NO_ERRORS_SCHEMA } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TimelineSection } from '../../models/video-editor.model';
import { NotificationService } from '../../services/notification.service';
import { CutRoomComponent } from './cut-room.component';
import { EMPTY_CUT_ROOM, appendClip, clipFromSection, clipOrder } from './cut-room-model';
import { CutRoomEdit } from './timeline/cut-timeline.component';

const row = (id: string, start: number, end: number, description: string): TimelineSection =>
  ({ id, startTime: start, endTime: end, description, category: 'marker', color: '#3b82f6', source: 'user' });

const ROWS = [
  row('a', 10, 20, 'The flood is coming'),
  row('b', 30, 40, 'Says the protesters are demons'),
  row('c', 50, 60, 'The flood prophecy again'),
  row('d', 70, 80, 'Christmas prophecy'),
];

/** The Cut Room's bin: Add all puts what it lists on the end of the timeline, as one edit. */
describe('CutRoomComponent: Add all', () => {
  let fixture: ComponentFixture<CutRoomComponent>;
  let room: CutRoomComponent;
  let edits: CutRoomEdit[];

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [CutRoomComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: NotificationService, useValue: { success: () => undefined, error: () => undefined, info: () => undefined } },
      ],
    });
    // The bin is under test, not the timeline (it measures its host, which a test page doesn't size).
    TestBed.overrideComponent(CutRoomComponent, { set: { imports: [CommonModule], schemas: [NO_ERRORS_SCHEMA] } });
    fixture = TestBed.createComponent(CutRoomComponent);
    room = fixture.componentInstance;
    room.highlights = ROWS;
    room.duration = 600;
    room.ready = true;
    room.state = appendClip(EMPTY_CUT_ROOM, clipFromSection(ROWS[1], 600));
    edits = [];
    room.edit.subscribe(e => edits.push(e));
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  const button = () => fixture.nativeElement.querySelector('.add-all-btn') as HTMLButtonElement;

  it('adds every highlight in the bin to the end, in bin order, as one undo step', () => {
    expect(button().textContent!.trim()).toBe('Add all');
    button().click();
    expect(edits.length).toBe(1);
    expect(clipOrder(edits[0].next)).toEqual(['b', 'a', 'c', 'd']);
    expect(edits[0].label).toBe('Add 3 highlights to the timeline');
  });

  it('adds only what a search shows, and says so', () => {
    room.search = 'flood';
    fixture.detectChanges();
    expect(button().textContent!.trim()).toBe('Add all 2 shown');
    button().click();
    expect(edits.length).toBe(1);
    expect(clipOrder(edits[0].next)).toEqual(['b', 'a', 'c']);
  });

  it('is disabled when the bin is empty', () => {
    room.search = 'nothing matches this';
    fixture.detectChanges();
    expect(button().disabled).toBeTrue();
    room.search = '';
    room.highlights = [];
    fixture.detectChanges();
    expect(button().disabled).toBeTrue();
    room.addAll();
    expect(edits.length).toBe(0);
  });
});
