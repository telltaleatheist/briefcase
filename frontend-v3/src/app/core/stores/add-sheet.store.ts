import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { getApiBase } from '../runtime-url';
import { AddRow, LinkInfoResponse, LinkMeta, addTotals, metaFromInfo, parseLinks, siteName } from '../add-rows';
import { AddDefaultsService, DownloadQuality } from './add-defaults.service';

export type AddSheetTab = 'links' | 'files';

let nextRowId = 0;

/**
 * The Add sheet's state: open or not (⌘N and the toolbar's Add), which tab,
 * the link rows with what each link's info lookup found, the footer's quality,
 * and the files picked for import. The sheet component is a projection of it.
 *
 * Each pasted link becomes a row at once and is looked up on its own
 * (GET /downloader/info), so a slow or failing site never holds up the rest.
 */
@Injectable({ providedIn: 'root' })
export class AddSheetStore {
  private readonly http = inject(HttpClient);
  private readonly defaults = inject(AddDefaultsService);
  private readonly apiBase = getApiBase();

  readonly isOpen = signal(false);
  readonly tab = signal<AddSheetTab>('links');
  readonly rows = signal<AddRow[]>([]);
  /** The quality for rows without their own; remembered at submit. */
  readonly quality = signal<DownloadQuality>(this.defaults.defaults().quality);
  /** Save the links as web archives (the page itself) instead of downloading video. */
  readonly asWebArchive = signal(false);
  /** Files picked or dropped for import, by path. */
  readonly files = signal<string[]>([]);

  readonly totals = computed(() => addTotals(this.rows(), this.quality()));

  open(tab: AddSheetTab = 'links'): void {
    this.quality.set(this.defaults.defaults().quality);
    this.tab.set(tab);
    this.isOpen.set(true);
  }

  close(): void {
    this.isOpen.set(false);
  }

  /** Forget the rows and files (after they were added). */
  clear(): void {
    this.rows.set([]);
    this.files.set([]);
    this.asWebArchive.set(false);
  }

  /** Make a row of each new link in the text, and look each one up. Returns how many were new. */
  addLinks(text: string): number {
    const known = new Set(this.rows().map(r => r.url));
    const urls = parseLinks(text).filter(url => !known.has(url));
    if (urls.length === 0) return 0;
    const remembered = this.defaults.defaults();
    const fresh: AddRow[] = urls.map(url => ({
      id: `add-${++nextRowId}`,
      url,
      site: siteName(url),
      meta: { state: 'loading' },
      quality: null,
      // The remembered trim, when it is on, is where each row starts.
      trimStart: remembered.trim && remembered.trimStartSeconds > 0 ? remembered.trimStartSeconds : null,
      trimEnd: remembered.trim && remembered.trimEndSeconds > 0 ? remembered.trimEndSeconds : null,
      trimInvalid: false,
      keepRecording: false,
    }));
    this.rows.update(rows => [...rows, ...fresh]);
    for (const row of fresh) void this.lookUp(row.id, row.url);
    return fresh.length;
  }

  remove(id: string): void {
    this.rows.update(rows => rows.filter(r => r.id !== id));
  }

  /** Look a failed row up again. */
  retry(id: string): void {
    const row = this.rows().find(r => r.id === id);
    if (!row) return;
    this.patch(id, { meta: { state: 'loading' } });
    void this.lookUp(id, row.url);
  }

  patch(id: string, change: Partial<Omit<AddRow, 'id' | 'url' | 'site'>>): void {
    this.rows.update(rows => rows.map(r => (r.id === id ? { ...r, ...change } : r)));
  }

  addFiles(paths: readonly string[]): void {
    this.files.update(files => [...files, ...paths.filter(p => !files.includes(p))]);
  }

  removeFile(path: string): void {
    this.files.update(files => files.filter(f => f !== path));
  }

  private async lookUp(id: string, url: string): Promise<void> {
    let meta: LinkMeta;
    try {
      const response = await firstValueFrom(
        this.http.get<LinkInfoResponse>(`${this.apiBase}/downloader/info`, { params: { url } }),
      );
      meta = metaFromInfo(response);
    } catch (error) {
      const message = (error as { error?: { error?: string }; message?: string })?.error?.error
        ?? (error as Error)?.message ?? 'the lookup failed';
      meta = { state: 'failed', error: message };
    }
    // The row may have been removed while it was looked up.
    if (this.rows().some(r => r.id === id)) this.patch(id, { meta });
  }
}
