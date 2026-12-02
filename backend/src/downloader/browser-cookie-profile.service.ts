// Briefcase/backend/src/downloader/browser-cookie-profile.service.ts
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as Database from 'better-sqlite3';
import { getBriefcaseConfigDir } from '../bridges/runtime-paths';

/**
 * Which Chrome profile's cookies yt-dlp gets (`--cookies-from-browser chrome:<dir>`).
 *
 * Plain `chrome` lets yt-dlp pick whichever profile wrote cookies last, so with
 * several profiles open a download could go out with a profile that is not
 * logged in to the site (Reddit then answers "Account authentication is
 * required"). Briefcase therefore always names ONE profile: the one chosen in
 * Settings → Downloads, saved in app-config.json. It is never picked per site
 * and never changes on its own; some profiles on this machine must only ever be
 * used when the user picks them.
 */

/**
 * The profile chosen the first time, when nothing is saved yet: Chrome's own
 * first profile (or, without one, the first listed). Saved straight away, so
 * it never changes again unless the user picks another in Settings.
 */
export const FIRST_RUN_PROFILE_DIR = 'Default';

/** app-config.json key holding the chosen profile directory (e.g. "Profile 1"). */
export const COOKIE_PROFILE_CONFIG_KEY = 'chromeCookieProfile';

/**
 * Login cookies by site, for the picker's "logged in to" hint only. Matched by
 * cookie NAME on the site's domain; values are never read.
 */
export const SITE_LOGIN_COOKIES: ReadonlyArray<{ site: string; domains: string[]; cookies: string[] }> = [
  { site: 'Reddit', domains: ['reddit.com'], cookies: ['reddit_session'] },
  { site: 'YouTube', domains: ['youtube.com', 'google.com'], cookies: ['SAPISID', '__Secure-3PSID'] },
  { site: 'Facebook', domains: ['facebook.com'], cookies: ['c_user'] },
  { site: 'Instagram', domains: ['instagram.com'], cookies: ['sessionid'] },
  { site: 'X', domains: ['x.com', 'twitter.com'], cookies: ['auth_token'] },
  { site: 'TikTok', domains: ['tiktok.com'], cookies: ['sessionid'] },
  { site: 'Vimeo', domains: ['vimeo.com'], cookies: ['vimeo'] },
  { site: 'Rumble', domains: ['rumble.com'], cookies: ['u_s'] },
];

export interface BrowserCookiePaths {
  /** Chrome's user-data folder (holds `Local State` and the profile folders); null when unknown. */
  chromeUserDataDir: string | null;
  /** Briefcase's app-config.json. */
  appConfigFile: string;
}

export const BROWSER_COOKIE_PATHS = 'BROWSER_COOKIE_PATHS';

export interface ChromeProfile {
  /** Folder name under Chrome's user-data dir, what yt-dlp takes (e.g. "Profile 1"). */
  dir: string;
  /** Display name from Local State (e.g. "Work"). */
  name: string;
}

export interface ChromeProfileListing {
  profiles: Array<ChromeProfile & { loggedInTo: string[] }>;
  /** The saved profile directory, or null when Chrome has no profiles. */
  selected: string | null;
  /** True when the saved profile no longer exists in Chrome. */
  selectedMissing: boolean;
}

export function defaultChromeUserDataDir(): string | null {
  const home = os.homedir();
  switch (process.platform) {
    case 'darwin':
      return path.join(home, 'Library', 'Application Support', 'Google', 'Chrome');
    case 'win32': {
      const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
      return path.join(local, 'Google', 'Chrome', 'User Data');
    }
    case 'linux':
      return path.join(home, '.config', 'google-chrome');
    default:
      return null;
  }
}

/** Chrome's cookie timestamps are microseconds since 1601-01-01 UTC. */
const CHROME_EPOCH_OFFSET_MICROS = 11644473600000000n;
const HINT_CACHE_MS = 60_000;

@Injectable()
export class BrowserCookieProfileService {
  private readonly logger = new Logger(BrowserCookieProfileService.name);
  private readonly paths: BrowserCookiePaths;
  /** Last value handed to yt-dlp, so the decision is logged when it changes rather than per call. */
  private lastResolved: string | null = null;
  private readonly hintCache = new Map<string, { at: number; sites: string[] }>();

