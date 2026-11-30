import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { UiIconComponent } from '../../../ui';

/**
 * Scout's titlebar: back to the Library, the open videos' tabs (projected, the active one joined
 * to the viewer below), then Cut Room, the side panel's show/hide and pop-out, and full screen as
 * quiet buttons. Presentational: what is open in, each intent out.
 */
@Component({
  selector: 'app-scout-titlebar',
  standalone: true,
  imports: [UiIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.inset]': 'inset()' },
  template: `
    <button type="button" class="tb back" (click)="back.emit()" title="Back to the Library">
      <ui-icon name="back" [size]="14" />Library
    </button>
    <div class="tabs"><ng-content /></div>
    <button type="button" class="tb" [disabled]="!cutRoomReady()" (click)="cutRoom.emit()"
            title="Open the Cut Room: put highlights into projects, trim and join them, then export each project as one file">
      <ui-icon name="cut" [size]="14" />Cut Room
    </button>
    @if (!sidebarPoppedOut()) {
      <button type="button" class="tb icon" [class.on]="sidebarShown()" [attr.aria-pressed]="sidebarShown()"
              (click)="toggleSidebar.emit()" aria-label="Side panel" title="Show or hide the side panel">
        <ui-icon name="sidebar" />
      </button>
    }
    <button type="button" class="tb icon" (click)="sidebarPoppedOut() ? popIn.emit() : popOut.emit()"
            [attr.aria-label]="sidebarPoppedOut() ? 'Pop in the side panel' : 'Pop out the side panel'"
            [title]="sidebarPoppedOut() ? 'Pop in: put the side panel back in Scout' : 'Pop out: open the side panel in its own window'">
      <ui-icon [name]="sidebarPoppedOut() ? 'popin' : 'popout'" />
    </button>
    <button type="button" class="tb icon" (click)="fullscreen.emit()" aria-label="Full screen" title="Full screen (F)">
      <ui-icon name="fullscreen" />
    </button>
  `,
  styleUrls: ['./scout-titlebar.component.scss'],
})
export class ScoutTitlebarComponent {
  /** Leave room for the window's traffic lights (Scout in the main window, whose titlebar is hidden). */
  readonly inset = input(false);
  readonly sidebarShown = input(true);
  readonly sidebarPoppedOut = input(false);
  readonly cutRoomReady = input(false);

  readonly back = output<void>();
  readonly cutRoom = output<void>();
  readonly toggleSidebar = output<void>();
  readonly popOut = output<void>();
  readonly popIn = output<void>();
  readonly fullscreen = output<void>();
}
