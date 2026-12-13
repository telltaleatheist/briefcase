import { keepTextOutOfPick } from '../../../core/pick-text-selection';
import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { formatHms } from '../../../core/format';
import { UiIconComponent } from '../../../ui/icon/ui-icon.component';
import { isMultiPick } from '../timeline/editor-math';
import { HighlightGroup, HighlightRow, categoryChips, shownGroups } from './highlight-list';

/**
 * The Cut Room's Highlights, on the right where Scout keeps them: its own video's highlights and
 * each imported video's (grouped, removable), with Scout's search and square-swatch category
 * chips. A row says where it is used; its + adds it to the open project (E adds the selected
 * ones); dragging one onto the timeline places it there. Highlights are never used up.
 * Presentational: the rows come in, what was asked for goes out.
 */
@Component({
  selector: 'app-highlights-panel',
  standalone: true,
  imports: [UiIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './highlights-panel.component.html',
  styleUrls: ['./highlights-panel.component.scss'],
})
export class HighlightsPanelComponent {
  protected readonly keepTextOutOfPick = keepTextOutOfPick;
  /** Every video's highlights: the Cut Room's own first. */
  readonly groups = input.required<readonly HighlightGroup[]>();
  readonly selectedKeys = input<ReadonlySet<string>>(new Set());
  /** The open project's name (null: none, so + makes one). */
  readonly projectName = input<string | null>(null);
  readonly ready = input(false);
  /** The row being dragged out (drawn lifted). */
  readonly draggingKey = input<string | null>(null);

  /**
   * + on a row: a new project of that highlight alone (Owen, 2026-12-11). Dragging it onto the
   * timeline, E, or the menu's Add to… put it in the open project instead.
   */
  readonly add = output<HighlightRow[]>();
  /** The button beside +: add that highlight to the end of the open project (Owen, 2026-12-13). */
  readonly addToProject = output<HighlightRow[]>();
  /** Add all to project: what the list shows now (the search and chips applied), in its order. */
  readonly addAll = output<HighlightRow[]>();
  /** New project from each: one project per highlight the list shows now, in its order. */
  readonly projectFromEach = output<HighlightRow[]>();
  /** A row was clicked: select it (⌘ adds or takes away, Shift ranges), in the shown order. */
  readonly pick = output<{ key: string; additive: boolean; range: boolean; order: string[] }>();
  /** A press on a row that may become a drag onto the timeline. */
  readonly rowPress = output<{ row: HighlightRow; event: PointerEvent }>();
  readonly rowMenu = output<{ row: HighlightRow; x: number; y: number }>();
  /** Import from another video…: the button, to open the picker at. */
  readonly importClick = output<HTMLElement>();
  readonly removeSource = output<string>();

  readonly search = signal('');
  /** Categories hidden by their chip. */
  readonly hidden = signal<ReadonlySet<string>>(new Set());

  readonly chips = computed(() => categoryChips(this.groups()));
  readonly shown = computed(() => shownGroups(this.groups(), this.search(), this.hidden()));
  readonly shownRows = computed(() => this.shown().flatMap(g => g.rows));
  readonly total = computed(() => this.groups().reduce((n, g) => n + g.rows.length, 0));
  readonly narrowed = computed(() => !!this.search().trim() || this.hidden().size > 0);
  readonly hasImports = computed(() => this.groups().some(g => !g.own));
  readonly addAllLabel = computed(() => (this.narrowed() ? `Add ${this.shownRows().length} shown to project` : 'Add all to project'));
  readonly eachLabel = computed(() => (this.narrowed() ? `Project from each of ${this.shownRows().length}` : 'Project from each'));

  readonly formatHms = formatHms;

  addTitle(): string {
    return 'New project from this highlight';
  }

  addToProjectTitle(): string {
    const name = this.projectName();
    return name ? `Add to the end of ${name} (E, or drag it onto the timeline)` : 'Open a project to add highlights to it';
  }

  toggleChip(category: string): void {
    const next = new Set(this.hidden());
    if (next.has(category)) next.delete(category);
    else next.add(category);
    this.hidden.set(next);
  }

  showAll(): void {
    this.hidden.set(new Set());
  }

  onRowClick(row: HighlightRow, ev: MouseEvent): void {
    this.pick.emit({ key: row.key, additive: isMultiPick(ev), range: ev.shiftKey, order: this.shownRows().map(r => r.key) });
  }

  onRowPointerDown(row: HighlightRow, ev: PointerEvent): void {
    if (ev.button !== 0 || (ev.target as HTMLElement).closest('button')) return;
    this.rowPress.emit({ row, event: ev });
  }

  onRowMenu(row: HighlightRow, ev: MouseEvent): void {
    ev.preventDefault();
    this.rowMenu.emit({ row, x: ev.clientX, y: ev.clientY });
  }

  onAdd(row: HighlightRow, ev: Event): void {
    ev.stopPropagation();
    this.add.emit([row]);
  }

  onAddToProject(row: HighlightRow, ev: Event): void {
    ev.stopPropagation();
    this.addToProject.emit([row]);
  }

  onProjectFromEach(): void {
    const rows = this.shownRows();
    if (rows.length) this.projectFromEach.emit(rows);
  }

  onAddAll(): void {
    const rows = this.shownRows();
    if (rows.length) this.addAll.emit(rows);
  }

  onImport(ev: MouseEvent): void {
    this.importClick.emit(ev.currentTarget as HTMLElement);
  }
}
