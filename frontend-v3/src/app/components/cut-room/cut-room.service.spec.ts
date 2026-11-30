import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ErrorSurface } from '../../core/error-surface.service';
import { CutRoomService } from './cut-room.service';
import { EMPTY_CUT_ROOM, createProject } from './cut-room-model';

/** Saving as you go: a debounced write to the library the Cut Room was read from, and an honest status. */
describe('CutRoomService', () => {
  let service: CutRoomService;
  let http: HttpTestingController;
  let surfaced: string[];

  beforeEach(() => {
    surfaced = [];
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ErrorSurface, useValue: { surfaceError: (context: string) => surfaced.push(context) } },
      ],
    });
    service = TestBed.inject(CutRoomService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  function load(): void {
    void service.load('v1');
    http.expectOne(r => r.url.endsWith('/videos/v1/cut-room')).flush({ success: true, libraryId: 'lib1', state: null });
  }

  it('saves a moment after the last change, whole, to the library it was read from', fakeAsync(() => {
    load();
    tick();
    expect(service.statusOf('v1')).toBe('saved');
    service.set('v1', createProject(EMPTY_CUT_ROOM, 'p1', 'One'));
    service.set('v1', createProject(service.stateOf('v1'), 'p2', 'Two'));
    expect(service.statusOf('v1')).toBe('unsaved');
    tick(400);
    const put = http.expectOne(r => r.method === 'PUT');
    expect(put.request.body.libraryId).toBe('lib1');
    expect(put.request.body.state.projects.map((p: { name: string }) => p.name)).toEqual(['One', 'Two']);
    expect(service.statusOf('v1')).toBe('saving');
    put.flush({ success: true });
    tick();
    expect(service.statusOf('v1')).toBe('saved');
  }));

  it('a failed save says so, and never claims "saved" until one lands', fakeAsync(() => {
    load();
    tick();
    service.set('v1', createProject(EMPTY_CUT_ROOM, 'p1'));
    tick(400);
    http.expectOne(r => r.method === 'PUT').flush({ success: false, error: 'disk full' });
    tick();
    expect(service.statusOf('v1')).toBe('failed');
    expect(surfaced).toEqual(["Couldn't save the Cut Room"]);
    void service.flush('v1');
    http.expectOne(r => r.method === 'PUT').flush({ success: true });
    tick();
    expect(service.statusOf('v1')).toBe('saved');
  }));

  it('a Cut Room that could not be read stays locked, and says so', fakeAsync(() => {
    void service.load('v1');
    http.expectOne(r => r.url.endsWith('/videos/v1/cut-room')).flush({ success: false, error: 'no such video' });
    tick();
    expect(service.isLoaded('v1')).toBeFalse();
    service.set('v1', createProject(EMPTY_CUT_ROOM, 'p1'));
    expect(service.stateOf('v1')).toBe(EMPTY_CUT_ROOM);
    expect(surfaced).toEqual(["Couldn't read this video's Cut Room"]);
  }));
});
