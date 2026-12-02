import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { AddDefaultsService, DownloadQuality, QUALITY_OPTIONS } from '../../../core/stores/add-defaults.service';
import { getApiBase } from '../../../core/runtime-url';

/** GET /api/downloader/cookie-profiles: Chrome profiles by display name; never cookie data. */
interface CookieProfileListing {
  profiles: { dir: string; name: string; loggedInTo: string[] }[];
  selected: string | null;
  selectedMissing: boolean;
}

/**
 * Settings → Downloads: the default download quality, and the Chrome profile
 * whose site logins (Reddit, YouTube, ...) downloads use.
 *
 * Pipeline steps are configured per item, not here: the Add popover picks the
 * steps for each add, and the toolbar's Process popover composes pipelines
 * (with savable presets) for anything already in the library. Both remember
 * your last choice on their own.
 */
@Component({
  selector: 'app-downloads-pane',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./panes-shared.scss'],
  styles: [`
    .profile-card { cursor: pointer; }
    .profile-card.selected { border-color: var(--primary-orange); }
    .profile-card:focus-visible { outline: 2px solid var(--primary-orange); outline-offset: 1px; }
    .profile-card input { accent-color: var(--primary-orange); margin: 0; }
  `],
  template: `
    <h2 class="pane-title">Downloads</h2>
    <p class="pane-lede">
      Which jobs run on a video is chosen per add — in the “＋ Add” popover — and per
      selection via the toolbar's “⚡ Process” pipeline. Both remember your last choice.
    </p>

    <div class="pane-section">
      <p class="section-label">Default quality</p>
      <label class="field-label" for="quality">Video quality for new downloads</label>
      <select
        id="quality"
        class="select"
        [value]="defaults.defaults().quality"
        (change)="setQuality($event)">
        @for (option of qualityOptions; track option.value) {
          <option [value]="option.value">{{ option.label }}</option>
        }
      </select>
      <p class="hint">
        Lower qualities download faster. Imported files are never re-encoded —
        whatever you drag in keeps its original quality.
      </p>
    </div>

    <div class="pane-section">
      <p class="section-label">Browser account for downloads</p>
      <p class="hint">
        Sites like Reddit only hand over videos to a logged-in account. Downloads use the
        logins from this Chrome profile, and only this one.
      </p>
      @if (profiles(); as listing) {
        @if (listing.profiles.length === 0) {
          <p class="hint">No Chrome profiles found on this computer. Downloads go out without site logins.</p>
        } @else {
          @if (listing.selectedMissing) {
            <p class="warn">The chosen profile ({{ listing.selected }}) is no longer in Chrome. Pick one below.</p>
          }
          <div role="radiogroup" aria-label="Chrome profile for downloads">
            @for (profile of listing.profiles; track profile.dir) {
              <div
                class="row-card profile-card"
                role="radio"
                tabindex="0"
                [class.selected]="profile.dir === listing.selected"
                [attr.aria-checked]="profile.dir === listing.selected"
                (click)="choose(profile.dir)"
                (keydown.enter)="choose(profile.dir)"
                (keydown.space)="$event.preventDefault(); choose(profile.dir)">
                <input type="radio" name="cookie-profile" tabindex="-1"
                  [checked]="profile.dir === listing.selected" aria-hidden="true" />
                <div class="row-main">
                  <div class="row-name">
                    {{ profile.name }}
                    @if (profile.dir === listing.selected) { <span class="pill accent">In use</span> }
                  </div>
                  <div class="row-desc">
                    @if (profile.loggedInTo.length) {
                      Logged in to {{ profile.loggedInTo.join(', ') }}
                    } @else {
                      Not logged in to any of the sites Briefcase knows
                    }
                  </div>
                </div>
              </div>
            }
          </div>
        }
      } @else if (!error()) {
        <p class="hint">Reading Chrome profiles…</p>
      }
      @if (error(); as message) {
        <p class="warn">{{ message }}</p>
      }
    </div>
  `
})
export class DownloadsPaneComponent {
  defaults = inject(AddDefaultsService);
  private readonly http = inject(HttpClient);
  private readonly base = `${getApiBase()}/downloader`;
  readonly qualityOptions = QUALITY_OPTIONS;
  readonly profiles = signal<CookieProfileListing | null>(null);
  readonly error = signal<string | null>(null);
  private saving = false;

  constructor() {
    this.http.get<CookieProfileListing>(`${this.base}/cookie-profiles`).subscribe({
      next: (listing) => this.profiles.set(listing),
      error: (e: HttpErrorResponse) => this.error.set(this.message(e, 'Could not read the Chrome profiles.')),
    });
  }

  setQuality(event: Event): void {
    const value = (event.target as HTMLSelectElement).value as DownloadQuality;
    this.defaults.update({ quality: value });
  }

  choose(dir: string): void {
    if (this.saving || this.profiles()?.selected === dir) return;
    this.saving = true;
    this.error.set(null);
    this.http.post<CookieProfileListing>(`${this.base}/cookie-profile`, { dir }).subscribe({
      next: (listing) => { this.profiles.set(listing); this.saving = false; },
      error: (e: HttpErrorResponse) => {
        this.error.set(this.message(e, 'The profile was not saved.'));
        this.saving = false;
      },
    });
  }

  private message(e: HttpErrorResponse, fallback: string): string {
    const body = e.error as { message?: unknown } | null;
    return typeof body?.message === 'string' ? body.message : fallback;
  }
}