  constructor(@Optional() @Inject(BROWSER_COOKIE_PATHS) paths?: BrowserCookiePaths) {
    this.paths = paths ?? {
      chromeUserDataDir: defaultChromeUserDataDir(),
      appConfigFile: path.join(getBriefcaseConfigDir(), 'app-config.json'),
    };
  }

  /**
   * The `--cookies-from-browser` value for a yt-dlp run. A browser the caller
   * named explicitly (other than 'auto'/'chrome') is passed through; otherwise
   * `chrome:<saved profile>`. Never throws: anything wrong gives plain `chrome`.
   */
  cookiesFromBrowser(requestedBrowser?: string): string {
    const requested = (requestedBrowser || '').trim();
    if (requested && requested !== 'auto' && requested !== 'chrome') {
      return requested;
    }
    let value = 'chrome';
    let why: string;
    try {
      const dir = this.selectedProfileDir();
      if (!dir) {
        why = 'no Chrome profiles found';
      } else if (!this.cookieDbPath(dir)) {
        why = `the chosen Chrome profile "${dir}" no longer exists; choose one in Settings → Downloads`;
        if (this.lastResolved !== `missing:${dir}`) this.logger.warn(`Cookies: ${why}. Using plain "chrome".`);
        this.lastResolved = `missing:${dir}`;
        return value;
      } else {
        value = `chrome:${dir}`;
        why = `Chrome profile "${dir}" (${this.displayName(dir) ?? 'unnamed'}), chosen in Settings → Downloads`;
      }
    } catch (error) {
      this.logger.warn(`Cookies: could not read the chosen Chrome profile (${error instanceof Error ? error.message : String(error)}); using plain "chrome"`);
      this.lastResolved = null;
      return 'chrome';
    }
    if (this.lastResolved !== value) {
      this.logger.log(`Cookies: --cookies-from-browser ${value} (${why})`);
      this.lastResolved = value;
    }
    return value;
  }

  /**
   * One sentence for a download that failed because the site wanted a login,
   * naming the profile whose logins were sent. Null when there is nothing useful to say.
   */
  loginHelp(): string | null {
    try {
      const dir = this.selectedProfileDir();
      if (!dir) return null;
      if (!this.cookieDbPath(dir)) {
        return `The Chrome profile Briefcase is set to use for site logins ("${dir}") no longer exists, so no logins were sent. Choose a profile in Settings → Downloads.`;
      }
      const name = this.displayName(dir) ?? dir;
      return `Briefcase sent the site logins from the Chrome profile "${name}". Log in to this site in that profile, or choose another profile in Settings → Downloads.`;
    } catch {
      return null;
    }
  }

  /** Chrome profiles (from Local State) that have a cookie database. */
  listProfiles(): ChromeProfile[] {
    const root = this.paths.chromeUserDataDir;
    if (!root) return [];
    const localStatePath = path.join(root, 'Local State');
    if (!fs.existsSync(localStatePath)) return [];
    const localState = JSON.parse(fs.readFileSync(localStatePath, 'utf8'));
    const cache = localState?.profile?.info_cache;
    if (!cache || typeof cache !== 'object') return [];
    return Object.entries(cache as Record<string, any>)
      .filter(([dir]) => this.cookieDbPath(dir) !== null)
      .map(([dir, info]) => ({ dir, name: typeof info?.name === 'string' && info.name.trim() ? info.name.trim() : dir }))
      .sort((a, b) => (a.dir === 'Default' ? -1 : b.dir === 'Default' ? 1 : a.dir.localeCompare(b.dir, undefined, { numeric: true })));
  }

  /** Profiles, the saved choice and, per profile, the sites it is logged in to (cookie names only). */
  listing(): ChromeProfileListing {
    const profiles = this.listProfiles();
    const selected = this.selectedProfileDir();
    return {
      profiles: profiles.map((p) => ({ ...p, loggedInTo: this.loggedInSites(p.dir) })),
      selected,
      selectedMissing: selected !== null && !profiles.some((p) => p.dir === selected),
    };
  }

