import { ChangeDetectionStrategy, Component, inject, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LibraryFilterService, LibraryFilters } from '../../services/library-filter.service';

export { LibraryFilters } from '../../services/library-filter.service';

/** The library's filters without the search (the titlebar's search field holds that). */
export type LibraryPanelFilters = Omit<LibraryFilters, 'searchQuery' | 'deepSearch'>;

/**
 * The library Filters panel (date, type, duration, transcript, analysis,
 * suggestions), shown under the browser bar when its Filters button is on.
 * Emits the whole set on every change; the library page layers the search
 * (LibrarySearchStore) on top.
 */
@Component({
  selector: 'app-library-search-filters',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './library-search-filters.component.html',
  styleUrls: ['./library-search-filters.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LibrarySearchFiltersComponent {
  private filterService = inject(LibraryFilterService);

  readonly filtersChanged = output<LibraryPanelFilters>();

  filters: LibraryPanelFilters = this.defaults();

  onFilterChange(): void {
    this.filtersChanged.emit({ ...this.filters });
  }

  clearFilters(): void {
    this.filters = this.defaults();
    this.filtersChanged.emit({ ...this.filters });
  }

  private defaults(): LibraryPanelFilters {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { searchQuery, deepSearch, ...rest } = this.filterService.getDefaultFilters();
    return rest;
  }
}
