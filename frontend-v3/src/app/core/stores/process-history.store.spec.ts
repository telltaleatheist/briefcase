import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { VideoItem } from '../../models/video.model';
import { ProcessHistory } from '../process-history';
import { InspectorStore } from './inspector.store';
import { ProcessHistoryStore } from './process-history.store';

const HISTORY: ProcessHistory = {
  source: { kind: 'downloaded', at: '2026-11-29T10:00:00Z', url: 'https://example.com/v' },
  transcribed: { at: '2026-11-29T11:00:00Z', model: 'qwen3-asr', language: 'en' },
  words: null,
  analyzed: null,
  audioNormalized: false,
  aspectRatioFixed: false,
};

describe('ProcessHistoryStore', () => {
  const item = signal<VideoItem | null>(null);
  let http: HttpTestingController;
  let store: ProcessHistoryStore;

  beforeEach(() => {
    item.set(null);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: InspectorStore, useValue: { singleItem: item } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    store = TestBed.inject(ProcessHistoryStore);
  });

  afterEach(() => http.verify());

  it('reads the history once per video, and not again because its own answer arrived', async () => {
    item.set({ id: 'v1', name: 'A video', hasTranscript: true } as VideoItem);
    TestBed.flushEffects();
    expect(store.view()).toEqual({ state: 'loading' });
    http.expectOne(r => r.url.endsWith('/database/videos/v1/process-history')).flush({ success: true, history: HISTORY });
    await Promise.resolve();
    await Promise.resolve();
    TestBed.flushEffects();
    expect(store.view()?.state).toBe('ready');
    // Writing the answer must not start another read.
    http.expectNone(r => r.url.includes('/process-history'));
  });

  it('reads again when a step lands on the selected video', async () => {
    item.set({ id: 'v1', name: 'A video', hasTranscript: false } as VideoItem);
    TestBed.flushEffects();
    http.expectOne(r => r.url.includes('/v1/')).flush({ success: true, history: { ...HISTORY, transcribed: null } });
    await Promise.resolve();
    item.set({ id: 'v1', name: 'A video', hasTranscript: true } as VideoItem);
    TestBed.flushEffects();
    http.expectOne(r => r.url.includes('/v1/')).flush({ success: true, history: HISTORY });
    await Promise.resolve();
  });
});
