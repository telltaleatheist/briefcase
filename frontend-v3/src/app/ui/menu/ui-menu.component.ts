import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, computed, inject, input, output, signal } from '@angular/core';
import { CdkConnectedOverlay, CdkOverlayOrigin, ConnectedPosition } from '@angular/cdk/overlay';
import type { MenuEntry, MenuItem } from './menu-entry';
import { UiIconComponent } from '../icon/ui-icon.component';

const SUBMENU_POSITIONS: ConnectedPosition[] = [
  { originX: 'end', originY: 'top', overlayX: 'start', overlayY: 'top', offsetX: 2, offsetY: -5 },
  { originX: 'start', originY: 'top', overlayX: 'end', overlayY: 'top', offsetX: -2, offsetY: -5 },
  { originX: 'end', originY: 'bottom', overlayX: 'start', overlayY: 'bottom', offsetX: 2, offsetY: 5 },
];

/**
 * A menu panel, macOS style: a header line, items with icon, label, a quiet
 * hint and the shortcut, dividers, and submenus that open to the side on
 * hover or → (CDK overlays). Disabled items say why in their tooltip.
 * Arrow keys move, Enter chooses, ← closes a submenu. Presentational: the
 * entries come in, the chosen item's id goes out.
 */
@Component({
  selector: 'ui-menu',
  standalone: true,
  imports: [UiIconComponent, CdkConnectedOverlay, CdkOverlayOrigin],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'menu',
    tabindex: '-1',
    '(keydown)': 'onKeydown($event)',
  },
  template: `
    @for (entry of entries(); track i; let i = $index) {
      @switch (entry.kind) {
        @case ('header') {
          <div class="header">{{ entry.label }}</div>
        }
        @case ('divider') {
          <div class="divider" role="separator"></div>
        }
        @case ('item') {
          <button
            type="button"
            role="menuitem"
            class="item"
            cdkOverlayOrigin
            #origin="cdkOverlayOrigin"
            [class.active]="active() === i"
            [class.danger]="asItem(entry).danger"
            [attr.aria-disabled]="asItem(entry).disabled ? true : null"
            [attr.aria-haspopup]="asItem(entry).submenu ? 'menu' : null"
            [attr.aria-expanded]="asItem(entry).submenu ? openSub() === i : null"
            [title]="asItem(entry).disabled ? (asItem(entry).reason ?? '') : ''"
            (mouseenter)="hover(i)"
            (click)="choose(i, $event)">
            <span class="icon">
              @if (asItem(entry).icon; as icon) {
                <ui-icon [name]="icon" [size]="14" />
              }
            </span>
            <span class="label">{{ asItem(entry).label }}</span>
            @if (asItem(entry).hint) {
              <span class="hint">{{ asItem(entry).hint }}</span>
            }
            @if (asItem(entry).shortcut) {
              <span class="shortcut">{{ asItem(entry).shortcut }}</span>
            }
            @if (asItem(entry).submenu) {
              <ui-icon class="arrow" name="chevron-right" [size]="12" />
            }
          </button>
          @if (asItem(entry).submenu; as submenu) {
            <ng-template
              cdkConnectedOverlay
              [cdkConnectedOverlayOrigin]="origin"
              [cdkConnectedOverlayOpen]="openSub() === i"
              [cdkConnectedOverlayPositions]="submenuPositions"
              (overlayKeydown)="onSubKeydown($event)">
              <ui-menu class="ui-menu-panel" [entries]="submenu" [focusFirst]="subByKey()" (chosen)="chosen.emit($event)" (back)="closeSub()" />
            </ng-template>
          }
        }
      }
    }
  `,
  styleUrls: ['./ui-menu.component.scss'],
})
export class UiMenuComponent {
  readonly entries = input.required<readonly MenuEntry[]>();
  /** Opened from the keyboard: start on the first item. */
  readonly focusFirst = input(false);
  /** An item was chosen (its id). */
  readonly chosen = output<string>();
  /** ← in a submenu: go back to the parent. */
  readonly back = output<void>();

  protected readonly submenuPositions = SUBMENU_POSITIONS;
  protected readonly active = signal(-1);
  protected readonly openSub = signal(-1);
  /** The open submenu was opened from the keyboard. */
  protected readonly subByKey = signal(false);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly enabled = computed(() =>
    this.entries().flatMap((e, i) => (e.kind === 'item' && !e.disabled ? [i] : [])),
  );

  constructor() {
    afterNextRender(() => {
      this.host.nativeElement.focus({ preventScroll: true });
      if (this.focusFirst()) this.active.set(this.enabled()[0] ?? -1);
    });
  }

  protected asItem(entry: MenuEntry): MenuItem {
    return entry as MenuItem;
  }

  protected hover(i: number): void {
    const entry = this.entries()[i] as MenuItem;
    this.active.set(entry.disabled ? -1 : i);
    this.subByKey.set(false);
    this.openSub.set(entry.submenu && !entry.disabled ? i : -1);
  }

  protected choose(i: number, event: Event): void {
    event.stopPropagation();
    const entry = this.entries()[i] as MenuItem;
    if (entry.disabled) return;
    if (entry.submenu) {
      this.subByKey.set(event instanceof KeyboardEvent);
      this.openSub.set(i);
      return;
    }
    this.chosen.emit(entry.id);
  }

  protected closeSub(): void {
    this.openSub.set(-1);
    this.host.nativeElement.focus({ preventScroll: true });
  }

  protected onSubKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') this.closeSub();
  }

  protected onKeydown(event: KeyboardEvent): void {
    const enabled = this.enabled();
    const at = enabled.indexOf(this.active());
    switch (event.key) {
      case 'ArrowDown':
        this.active.set(enabled[(at + 1) % enabled.length] ?? -1);
        break;
      case 'ArrowUp':
        this.active.set(enabled[(at - 1 + enabled.length) % enabled.length] ?? -1);
        break;
      case 'ArrowRight':
      case 'Enter':
      case ' ':
        if (this.active() >= 0) {
          const entry = this.entries()[this.active()] as MenuItem;
          if (event.key === 'ArrowRight' && !entry.submenu) return;
          this.choose(this.active(), event);
        }
        break;
      case 'ArrowLeft':
        this.back.emit();
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }
}
