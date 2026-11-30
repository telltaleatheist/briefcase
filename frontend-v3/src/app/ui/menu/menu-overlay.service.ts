import { Injectable, inject } from '@angular/core';
import { Overlay, OverlayRef } from '@angular/cdk/overlay';
import { ComponentPortal } from '@angular/cdk/portal';
import { Subscription, merge } from 'rxjs';
import { filter } from 'rxjs/operators';
import type { MenuEntry } from './menu-entry';
import { UiMenuComponent } from './ui-menu.component';

/**
 * Opens a ui-menu at a point (a right-click) in a CDK overlay. One menu at a
 * time: opening another closes the first. It closes on a click outside, on
 * Escape, and when an item is chosen; `onChoose` gets the chosen id.
 */
@Injectable({ providedIn: 'root' })
export class MenuOverlayService {
  private readonly overlay = inject(Overlay);
  private ref: OverlayRef | null = null;
  private subs = new Subscription();

  open(point: { x: number; y: number }, entries: readonly MenuEntry[], onChoose: (id: string) => void): void {
    this.close();
    const ref = this.overlay.create({
      positionStrategy: this.overlay
        .position()
        .flexibleConnectedTo(point)
        .withPositions([
          { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'top', offsetX: 2 },
          { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetX: 2 },
          { originX: 'start', originY: 'top', overlayX: 'end', overlayY: 'top' },
          { originX: 'start', originY: 'top', overlayX: 'end', overlayY: 'bottom' },
        ])
        .withViewportMargin(8)
        .withPush(true),
      scrollStrategy: this.overlay.scrollStrategies.close(),
      panelClass: 'ui-menu-overlay',
    });
    this.ref = ref;
    const menu = ref.attach(new ComponentPortal(UiMenuComponent));
    menu.setInput('entries', entries);
    this.subs = new Subscription();
    this.subs.add(
      menu.instance.chosen.subscribe(id => {
        this.close();
        onChoose(id);
      }),
    );
    this.subs.add(
      merge(
        // The right-click that opened the menu ends in an auxclick outside it: not a dismissal.
        ref.outsidePointerEvents().pipe(
          filter(e => e.type !== 'auxclick' && !(e.target as HTMLElement | null)?.closest?.('.cdk-overlay-pane')),
        ),
        ref.keydownEvents().pipe(filter(e => e.key === 'Escape')),
        ref.detachments(),
      ).subscribe(() => this.close()),
    );
  }

  /** A menu is showing (its keys are its own). */
  get isOpen(): boolean {
    return this.ref !== null;
  }

  close(): void {
    this.subs.unsubscribe();
    const ref = this.ref;
    this.ref = null;
    ref?.dispose();
  }
}
