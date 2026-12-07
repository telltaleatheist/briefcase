#!/usr/bin/env node
/**
 * The build version, counted from git by @owen/app-updater's app-version, the
 * same for every app of Owen's (its README, §Versions):
 *
 *   version = <major>.<features>.<fixes>
 *
 * package.json's "version" is always "<major>.0.0" and changes only when Owen
 * says to iterate; the commit that sets it is <major>.0.0. After it, a commit
 * whose subject starts "feat:" or "feat(<area>):" raises the middle number and
 * resets the last; any other commit raises the last. Nobody edits the numbers
 * by hand (Owen, 2026-12-07: "they should be updated automatically based on
 * whether its a feature or a bug fix"). A version names one commit, so build
 * every platform of a release from the same pushed commit.
 *
 * It refuses, by name, a shallow clone, a missing git, or a "version" that is
 * not N.0.0. scripts/run-builder.js hands it to electron-builder as
 * extraMetadata.version, so app.getVersion() in the packaged app returns it.
 */
const path = require('node:path');
// An ES module; Node 20.19+ loads it with require.
const { appVersion } = require('@owen/app-updater/app-version');

const ROOT = path.resolve(__dirname, '..');

function computeVersion() {
  return appVersion(ROOT).version;
}

module.exports = { computeVersion };

// `node scripts/app-version.js` prints the version this checkout builds.
if (require.main === module) {
  process.stdout.write(computeVersion() + '\n');
}
