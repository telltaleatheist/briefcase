import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { TrackNode } from '../../core/track';

/**
 * A track: one video's or job's steps as a row of dots joined by lines. Done
 * is a green check, running an orange ring filling with its progress (and the
 * percentage), waiting for Start a dashed ring, still to come a plain one,
 * failed red. The line into a step is green once the step before it is done.
 *
 * Presentational: the nodes come from core/track.ts (jobTrack / videoTrack).
 * `wrap` lets a narrow host (the inspector, the Activity popover) break it
 * onto two lines.
 */
@Component({
  selector: 'ui-track',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'list',
    '[attr.aria-label]': 'ariaLabel()',
    '[class.wrap]': 'wrap()',
  },
  template: `
    @for (node of nodes(); track node.key; let i = $index) {
      @if (i > 0) {
        <span class="ln" [class.done]="nodes()[i - 1].state === 'done'" aria-hidden="true"></span>
      }
      <span
        role="listitem"
        [class]="'nd ' + node.state"
        [style.--p]="(node.progress ?? 0) + '%'"
        [attr.title]="node.error ?? null">
        <i aria-hidden="true"></i>{{ node.label }}@if (node.state === 'active' && node.progress !== null) {<span class="pct">{{ node.progress }}%</span>}
      </span>
    }
  `,
  styles: [`
    :host { display: flex; align-items: center; min-width: 0; font-size: 11px; line-height: 1.2; }
    :host(.wrap) { flex-wrap: wrap; row-gap: 6px; }
    .nd { display: inline-flex; align-items: center; gap: 5px; color: var(--ink-faint); white-space: nowrap; }
    .nd i {
      width: 14px; height: 14px; flex: none; box-sizing: border-box;
      border-radius: 50%; border: 1.5px solid var(--ink-faint);
      display: grid; place-items: center;
    }
    .nd.done { color: var(--ink-dim); }
    .nd.done i { background: var(--status-good); border-color: var(--status-good); }
    .nd.done i::after {
      content: ''; width: 6px; height: 3px;
      border: 1.6px solid var(--surface-window); border-top: 0; border-right: 0;
      transform: rotate(-45deg) translate(0.5px, -0.5px);
    }
    .nd.active { color: var(--ink); font-weight: 600; }
    .nd.active i {
      border-color: var(--accent);
      background: conic-gradient(var(--accent) var(--p, 0%), transparent 0);
    }
    .nd.wait i { border-style: dashed; }
    .nd.fail { color: var(--status-bad); }
    .nd.fail i { border-color: var(--status-bad); background: var(--status-bad-soft); }
    .pct { margin-left: 3px; font-family: var(--font-mono); font-weight: 500; color: var(--accent-ink); }
    .ln { width: 22px; height: 1.5px; flex: none; margin: 0 6px; background: var(--hairline-strong); }
    .ln.done { background: var(--status-good); }
    :host(.wrap) .ln { width: 14px; margin: 0 5px; }
  `],
})
export class UiTrackComponent {
  readonly nodes = input.required<readonly TrackNode[]>();
  readonly wrap = input(false);

  protected readonly ariaLabel = computed(() =>
    this.nodes().map(n => `${n.label}: ${STATE_WORDS[n.state]}${n.progress !== null ? ` ${n.progress}%` : ''}`).join(', ')
  );
}

const STATE_WORDS: Record<TrackNode['state'], string> = {
  done: 'done',
  active: 'running',
  wait: 'waiting for Start',
  todo: 'to come',
  fail: 'failed',
};
