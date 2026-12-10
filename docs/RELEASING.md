# Releasing Briefcase

How a build of Briefcase reaches the **Update** button in an installed copy. This replaced electron-updater on
2026-12-07.

**Briefcase ships on the Mac.** Windows is wired but not released yet (Owen, 2026-12-07: "lets just worry about
getting the mac going ... configure it so down the line we can easily build for windows and push updates"). Everything
below works for the Mac today; [Adding Windows](#adding-windows) is what's left for the day it ships.

## Deploying a change

After committing a change, on the Mac, in `/Volumes/Callisto/Projects/Briefcase`:

```
npm run deploy
```

That is the whole job (`scripts/deploy.js`). It:

1. refuses uncommitted changes to tracked files, and any branch but main;
2. pushes main if it is ahead of origin;
3. writes the release notes from the commit subjects since the last release, features first; they are what the
   Update dialog shows;
4. builds the signed, notarized DMG, publishes it, promotes it, checks it the way an installed copy sees it, and
   refreshes the /tools download (`release-all.js --promote`). This takes about 10-15 minutes, mostly Apple's notary.

Installed copies then show **Update X** at their next start, or at once from **Check for updates**.

- `npm run deploy -- --dry-run` shows the version and the notes, and does nothing.
- `npm run deploy -- --notes notes.md` uses your own notes (Markdown) instead.
- The version comes from the commits: a `feat:` subject makes the next middle number, anything else the next last
  number (see [The version](#the-version)). Write the subject with that in mind.
- To try a release before anyone is offered it, publish a candidate instead: see
  [The normal release](#the-normal-release-one-command-on-the-mac).

## How an update reaches an installed Briefcase

```
app-updater.json (shipped in the app's resources)
  -> catalog: https://owenmorgan.com/apps/catalog.json   (fallback: crucible repo, catalog/apps.json)
     -> "briefcase": repo briefcase, tag prefix v, file names per OS, its homes
        -> a home (today GitHub: github.com/telltaleatheist/briefcase): the newest PROMOTED release
           -> this machine's file + SHA256SUMS
```

- **The updater** is `@owen/app-updater`, the library every Electron app of Owen's shares
  (github.com/telltaleatheist/app-updater, vendored as `vendor/owen-app-updater-<v>.tgz`; BookForge's sibling owns
  and releases it). Briefcase wires it in `electron/update/app-self-update.ts`. The title-bar button is
  `frontend-v3/src/app/shell/toolbar/app-update-chip.component.ts`, over `services/app-update.service.ts`.
- **The catalog** is owned by crucible pc 1 (source: `catalog/apps.json` in the crucible repo). It changes only when
  Briefcase's release repo, file names or homes change; a release does not touch it.
- **Where releases live is the catalog's, not this repo's** (Owen, 2026-12-07: "i want this to be a configuration,
  not hardcoded"). `scripts/publish-update.js` hands release-app the catalog address and `briefcase`, and it
  publishes to every home the catalog gives Briefcase. Moving off GitHub is a catalog edit; installed copies follow at
  their next check.
- **The release repo** is `telltaleatheist/briefcase` itself, which is public (Owen chose this on 2026-12-07). Its
  `binaries-v1` prerelease (yt-dlp zips) doesn't match the `v` prefix, so the updater never looks at it.
- **A release is offered only once it is promoted.** Each release is first published as a *candidate*, a GitHub
  prerelease the updater cannot see. Promoting it clears the prerelease flag.
- **Checks:** every start checks once, and **Check for updates** in the title bar checks on demand. Nothing checks on
  a timer (Owen: "i dont want to hit the server constantly"). Only the main window checks; Scout's popout windows
  and a LAN browser have no button.
- **Every file is checked.** The release's `SHA256SUMS` lists each installer, and the app refuses a download that
  does not match it.
- **Nothing installs on its own.** Pressing **Update X** shows the notes (and warns if the queue is running), then
  downloads, closes Briefcase, installs and reopens it. On Windows the new Setup runs silently behind a small
  "Updating Briefcase … it will reopen by itself" window. On the Mac the new `.app` replaces the old one (the old one
  is put back if that fails), with a notification. A failed install starts the old copy again. The next start says
  how it went.
- **The helper that runs is the *installed* copy's.** A copy still on electron-updater (1.0.2 and older) never sees
  the button. Install the first release that has it (2.0.0) by hand, once per machine.

## The version

`version = <major>.<features>.<fixes>`, counted from git by @owen/app-updater's `app-version`
(`scripts/app-version.js`) and stamped into the build through `scripts/run-builder.js` as `extraMetadata.version`.
Nobody edits the numbers by hand (Owen, 2026-12-07: "they should be updated automatically based on whether its a
feature or a bug fix").

- package.json's `"version"` is always `"<major>.0.0"`. It changes only when Owen says to iterate, and the commit
  that sets it is `<major>.0.0`. Briefcase went to 2.0.0 with the new updater, as every app of Owen's did.
- After that commit, a subject starting `feat:` or `feat(<area>):` raises the middle number and resets the last to 0.
  Any other commit raises the last. A feature is something a person can now do that they couldn't before; when in
  doubt, it is a fix.
- **Build every platform of one release from the same pushed commit.** A version names one commit.
- **Push before building.** `release-all.js` refuses a checkout that has changes, and builds `origin/main`.
- `npm run app:version` prints the version a checkout builds. It refuses a shallow clone, a missing git, or a
  `"version"` that is not N.0.0.

## The normal release: one command on the Mac

1. Commit and push.
2. Write release notes (optional, Markdown). They are shown in the app's Update dialog.
3. On the Mac, in `/Volumes/Callisto/Projects/Briefcase`:

   ```
   node scripts/release-all.js --notes ~/notes.md           # publishes a candidate
   ```

   It fast-forwards to `origin/main`, refreshes dependencies, and refuses to go on if that changed a tracked file.
   Then it builds the Mac DMG (signing and notarization take about 10-15 minutes) and uploads it to `v<version>` as a
   candidate.
4. **Try the candidate.** Install it from the release page, or keep it for the update test below.
5. **Promote it**, then check it, then refresh the download page's stable-named copies:

   ```
   node scripts/publish-update.js --promote-only
   node scripts/check-update.js             # what an installed Briefcase will see; --download also fetches it
   node scripts/publish-app.js --mac
   ```

`release-all.js --promote` does steps 3 and 5 in one go.

## Signing the Mac app

The updater installs only a **signed, notarized** DMG whose app reports the release's version.
`npm run package:mac:signed` sets `BRIEFCASE_RELEASE=1`, so `scripts/notarize.js` fails the build instead of
skipping notarization.

| what | where it lives |
|---|---|
| Developer ID Application identity (team N7V7AT6CZ9) | the Mac's login keychain; electron-builder finds it |
| the Apple ID's app-specific password | login keychain item `BOOKFORGE_NOTARIZE_ASP` (shared with BookForge) |
| `APPLE_ID`, `APPLE_TEAM_ID` | `scripts/sign-env.sh` (git-ignored) |

The keychain's password wins over any `APPLE_APP_SPECIFIC_PASSWORD` left in `sign-env.sh`. An explicit environment
variable still wins over both.

**When notarization fails with 401** ("Invalid credentials", or "Error: HTT… not valid JSON", which hides a 401),
Apple no longer accepts the password. Apple revokes every app-specific password when the Apple ID password changes,
as it did on 2026-12-07.

1. Make a new one at appleid.apple.com > Sign-In and Security > App-Specific Passwords.
2. Store it: `security add-generic-password -a <apple-id> -s BOOKFORGE_NOTARIZE_ASP -U -w <new password>`
3. BookForge reads the same item. If its build keychain exists, rerun its `packaging/setup-build-keychain.sh` too.

Signing reads the login keychain, so build at the Mac (or from a Claude session in Owen's login session). Over ssh
the login keychain is locked.

## Adding Windows

The pieces are in place; nothing has been built or tested on Windows yet.

- **Build on the PC.** The backend ships its native modules (better-sqlite3), so a Windows build made on the Mac
  would carry the Mac's binaries. `node scripts/release-all.js --win` also runs `scripts/build-win.js` on the PC over
  ssh: that fast-forwards the PC's checkout to the same commit, runs `npm install`, builds, and copies the Setup back
  to the Mac, which publishes it to the same `v<version>`. `--win-only` builds only Windows. The PC is the ssh alias
  `pc` with its checkout at `C:/Users/tellt/Projects/briefcase` (`BRIEFCASE_WIN_HOST`, `BRIEFCASE_WIN_DIR`).
- **Add the file to the catalog.** Briefcase's catalog entry lists only `mac-arm64` today. Ask crucible pc 1 (it
  owns the catalog) to add `"windows": "Briefcase-Setup-v{version}.exe"` to the `briefcase` entry and publish it.
- **Then check both:** `node scripts/check-update.js --win`, and `node scripts/publish-app.js --win` for the download
  page.
- **Test the folder.** Install release N into a non-default folder, update through the button, and check that N+1
  lands in that same folder (not a second copy in the default place) and that the shortcuts still open it.

The installer itself:

- It is an assisted NSIS installer (`allowToChangeInstallationDirectory`, `assets/installer.nsh`). An update runs
  the new Setup silently, in the same scope as the installed copy (`/currentuser` or `/allusers`).
- It is not code-signed, so SmartScreen may warn on the first run of a downloaded Setup. An update installed by the
  app is not affected, because the helper runs the Setup itself.

## Testing an update

The button can only be tested from a version that has it:

1. Install release N by hand and run it.
2. Commit anything, push, release N+1 and promote it.
3. In the running N, press **Check for updates**, then the pulsing **Update N+1**. Briefcase should close and reopen
   on N+1, with a notification saying it was updated.

Where to look when it does not work:

| what | where |
|---|---|
| the updater's log, the helper's lines included | `<userData>/updates/update.log` (Mac `~/Library/Application Support/Briefcase/updates`, Windows `%APPDATA%\Briefcase\updates`) |
| what the helper reported | `<userData>/updates/result.json` (removed once the next start has read it) |
| the app's own log | lines starting `[app-update]` |
| a settings override (other catalog addresses, for a test) | `<userData>/updates/app-updater.json` |

A copy that cannot update itself says why instead of installing. A development run is one. So is a Mac copy run
from its disk image or from a translocated path: move it to Applications and open it from there.

## Taking a release back

Mark it a prerelease again (`gh release edit v<version> --repo telltaleatheist/briefcase --prerelease`). The updater
then stops offering it. Copies that already updated stay where they are, because the updater only moves forward. To
fix a bad release, release a newer one.

## Updating yt-dlp (no app release needed)

YouTube breaks old yt-dlp versions regularly. Briefcase installs yt-dlp as a component listed in the `binaries-v1`
release's `manifest.json`, and about 30 seconds after every start it compares its installed copy with that manifest and
installs a newer one in the background (`ComponentManagerService.refreshOutdated`). To ship a new yt-dlp:

```bash
npm run binaries:ytdlp                 # the latest yt-dlp, Mac (add --win for Windows, --dry-run to only check)
git add assets/manifest.json && git commit -m "chore(binaries): yt-dlp <version>" && git push
```

The script checks yt-dlp's own SHA2-256SUMS, runs the binary once, uploads it under a versioned name and points the
manifest at it. Each copy installs it into its own folder (`components/yt-dlp@<sha>`), so a download running on the
old one finishes on the old one; the old folder is deleted at the next start.

Downloads try several ways of asking YouTube (`backend/src/downloader/youtube-attempts.ts`: yt-dlp's own client, the
same signed in with the Chrome profile from Settings → Downloads, then the mweb, android and web_safari clients) and
stop early on failures no other way changes (a removed video, a rate limit). After updating yt-dlp, re-check which
clients work and reorder that list if they changed.

## Files

| file | does |
|---|---|
| `app-updater.json` | the app's catalog key and the catalog addresses, shipped in resources |
| `scripts/app-version.js` | the version, `<major>.<features>.<fixes>`, from the commits |
| `scripts/run-builder.js` | electron-builder at that version, never publishing |
| `scripts/deploy.js` | `npm run deploy`: push, notes, then release-all `--promote` |
| `scripts/release-all.js` | a release, from the Mac (`--win` adds the PC's Windows build) |
| `scripts/build-win.js` | the Windows build, on the PC, at a given commit |
| `scripts/publish-update.js` | upload one platform's installer to `v<version>`; `--promote-only` |
| `scripts/check-update.js` | the live release as an installed Briefcase sees it |
| `scripts/notarize.js` | the afterSign hook: notarize and staple |
| `scripts/update-ytdlp.js` | `npm run binaries:ytdlp`: publish a newer yt-dlp; every copy installs it at its next start |
| `scripts/publish-app.js` | a different thing: stable-named copies for the /tools download page, on a promoted release |
