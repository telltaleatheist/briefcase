#!/usr/bin/env node
/**
 * electron-builder at the computed version (scripts/app-version.js), never
 * publishing: releases go out through scripts/publish-update.js, to wherever
 * the catalog says. Arguments pass through:
 *
 *   node scripts/run-builder.js --mac --arm64
 *   node scripts/run-builder.js --win --x64
 *
 * BRIEFCASE_RELEASE=1 makes the Mac build refuse to finish un-notarized
 * (scripts/notarize.js): a release DMG must be signed and notarized for the
 * updater to install it.
 */
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { computeVersion } = require('./app-version');

const ROOT = path.resolve(__dirname, '..');
const version = computeVersion();
const args = [...process.argv.slice(2), '--publish', 'never', `-c.extraMetadata.version=${version}`];
console.log(`[run-builder] Briefcase ${version}: electron-builder ${args.join(' ')}`);
const bin = path.join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder');
const r = spawnSync(bin, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
process.exit(r.status ?? 1);
