import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { NotificationBellComponent } from '../../components/notification-bell/notification-bell.component';
import { UiIconComponent } from '../../ui';
import { ToolbarSearchComponent } from './toolbar-search.component';
import { ActivityButtonComponent } from '../activity/activity-button.component';
import { AppUpdateChipComponent } from './app-update-chip.component';

/**
 * The titlebar: the window's one toolbar, Final Cut style. Sidebar toggle,
 * the workspace's contextual actions (projected), the library search field,
 * then Activity (what is running), notifications, the tour, logs and the theme as icon buttons,
 * and last Briefcase's update button ("Check for updates" or a pulsing "Update X").
 *
 * On macOS it is the window's drag region and reserves room for the traffic
 * lights (--traffic-light-inset). Dumb: inputs in, intents out.
 */
@Component({
  selector: 'app-toolbar',
  standalone: true,
  imports: [ActivityButtonComponent, AppUpdateChipComponent, NotificationBellComponent, UiIconComponent, ToolbarSearchComponent],
  templateUrl: './toolbar.component.html',
  styleUrls: ['./toolbar.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ToolbarComponent {
  /** Shown only outside the workspace (e.g. Settings), where there are no actions. */
  readonly title = input('');
  readonly hasTour = input(false);
  readonly isDarkTheme = input(true);
  /** The library search field: only where it searches (the Library). */
  readonly showSearch = input(false);

  readonly toggleSidebar = output<void>();
  readonly toggleTheme = output<void>();
  readonly startTour = output<void>();
  readonly downloadLogs = output<void>();
}
