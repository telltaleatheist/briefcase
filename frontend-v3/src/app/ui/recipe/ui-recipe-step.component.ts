import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { UiIconComponent } from '../icon/ui-icon.component';

/**
 * One step of a recipe, as a card: a tick box, its number in the run order
 * (or "+"), its name with a line about its settings and a quiet hint ("3 need
 * it"), and a chevron that opens its settings. The whole card toggles the
 * step; the chevron only opens and closes the settings and never toggles, and
 * ticking never opens them (the house card-toggle pattern). On, the card has
 * an orange border.
 *
 * Presentational: state in, intents out. Its settings are projected: the host
 * puts them inside an `@if` of its own `expanded` state, so nothing in them is
 * built while the card is closed. An element marked `recipeDoor` (e.g. "Start
 * Crucible" on a step that needs it) sits on the card's right.
 */
@Component({
  selector: 'ui-recipe-step',
  standalone: true,
  imports: [UiIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'rs',
    '[class.on]': 'on()',
    '[class.disabled]': 'disabled()',
  },
  template: `
    <div class="step-card" [class.on]="on()" [class.disabled]="disabled()" [attr.title]="disabled() ? reason() : null">
      <label class="step-lead">
        <input
          type="checkbox"
          class="step-box"
          [checked]="on()"
          [disabled]="disabled()"
          (change)="toggled.emit()" />
        <span class="bx" aria-hidden="true"></span>
        <span class="n" aria-hidden="true">{{ number() }}</span>
        <span class="step-text">
          <span class="step-title">{{ label() }}</span>
          @if (disabled() && reason()) {
            <span class="step-sub step-reason">{{ reason() }}</span>
          } @else if (sub()) {
            <span class="step-sub">{{ sub() }}</span>
          }
          @if (hint()) {
            <span class="step-hint">{{ hint() }}</span>
          }
        </span>
      </label>
      <ng-content select="[recipeDoor]" />
      @if (expandable()) {
        <button
          type="button"
          class="step-chevron"
          [class.open]="expanded()"
          [attr.aria-expanded]="expanded()"
          [attr.aria-label]="'Settings for ' + label()"
          (click)="expandToggled.emit()">
          <ui-icon name="chevron-right" [size]="12" />
        </button>
      }
    </div>
    <ng-content />
  `,
  styles: [`
    :host {
      display: block;
      border-radius: var(--radius-lg);
      border: 1px solid var(--hairline-strong);
      background: var(--surface-pane-2);
      transition: border-color 120ms ease, background 120ms ease;
    }
    :host(.on) { border-color: var(--selection-ring); background: var(--accent-faint); }
    :host(.disabled) { opacity: 0.75; }
    .step-card { display: flex; align-items: center; gap: 6px; padding: 0 8px 0 0; }
    .step-lead {
      flex: 1; min-width: 0;
      display: grid; grid-template-columns: 16px 16px minmax(0, 1fr); gap: 10px; align-items: center;
      padding: 8px 0 8px 10px; cursor: pointer;
    }
    .step-card.disabled .step-lead { cursor: not-allowed; }
    .step-box { position: absolute; opacity: 0; width: 1px; height: 1px; pointer-events: none; }
    .bx {
      width: 14px; height: 14px; box-sizing: border-box; border-radius: var(--radius-sm);
      border: 1.5px solid var(--ink-faint); display: grid; place-items: center;
    }
    .step-box:checked + .bx { background: var(--accent); border-color: var(--accent); }
    .step-box:checked + .bx::after {
      content: ''; width: 7px; height: 3.5px;
      border: 1.8px solid var(--ink-on-accent); border-top: 0; border-right: 0;
      transform: rotate(-45deg) translate(1px, -1px);
    }
    .step-box:focus-visible + .bx { outline: 2px solid var(--accent); outline-offset: 2px; }
    .n { font-family: var(--font-mono); font-size: var(--text-xs); color: var(--ink-faint); text-align: center; }
    .step-text { display: flex; flex-direction: column; min-width: 0; gap: 1px; }
    .step-title { font-weight: 500; font-size: var(--text-md); color: var(--ink); }
    .step-sub, .step-hint { font-size: 11px; color: var(--ink-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .step-reason { white-space: normal; }
    .step-hint { color: var(--accent-ink); font-size: var(--text-xs); }
    .step-chevron {
      flex: none; width: 22px; height: 22px; display: grid; place-items: center;
      border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--ink-faint); cursor: pointer;
    }
    .step-chevron:hover { background: var(--surface-hover); color: var(--ink); }
    .step-chevron:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    .step-chevron ui-icon { transition: transform 120ms ease; }
    .step-chevron.open ui-icon { transform: rotate(90deg); }
  `],
})
export class UiRecipeStepComponent {
  readonly label = input.required<string>();
  /** Its number in the run order, or "+". */
  readonly number = input('');
  /** A line about its settings ("−14 LUFS"). */
  readonly sub = input<string | null>(null);
  /** The quiet hint ("3 need it"). */
  readonly hint = input<string | null>(null);
  readonly on = input(false);
  /** Can't be ticked (e.g. it needs Crucible and Crucible is not ready): `reason` says why. */
  readonly disabled = input(false);
  readonly reason = input<string | null>(null);
  /** Has settings to open (gets the chevron). */
  readonly expandable = input(false);
  readonly expanded = input(false);

  readonly toggled = output<void>();
  readonly expandToggled = output<void>();
}
