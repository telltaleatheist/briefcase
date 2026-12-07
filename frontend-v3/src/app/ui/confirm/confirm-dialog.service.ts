import { Injectable, inject } from '@angular/core';
import { Overlay } from '@angular/cdk/overlay';
import { ComponentPortal } from '@angular/cdk/portal';
import { merge } from 'rxjs';
import { filter } from 'rxjs/operators';
import type { IconName } from '../icon/icons';
import { UiConfirmDialogComponent } from './ui-confirm-dialog.component';

export interface ConfirmOptions {
  title: string;
  message?: string;
  /** Smaller, dimmer text under the message. */
  detail?: string;
  icon?: IconName;
  confirmLabel?: string;
  cancelLabel?: string;
  /** 'danger' paints the action red (destructive); 'warning' marks the dialog when agreeing will stop something. */
  tone?: 'default' | 'warning' | 'danger';
}

/**
 * Asks a question in the app's own dialog (Owen: "we use custom modals, no js
 * alerts"), the delete-items modal's look, centered over the blurred window in
 * a CDK overlay. Resolves true for
 * the confirm button; false for cancel, Escape or a click on the backdrop.
 */
@Injectable({ providedIn: 'root' })
export class ConfirmDialogService {
  private readonly overlay = inject(Overlay);

  confirm(options: ConfirmOptions): Promise<boolean> {
    const ref = this.overlay.create({
      positionStrategy: this.overlay.position().global().centerHorizontally().centerVertically(),
      scrollStrategy: this.overlay.scrollStrategies.block(),
      hasBackdrop: true,
      backdropClass: 'ui-dialog-backdrop',
      panelClass: 'ui-dialog-overlay',
    });
    const dialog = ref.attach(new ComponentPortal(UiConfirmDialogComponent));
    dialog.setInput('title', options.title);
    dialog.setInput('message', options.message ?? '');
    dialog.setInput('detail', options.detail ?? '');
    dialog.setInput('icon', options.icon ?? null);
    dialog.setInput('confirmLabel', options.confirmLabel ?? 'OK');
    dialog.setInput('cancelLabel', options.cancelLabel ?? 'Cancel');
    dialog.setInput('tone', options.tone ?? 'default');

    return new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (answer: boolean) => {
        if (done) return;
        done = true;
        sub.unsubscribe();
        ref.dispose();
        resolve(answer);
      };
      const sub = merge(
        ref.backdropClick(),
        ref.keydownEvents().pipe(filter((e) => e.key === 'Escape')),
        ref.detachments(),
      ).subscribe(() => finish(false));
      sub.add(dialog.instance.answered.subscribe((answer) => finish(answer)));
    });
  }
}
