import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  BrowserCookieProfileService,
  COOKIE_PROFILE_CONFIG_KEY,
} from './browser-cookie-profile.service';

/** Needs a better-sqlite3 built for this Node (see ranker-migration.spec.ts); only the login hint reads a database. */
let Database: any = null;
try {
  Database = require('better-sqlite3');
  new Database(':memory:').close();
} catch {
  Database = null;
}
const itWithSqlite = Database ? it : it.skip;

/** Chrome time: microseconds since 1601-01-01 UTC. */
const chromeTime = (ms: number) => (BigInt(ms) * 1000n + 11644473600000000n);
const HOUR = 3600_000;

interface FixtureCookie { host: string; name: string; expiresMs?: number | 'session' }

let root: string;
let chromeDir: string;
let configFile: string;

function writeLocalState(profiles: Record<string, string>) {
  const info_cache: Record<string, { name: string }> = {};
  for (const [dir, name] of Object.entries(profiles)) info_cache[dir] = { name };
  fs.mkdirSync(chromeDir, { recursive: true });
  fs.writeFileSync(path.join(chromeDir, 'Local State'), JSON.stringify({ profile: { info_cache } }));
}

function writeCookies(dir: string, cookies: FixtureCookie[] = []) {
  const folder = path.join(chromeDir, dir, 'Network');
  fs.mkdirSync(folder, { recursive: true });
  if (cookies.length === 0) {
    // Only its presence matters (a profile is listed when it has a cookie database).
    fs.writeFileSync(path.join(folder, 'Cookies'), '');
    return;
  }
  const db = new Database(path.join(folder, 'Cookies'));
  db.exec(`CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB,
           expires_utc INTEGER, has_expires INTEGER)`);
  const insert = db.prepare('INSERT INTO cookies VALUES (?, ?, ?, ?, ?, ?)');
  for (const c of cookies) {
    const session = c.expiresMs === 'session';
    const expires = session ? 0n : chromeTime(typeof c.expiresMs === 'number' ? c.expiresMs : Date.now() + 24 * HOUR);
    insert.run(c.host, c.name, '', Buffer.alloc(0), expires, session ? 0 : 1);
  }
  db.close();
}

function service(chromeUserDataDir: string | null = chromeDir) {
  return new BrowserCookieProfileService({ chromeUserDataDir, appConfigFile: configFile });
}

