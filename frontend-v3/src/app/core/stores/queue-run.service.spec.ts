import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { of } from 'rxjs';
import { QueueService } from '../../services/queue.service';
import { NotificationService } from '../../services/notification.service';
import { ErrorSurface } from '../error-surface.service';
import { QueueJob, createQueueJob } from '../../models/queue-job.model';
import { QueueRunService } from './queue-run.service';

describe('QueueRunService', () => {
  const pendingJobs = signal<QueueJob[]>([]);
  let submitJobs: jasmine.Spy;
  let run: QueueRunService;

  beforeEach(() => {
    pendingJobs.set([]);
    submitJobs = jasmine.createSpy('submitJobs').and.returnValue(of({ jobIdMap: new Map(), warnings: [] }));
    TestBed.configureTestingModule({
      providers: [
        { provide: QueueService, useValue: { pendingJobs, submitJobs } },
        { provide: NotificationService, useValue: jasmine.createSpyObj('NotificationService', ['info', 'success', 'warning', 'error']) },
        { provide: ErrorSurface, useValue: jasmine.createSpyObj('ErrorSurface', ['surfaceError']) },
      ],
    });
    run = TestBed.inject(QueueRunService);
    // Let the queue's observable emit the empty queue, as it has before any link is added.
    TestBed.flushEffects();
  });

  it('waits for the title of a link staged and started in one go, never starting it as "Building title..."', async () => {
    const job = createQueueJob({ title: 'Building title...', url: 'https://example.com/v', titleResolved: false });
    pendingJobs.set([job]);

    const started = run.start([job.id]);
    await Promise.resolve();
    TestBed.flushEffects();
    await Promise.resolve();
    expect(submitJobs).not.toHaveBeenCalled();

    pendingJobs.set([{ ...job, title: 'The real title', titleResolved: true }]);
    TestBed.flushEffects();
    await started;
    expect(submitJobs).toHaveBeenCalledOnceWith([job.id]);
  });
});
