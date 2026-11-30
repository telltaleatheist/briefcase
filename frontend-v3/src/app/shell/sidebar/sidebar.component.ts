import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { VideoTab } from '../../services/tabs.service';
import { ShellSection } from '../../core/stores/navigation.store';
import { UiBadgeComponent, UiIconComponent } from '../../ui';
import { LibrarySwitcherComponent } from './library-switcher.component';
import { CrucibleStatusComponent } from '../../components/crucible-readiness/crucible-status.component';

/**
 * Shell sidebar: the library switcher, the places (Library, Queue, Archives,
 * with their counts), the collections, and Crucible's status and Settings
 * pinned at the bottom.
 *
 * Dumb presentational component: everything comes in via inputs and leaves
 * via outputs; the shell wires it to the stores/services.
 */
@Component({
  selector: 'app-sidebar',
  standalone: true,
  imports: [UiBadgeComponent, UiIconComponent, LibrarySwitcherComponent, CrucibleStatusComponent],
  templateUrl: './sidebar.component.html',
  styleUrls: ['./sidebar.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SidebarComponent {
  activeSection = input.required<ShellSection>();
  activeCollectionId = input<string | null>(null);
  collections = input<VideoTab[]>([]);
  queueCount = input(0);
  currentLibraryName = input('');
  /** The volume the open library is on (shown under its name). */
  libraryVolume = input('');
  /** How many items the open library holds, and how many are web archives (null while unknown). */
  libraryCount = input<number | null>(null);
  archiveCount = input<number | null>(null);

  selectSection = output<'library' | 'queue' | 'collections' | 'settings' | 'archives'>();
  selectCollection = output<string>();
  collectionContextMenu = output<{ collection: VideoTab; x: number; y: number }>();
  newCollection = output<void>();
  openLibrarySwitcher = output<void>();

  onCollectionContextMenu(collection: VideoTab, event: MouseEvent): void {
    event.preventDefault();
    this.collectionContextMenu.emit({ collection, x: event.clientX, y: event.clientY });
  }
}
