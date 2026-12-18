// `cms-ssg-build --build-once` only builds once where it can render exactly
// what vite-ssg would: the installed vite-ssg must be the one whose build()
// viteSsgMirror.mjs copies, its CLI options must be ones the copy parses, and
// the packages vite-ssg imports must resolve to the same copies from here.
// Kept apart from index.mjs (which runs on import) so it can be tested.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MIRRORED_VITE_SSG_FINGERPRINT,
  MIRRORED_VITE_SSG_VERSION,
  parseViteSsgArgs,
  viteSsgFingerprint,
} from './viteSsgMirror.mjs';

// The directory of package `name` as Node resolves it from `fromDir`: the
// first node_modules/<name> walking up.
export function findPackageDir(name, fromDir) {
  let dir = fromDir;
  for (;;) {
    const candidate = path.join(dir, 'node_modules', ...name.split('/'));
    if (fs.existsSync(path.join(candidate, 'package.json'))) return fs.realpathSync(candidate);
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

// Packages vite-ssg imports in build() and the render loop. buildOnceChild.mjs
// imports them from its own location; they must be the copies vite-ssg gets.
const VITE_SSG_IMPORTS = ['vite', 'vue', 'jsdom', '@unhead/dom', 'beasties', 'html5parser', 'html-minifier-terser', 'prettier'];

// Whether --build-once can reproduce what vite-ssg would do here. Every "no"
// names its reason; the caller then runs the per-shard path, which is vite-ssg.
export function buildOncePreflight(passthrough, { cwd = process.cwd(), scriptDir = path.dirname(fileURLToPath(import.meta.url)) } = {}) {
  try {
    parseViteSsgArgs(passthrough);
  } catch (err) {
    return { ok: false, reason: `vite-ssg option not supported (${err.message}).` };
  }
  const viteSsgDir = findPackageDir('vite-ssg', cwd);
  if (!viteSsgDir) return { ok: false, reason: 'vite-ssg is not installed in this site.' };
  let version = '?';
  try {
    version = JSON.parse(fs.readFileSync(path.join(viteSsgDir, 'package.json'), 'utf8')).version;
  } catch { /* reported through the fingerprint */ }
  const fingerprint = viteSsgFingerprint(viteSsgDir);
  if (fingerprint !== MIRRORED_VITE_SSG_FINGERPRINT) {
    return {
      ok: false,
      reason: `the installed vite-ssg ${version} is not the build() it copies (vite-ssg ${MIRRORED_VITE_SSG_VERSION}).`,
    };
  }
  for (const name of VITE_SSG_IMPORTS) {
    const theirs = findPackageDir(name, viteSsgDir);
    if (!theirs) continue; // an optional one vite-ssg would not find either
    const ours = findPackageDir(name, scriptDir);
    if (ours !== theirs) {
      return { ok: false, reason: `${name} resolves to ${ours ?? 'nothing'} here but to ${theirs} for vite-ssg.` };
    }
  }
  return { ok: true, viteSsgDir };
}
