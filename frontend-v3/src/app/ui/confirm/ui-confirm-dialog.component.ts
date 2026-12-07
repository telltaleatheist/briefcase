import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, inject, input, output } from '@angular/core';
import { UiIconComponent } from '../icon/ui-icon.component';
import type { IconName } from '../icon/icons';

/**
 * The app's confirm dialog, in the look of the delete-items modal (Owen,
 * 2026-12-07: "we use custom modals, no js alerts ... we should have a modal
 * that pops up when i delete a video for example"): an icon and title, a
 * message kept as written (release notes keep their line breaks), an optional
 * dimmer detail, and Cancel beside the action.
 *
 * Dumb: words in, `answered` (true for the action) out. ConfirmDialogService
 * opens it and owns the overlay, the backdrop and Escape.
 */
@Component({
  selector: 'ui-confirm-dialog',
  standalone: true,
  imports: [UiIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './ui-confirm-dialog.component.html',
  styleUrls: ['./ui-confirm-dialog.component.scss'],
})
export class UiConfirmDialogComponent implements AfterViewInit {
  readonly title = input.required<string>();
  readonly message = input('');
  readonly detail = input('');
  readonly icon = input<IconName | null>(null);
  readonly confirmLabel = input('OK');
  readonly cancelLabel = input('Cancel');
  /** 'danger' paints the action red, as Delete is; 'warning' marks the dialog when agreeing will stop something. */
  readonly tone = input<'default' | 'warning' | 'danger'>('default');

  readonly answered = output<boolean>();

  private readonly host = inject(ElementRef<HTMLElement>);

  /** Focus starts on the action, so Enter agrees; Escape (the service's) declines. */
  ngAfterViewInit(): void {
    (this.host.nativeElement.querySelector('.confirm-submit-btn') as HTMLButtonElement | null)?.focus();
  }
}
