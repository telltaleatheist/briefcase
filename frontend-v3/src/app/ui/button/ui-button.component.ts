import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

/**
 * Creamsicle button primitive.
 *
 * Dumb presentational component: variant/size/disabled in, pressed event out.
 * All colours come from the design tokens (styles/_tokens.scss).
 */
@Component({
  selector: 'ui-button',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      class="ui-button"
      [class.primary]="variant() === 'primary'"
      [class.secondary]="variant() === 'secondary'"
      [class.ghost]="variant() === 'ghost'"
      [class.sm]="size() === 'sm'"
      [class.block]="block()"
      [disabled]="disabled()"
      [attr.title]="title() || null"
      [type]="type()"
      (click)="pressed.emit($event)">
      <ng-content />
    </button>
  `,
  styles: [`
    :host { display: inline-flex; }

    .ui-button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      height: var(--control-height);
      padding: 0 10px;
      border-radius: var(--radius-md);
      border: 1px solid var(--hairline-strong);
      background: var(--surface-pane-2);
      color: var(--ink);
      font-family: inherit;
      font-size: var(--text-md);
      font-weight: 500;
      line-height: 1;
      white-space: nowrap;
      cursor: default;

      &:hover:not(:disabled) { background: var(--surface-hover); }
      &:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
      &:disabled { opacity: 0.4; }

      &.primary {
        background: var(--accent);
        border-color: var(--accent);
        color: var(--ink-on-accent);
        font-weight: 600;
        &:hover:not(:disabled) { background: var(--accent-hover); }
      }

      &.ghost {
        background: transparent;
        border-color: transparent;
        color: var(--ink-dim);
        &:hover:not(:disabled) { background: var(--surface-hover); color: var(--ink); }
      }

      &.sm { height: var(--control-height-sm); padding: 0 8px; font-size: var(--text-sm); }

      &.block { width: 100%; }
    }

    :host:has(.block) { display: flex; width: 100%; }
  `]
})
export class UiButtonComponent {
  variant = input<'primary' | 'secondary' | 'ghost'>('secondary');
  size = input<'md' | 'sm'>('md');
  /** Full-width button (stacked action lists, e.g. the inspector). */
  block = input(false);
  disabled = input(false);
  title = input('');
  type = input<'button' | 'submit'>('button');

  pressed = output<MouseEvent>();
}
