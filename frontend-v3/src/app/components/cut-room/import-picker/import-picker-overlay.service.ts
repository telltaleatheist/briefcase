import { Injectable, inject } from '@angular/core';
import { Overlay, OverlayRef } from '@angular/cdk/overlay';
import { ComponentPortal } from '@angular/cdk/portal';
import { Subscription, merge } from 'rxjs';
import { filter } from 'rxjs/operators';
import { describeError } from '../../../core/error-surface.service';
import { PickableVideo } from '../cut-room-sources.service';
import { ImportPickerComponent } from './import-picker.component';

/**
 * Opens the import picker under its button in a CDK overlay: it reads the library's list while
 * it shows, and closes on a pick, on Escape, and on a click outside it.
 */
@Injectable({ providedIn: 'root' })
export class ImportPickerOverlay {
  private readonly overlay = inject(Overlay);
  private ref: OverlayRef | null = null;
  private subs = new Subscription();

  open(origin: HTMLElement, exclude: ReadonlySet<string>, load: () => Promise<PickableVideo[]>, onPick: (videoId: string) => void): void {
    this.close();
    const ref = this.overlay.create({
      positionStrategy: this.overlay
        .position()
        .flexibleConnectedTo(origin)
        .withPositions([
          { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 4 },
          { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -4 },
        ])
        .withViewportMargin(8)
        .withPush(true),
      scrollStrategy: this.overlay.scrollStrategies.reposition(),
    });
    this.ref = ref;
    const picker = ref.attach(new ComponentPortal(ImportPickerComponent));
    picker.setInput('list', { status: 'loading' });
    picker.setInput('exclude', exclude);
    // The list lands in the picker only while it is still the one open.
    const show = (list: Parameters<typeof picker.setInput>[1]) => {
      if (this.ref === ref) picker.setInput('list', list);
    };
    load().then(
      videos => show({ status: 'ready', videos }),
      error => show({ status: 'error', message: describeError(error) }),
    );
    this.subs = new Subscription();
    this.subs.add(picker.instance.pick.subscribe(id => {
      this.close();
      onPick(id);
    }));
    this.subs.add(picker.instance.close.subscribe(() => this.close()));
    this.subs.add(
      merge(
        ref.outsidePointerEvents().pipe(filter(e => !origin.contains(e.target as Node))),
        ref.detachments(),
      ).subscribe(() => this.close()),
    );
  }

  close(): void {
    this.subs.unsubscribe();
    const ref = this.ref;
    this.ref = null;
    ref?.dispose();
  }
}