  /**
   * The saved profile directory. With nothing saved, the first-run choice
   * (FIRST_RUN_PROFILE_DIR, else the first listed) is saved and returned. Null only
   * when Chrome has no profiles at all (nothing is saved then).
   */
  selectedProfileDir(): string | null {
    const saved = this.readConfig()[COOKIE_PROFILE_CONFIG_KEY];
    if (typeof saved === 'string' && saved.trim()) return saved.trim();
    const profiles = this.listProfiles();
    if (profiles.length === 0) return null;
    const first = profiles.find((p) => p.dir === FIRST_RUN_PROFILE_DIR) ?? profiles[0];
    this.writeConfigKey(first.dir);
    this.logger.log(`Cookies: no Chrome profile chosen yet; saved "${first.dir}" ("${first.name}") as the profile for site logins`);
    return first.dir;
  }

  /** Save the user's choice. Throws when the directory is not one of Chrome's profiles. */
  setSelectedProfile(dir: string): string {
    const wanted = typeof dir === 'string' ? dir.trim() : '';
    const profile = this.listProfiles().find((p) => p.dir === wanted);
    if (!profile) throw new Error(`"${wanted}" is not a Chrome profile on this computer.`);
    this.writeConfigKey(profile.dir);
    this.lastResolved = null;
    this.logger.log(`Cookies: Chrome profile for site logins set to "${profile.dir}" ("${profile.name}")`);
    return profile.dir;
  }

  /** Sites (SITE_LOGIN_COOKIES) whose login cookie is present and unexpired in this profile. Never throws. */
  loggedInSites(dir: string): string[] {
    const cached = this.hintCache.get(dir);
    if (cached && Date.now() - cached.at < HINT_CACHE_MS) return cached.sites;
    let sites: string[] = [];
    try {
      sites = this.readLoggedInSites(dir);
      this.hintCache.set(dir, { at: Date.now(), sites });
    } catch (error) {
      this.logger.warn(`Cookies: could not read which sites "${dir}" is logged in to: ${error instanceof Error ? error.message : String(error)}`);
    }
    return sites;
  }

  private readLoggedInSites(dir: string): string[] {
    const db = this.cookieDbPath(dir);
    if (!db) return [];
    // Chrome keeps the database open and locked: read a private copy (with its sidecars).
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'briefcase-cookies-'));
    try {
      const copy = path.join(temp, 'Cookies');
      fs.copyFileSync(db, copy);
      for (const suffix of ['-wal', '-shm', '-journal']) {
        if (fs.existsSync(db + suffix)) fs.copyFileSync(db + suffix, copy + suffix);
      }
      const conn = new Database(copy);
      try {
        const names = [...new Set(SITE_LOGIN_COOKIES.flatMap((s) => s.cookies))];
        const nowChrome = BigInt(Date.now()) * 1000n + CHROME_EPOCH_OFFSET_MICROS;
        const rows = conn
          .prepare(
            `SELECT host_key, name FROM cookies
              WHERE name IN (${names.map(() => '?').join(',')})
                AND (expires_utc = 0 OR expires_utc > ?)`,
          )
          .all(...names, nowChrome) as Array<{ host_key: string; name: string }>;
        return SITE_LOGIN_COOKIES.filter((site) =>
          rows.some((row) => site.cookies.includes(row.name) && site.domains.some((d) => hostMatches(row.host_key, d))),
        ).map((site) => site.site);
      } finally {
        conn.close();
      }
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  private cookieDbPath(dir: string): string | null {
    const root = this.paths.chromeUserDataDir;
    if (!root || !dir || dir.includes('/') || dir.includes('\\') || dir === '..') return null;
    for (const candidate of [path.join(root, dir, 'Network', 'Cookies'), path.join(root, dir, 'Cookies')]) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  }

  private displayName(dir: string): string | null {
    try {
      return this.listProfiles().find((p) => p.dir === dir)?.name ?? null;
    } catch {
      return null;
    }
  }

  private readConfig(): Record<string, unknown> {
    const file = this.paths.appConfigFile;
    if (!fs.existsSync(file)) return {};
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  }

  private writeConfigKey(dir: string): void {
    const file = this.paths.appConfigFile;
    const config = this.readConfig();
    config[COOKIE_PROFILE_CONFIG_KEY] = dir;
    config['lastUpdated'] = new Date().toISOString();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(config, null, 2), 'utf8');
    fs.renameSync(temp, file);
  }
}

/** Cookie host_key (".reddit.com", "www.reddit.com") belongs to the registrable domain. */
function hostMatches(hostKey: string, domain: string): boolean {
  const host = hostKey.replace(/^\./, '').toLowerCase();
  return host === domain || host.endsWith(`.${domain}`);
}
