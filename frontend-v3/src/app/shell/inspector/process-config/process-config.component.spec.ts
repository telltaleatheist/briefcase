import { computed, signal } from '@angular/core';
import { ComponentFixture, TestBed, fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import { of } from 'rxjs';
import type { CrucibleReadinessView } from '@crucible-wire/readiness-wire';
import { ErrorSurface } from '../../../core/error-surface.service';
import { CrucibleService } from '../../../services/crucible.service';
import { CrucibleReadinessService, readinessDoorLabel } from '../../../services/crucible-readiness.service';
import { readinessView } from '../../../services/crucible-readiness.testing';
import { modelsView } from '../../../services/ai-model-options.testing';
import { WebsocketService } from '../../../services/websocket.service';
import type { AiModelsView } from '@crucible-wire/ai-wire';
import { LibraryService } from '../../../services/library.service';
import { ProcessConfigComponent } from './process-config.component';

class FakeReadiness {
  readonly view = signal<CrucibleReadinessView | null>(readinessView());
  readonly ready = computed(() => this.view()?.state === 'ready');
  readonly action = computed(() => this.view()?.action ?? null);
  readonly doorLabel = computed(() => readinessDoorLabel(this.action()));
  readonly reason = computed(() => (this.ready() ? '' : this.view()?.reason ?? ''));
  requireReady = jasmine.createSpy('requireReady').and.callFake(() => this.ready());
  openDoor = jasmine.createSpy('openDoor').and.resolveTo();
}

const STORAGE_KEY = 'briefcase-pipeline-presets';

describe('ProcessConfigComponent Crucible gate', () => {
  let fixture: ComponentFixture<ProcessConfigComponent>;
  let readiness: FakeReadiness;
  let answer: AiModelsView;

  beforeEach(() => {
    answer = modelsView({
      groups: [{ kind: 'anthropic', label: 'Claude via Crucible', error: null, options: [
        { value: 'claude:sonnet', label: 'sonnet', group: 'anthropic', sizeB: null, resident: null, serverChoice: false },
      ] }],
    });
    // Last-used composition: normalize + transcribe + analyze.
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      presets: [],
      lastSteps: [
        { type: 'normalize-audio', config: { targetLevel: -16 } },
        { type: 'transcribe', config: { model: 'base', language: 'en', translate: true } },
        { type: 'ai-analyze', config: { customInstructions: '', aiModel: 'claude:sonnet' } },
      ],
    }));
    TestBed.configureTestingModule({
      imports: [ProcessConfigComponent],
      providers: [
        { provide: CrucibleReadinessService, useClass: FakeReadiness },
        { provide: CrucibleService, useValue: { aiModels: () => of(answer) } },
        { provide: WebsocketService, useValue: { onCrucibleServersChanged: () => () => {}, onCrucibleCoordination: () => () => {} } },
        {
          provide: LibraryService,
          useValue: {
            getCustomInstructionsHistory: () => of({ success: true, history: [] }),
            getDefaultAI: () => of({ success: true, defaultAI: null }),
          },
        },
        { provide: ErrorSurface, useValue: { surfaceError: () => {} } },
      ],
    });
    fixture = TestBed.createComponent(ProcessConfigComponent);
    fixture.componentRef.setInput('selectionCount', 2);
    readiness = TestBed.inject(CrucibleReadinessService) as unknown as FakeReadiness;
    fixture.detectChanges();
  });

  afterEach(() => localStorage.removeItem(STORAGE_KEY));

  const cards = () => Array.from(fixture.nativeElement.querySelectorAll('.step-card')) as HTMLElement[];
  const card = (label: string) => cards().find(c => c.textContent!.includes(label))!;

  it('shows transcribe and analyze disabled and unchecked with the reason and the door when Crucible is not ready', () => {
    for (const label of ['Transcribe', 'AI Analyze']) {
      const el = card(label);
      const box = el.querySelector('input.step-box') as HTMLInputElement;
      expect(el.classList).toContain('disabled');
      expect(box.disabled).toBeTrue();
      expect(box.checked).toBeFalse();
      expect(el.textContent).toContain('The Crucible on this computer is not running.');
      expect(el.querySelector('.link-affordance')!.textContent!.trim()).toBe('Start Crucible');
    }
    // Non-AI steps are untouched, and the composed pipeline goes without the AI steps.
    expect((card('Normalize').querySelector('input.step-box') as HTMLInputElement).checked).toBeTrue();
    expect(fixture.componentInstance.composedSteps().map(s => s.type)).toEqual(['normalize-audio']);
  });

  it('the door on a locked step opens the readiness door', () => {
    (card('Transcribe').querySelector('.link-affordance') as HTMLButtonElement).click();
    expect(readiness.openDoor).toHaveBeenCalled();
  });

  it('brings the remembered AI steps back when Crucible is ready, with no stale transcribe options', () => {
    readiness.view.set(readinessView({ state: 'ready', action: null, server: 'mac' }));
    fixture.detectChanges();
    const transcribe = card('Transcribe');
    expect(transcribe.classList).not.toContain('disabled');
    expect((transcribe.querySelector('input.step-box') as HTMLInputElement).checked).toBeTrue();
    const steps = fixture.componentInstance.composedSteps();
    expect(steps.map(s => s.type)).toEqual(['normalize-audio', 'transcribe', 'ai-analyze']);
    expect(steps.find(s => s.type === 'transcribe')!.config).toEqual({});
  });

  function ready(): void {
    readiness.view.set(readinessView({ state: 'ready', action: null, reason: '', server: 'owens-mac-studio' }));
    fixture.detectChanges();
    flushMicrotasks();
    fixture.detectChanges();
    tick();
    fixture.detectChanges();
  }

  function openAnalyzeOptions(): void {
    (card('AI Analyze').querySelector('.step-chevron') as HTMLButtonElement).click();
    fixture.detectChanges();
    flushMicrotasks();
    fixture.detectChanges();
    tick();
    fixture.detectChanges();
  }

  it('the model picker lists the connected Crucible\'s options and shows a legacy choice as the model it runs as; it is queued in that spelling', fakeAsync(() => {
    answer = modelsView({
      resolved: [{ value: 'claude:sonnet', option: 'local:qwen3.5-9b', note: 'Saved as claude:sonnet.', unavailable: null }],
    });
    ready();
    openAnalyzeOptions();
    const select = fixture.nativeElement.querySelector('app-ai-model-select select') as HTMLSelectElement;
    expect(Array.from(select.querySelectorAll('optgroup')).map((g) => g.label)).toEqual(['On this Crucible']);
    expect(select.value).toBe('local:qwen3.5-9b');
    const analyze = fixture.componentInstance.composedSteps().find(s => s.type === 'ai-analyze')!;
    expect(analyze.config['aiModel']).toBe('local:qwen3.5-9b');
    expect(fixture.componentInstance.blockReason()).toBeNull();
  }));

  it('a saved model the server offers nothing for is replaced by the server\'s pick, so Add is not blocked and queues what is shown', fakeAsync(() => {
    answer = modelsView({
      resolved: [{ value: 'claude:sonnet', option: null, note: null, unavailable: 'Claude is not set up on owens-mac-studio.' }],
    });
    ready();
    openAnalyzeOptions();
    const select = fixture.nativeElement.querySelector('app-ai-model-select select') as HTMLSelectElement;
    expect(select.value).toBe('local:largest');
    expect(fixture.componentInstance.blockReason()).toBeNull();
    expect(fixture.componentInstance.canSubmit()).toBeTrue();
    expect(fixture.componentInstance.composedSteps().find(s => s.type === 'ai-analyze')!.config['aiModel']).toBe('local:largest');
  }));

  it('the three parts are card toggles in the options; the job carries exactly the ones checked, and none checked blocks Add', fakeAsync(() => {
    ready();
    const partsOf = () => fixture.componentInstance.composedSteps().find(s => s.type === 'ai-analyze')!.config['parts'];
    // A remembered config from before parts existed runs all three.
    expect(partsOf()).toEqual(['metadata', 'chapters', 'flags']);
    expect(card('AI Analyze').textContent).toContain('Metadata, Chapters and Analysis');

    openAnalyzeOptions();
    const partCards = () => Array.from(fixture.nativeElement.querySelectorAll('.part-card')) as HTMLLabelElement[];
    expect(partCards().map(c => c.querySelector('.part-title')!.textContent!.trim())).toEqual(['Metadata', 'Chapters', 'Analysis']);
    expect(partCards().every(c => c.classList.contains('on'))).toBeTrue();

    // Clicking anywhere on a card toggles its part.
    partCards()[1].click();
    fixture.detectChanges();
    expect(partsOf()).toEqual(['metadata', 'flags']);
    expect(partCards()[1].classList).not.toContain('on');
    expect(fixture.nativeElement.textContent).toContain("Metadata is written from the video's chapters");

    partCards()[0].click();
    partCards()[2].click();
    fixture.detectChanges();
    expect(partsOf()).toEqual([]);
    expect(fixture.componentInstance.blockReason()).toBe('Check at least one part of AI Analyze to run');
    expect(fixture.componentInstance.canSubmit()).toBeFalse();

    partCards()[2].click();
    fixture.detectChanges();
    expect(partsOf()).toEqual(['flags']);
    expect(card('AI Analyze').textContent).toContain('Analysis');
    expect(fixture.componentInstance.canSubmit()).toBeTrue();
  }));

  describe('Align words', () => {
    const alignCard = () => (Array.from(fixture.nativeElement.querySelectorAll('.part-card')) as HTMLLabelElement[])
      .find(c => c.textContent!.includes('Align words'));

    it('has no card of its own: it is an option in Analyze\'s settings, and runs before Analyze', fakeAsync(() => {
      fixture.componentRef.setInput('offerAlignWords', true);
      ready();
      expect(cards().some(c => c.querySelector('.step-title')!.textContent!.trim() === 'Align Words')).toBeFalse();
      expect(alignCard()).toBeUndefined();
      openAnalyzeOptions();
      alignCard()!.click();
      fixture.detectChanges();
      expect(fixture.componentInstance.composedSteps().map(s => s.type)).toEqual(['normalize-audio', 'transcribe', 'align-words', 'ai-analyze']);
      expect(card('AI Analyze').textContent).toContain('Align words, then');
    }));

    it('for a video already analyzed, Analyze\'s card holds it: locked, unticked, and opening it offers only Align words', fakeAsync(() => {
      fixture.componentRef.setInput('offerAlignWords', true);
      fixture.componentRef.setInput('only', ['align-words']);
      ready();
      const analyze = card('AI Analyze');
      expect((analyze.querySelector('input.step-box') as HTMLInputElement).disabled).toBeTrue();
      expect((analyze.querySelector('input.step-box') as HTMLInputElement).checked).toBeFalse();
      expect(analyze.textContent).toContain('Already analyzed');
      openAnalyzeOptions();
      expect(fixture.nativeElement.querySelector('app-ai-model-select')).toBeNull();
      alignCard()!.click();
      fixture.detectChanges();
      expect(fixture.componentInstance.composedSteps().map(s => s.type)).toEqual(['align-words']);
    }));
  });
});