const savedChoice = () => JSON.parse(fs.readFileSync(configFile, 'utf8'))[COOKIE_PROFILE_CONFIG_KEY];

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cookie-profile-spec-'));
  chromeDir = path.join(root, 'Chrome');
  configFile = path.join(root, 'briefcase', 'app-config.json');
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('BrowserCookieProfileService', () => {
  it('lists Chrome profiles that have a cookie database, by display name, Default first', () => {
    writeLocalState({ 'Profile 2': 'Guest', 'Profile 1': 'Work', Default: 'Home', 'Profile 3': 'No cookies' });
    writeCookies('Default');
    writeCookies('Profile 1');
    writeCookies('Profile 2');
    expect(service().listProfiles()).toEqual([
      { dir: 'Default', name: 'Home' },
      { dir: 'Profile 1', name: 'Work' },
      { dir: 'Profile 2', name: 'Guest' },
    ]);
  });

  it('first run picks Chrome\'s Default profile and saves it, keeping other settings', () => {
    writeLocalState({ 'Profile 2': 'Guest', 'Profile 1': 'Work', Default: 'Home' });
    writeCookies('Default');
    writeCookies('Profile 1');
    writeCookies('Profile 2');
    fs.mkdirSync(path.dirname(configFile), { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify({ defaultAI: { provider: 'x', model: 'y' } }));

    expect(service().cookiesFromBrowser()).toBe('chrome:Default');
    expect(savedChoice()).toBe('Default');
    // Other settings are kept.
    expect(JSON.parse(fs.readFileSync(configFile, 'utf8')).defaultAI).toEqual({ provider: 'x', model: 'y' });
  });

  it('first run without a Default profile picks the first listed and saves it', () => {
    writeLocalState({ 'Profile 2': 'Guest', 'Profile 1': 'Work' });
    writeCookies('Profile 1');
    writeCookies('Profile 2');
    expect(service().cookiesFromBrowser('auto')).toBe('chrome:Profile 1');
    expect(savedChoice()).toBe('Profile 1');
  });

  it('a saved choice stays put, whatever Chrome looks like later', () => {
    writeLocalState({ Default: 'Home', 'Profile 1': 'Work', 'Profile 2': 'Guest' });
    writeCookies('Default');
    writeCookies('Profile 1');
    writeCookies('Profile 2');
    fs.mkdirSync(path.dirname(configFile), { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify({ [COOKIE_PROFILE_CONFIG_KEY]: 'Default' }));

    const svc = service();
    expect(svc.cookiesFromBrowser()).toBe('chrome:Default');
    expect(svc.cookiesFromBrowser('chrome')).toBe('chrome:Default');
    expect(savedChoice()).toBe('Default');
  });

  it('setSelectedProfile saves a listed profile and refuses anything else', () => {
    writeLocalState({ Default: 'Home', 'Profile 1': 'Work' });
    writeCookies('Default');
    writeCookies('Profile 1');
    const svc = service();
    svc.setSelectedProfile('Default');
    expect(svc.cookiesFromBrowser()).toBe('chrome:Default');
    expect(() => svc.setSelectedProfile('Profile 9')).toThrow(/not a Chrome profile/);
    expect(() => svc.setSelectedProfile('../etc')).toThrow(/not a Chrome profile/);
    expect(savedChoice()).toBe('Default');
  });

  it('a saved profile that no longer exists gives plain chrome and a login hint', () => {
    writeLocalState({ Default: 'Home' });
    writeCookies('Default');
    fs.mkdirSync(path.dirname(configFile), { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify({ [COOKIE_PROFILE_CONFIG_KEY]: 'Profile 1' }));
    const svc = service();
    expect(svc.cookiesFromBrowser()).toBe('chrome');
    expect(svc.loginHelp()).toMatch(/"Profile 1"\) no longer exists/);
    expect(svc.listing().selectedMissing).toBe(true);
    expect(savedChoice()).toBe('Profile 1');
  });

  it('no Chrome at all gives plain chrome and saves nothing', () => {
    expect(service().cookiesFromBrowser()).toBe('chrome');
    expect(service(null).cookiesFromBrowser()).toBe('chrome');
    expect(fs.existsSync(configFile)).toBe(false);
  });

  it('an unreadable setup never throws: plain chrome', () => {
    writeLocalState({ Default: 'Home' });
    writeCookies('Default');
    fs.mkdirSync(path.dirname(configFile), { recursive: true });
    fs.writeFileSync(configFile, '{ not json');
    expect(service().cookiesFromBrowser()).toBe('chrome');
  });

  it('passes through a browser the caller named explicitly', () => {
    expect(service().cookiesFromBrowser('firefox')).toBe('firefox');
  });

  itWithSqlite('reports which sites each profile is logged in to, by unexpired login cookie names', () => {
    writeLocalState({ Default: 'Home', 'Profile 1': 'Work', 'Profile 2': 'Guest' });
    writeCookies('Default', [
      { host: '.reddit.com', name: 'reddit_session' },
      { host: '.youtube.com', name: 'SAPISID', expiresMs: 'session' },
      { host: '.facebook.com', name: 'c_user', expiresMs: Date.now() - HOUR }, // expired
      { host: '.notreddit.com', name: 'reddit_session' }, // wrong domain
    ]);
    writeCookies('Profile 1', [{ host: 'www.x.com', name: 'auth_token' }]);
    writeCookies('Profile 2', [{ host: '.reddit.com', name: 'loid' }]);
    const listing = service().listing();
    expect(listing.profiles.map((p) => [p.dir, p.loggedInTo])).toEqual([
      ['Default', ['Reddit', 'YouTube']],
      ['Profile 1', ['X']],
      ['Profile 2', []],
    ]);
  });
});
