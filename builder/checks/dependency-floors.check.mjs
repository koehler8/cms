// Dependency floors: every copy of a listed package that package-lock.json
// resolves (nested copies included) must be at or above its floor.
// Minimum versions only — never an exact version. A package that is no longer
// installed passes. Each refresh only edits the table below: raise a floor or
// add a line, never lower or remove one.
//
// Run: node builder/checks/dependency-floors.check.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// package -> [floor, reason, week]
export const FLOORS = {
  '@unhead/vue': ['2.1.19', 'in-range update 2.1.17 -> 2.1.19 (runtime dependency, 2.x major held)', '2026-12-07'],
  sharp: ['0.35.6', 'in-range update 0.35.5 -> 0.35.6 (runtime dependency)', '2026-12-07'],
  undici: ['7.30.5', 'in-range update 7.30.2 -> 7.30.5 (runtime dependency, 7.x major held)', '2026-12-07'],
  vite: ['8.4.6', 'in-range update 8.4.3 -> 8.4.6 (peer + devDependency; raised from 8.4.3, set 2026-12-14)', '2026-12-28'],
  vue: ['3.5.48', 'in-range update 3.5.47 -> 3.5.48 (peer + devDependency; raised from 3.5.47, set 2026-12-07)', '2026-12-28'],
  'vue-router': ['5.7.7', 'in-range update 5.7.1 -> 5.7.7 (peer + devDependency; raised from 5.7.1, set 2026-12-14)', '2026-12-28'],
  canvas: ['3.2.5', 'in-range update 3.2.3 -> 3.2.5 (optionalDependency)', '2026-12-14'],
  vitest: ['5.1.2', 'in-range update 5.1.0 -> 5.1.2 (devDependency)', '2026-12-07'],
  '@vitest/coverage-v8': ['5.1.2', 'in-range update 5.1.0 -> 5.1.2 (devDependency)', '2026-12-07'],
  '@vitejs/plugin-vue': ['6.1.2', 'in-range update 6.1.1 -> 6.1.2 (peer + devDependency; raised from 6.1.1, set 2026-12-07)', '2026-12-28'],
  terser: ['5.51.3', 'GHSA-6jpm-p5cq-9q44 (transitive: vite-ssg -> html-minifier-terser)', '2026-12-07'],
  ws: ['8.23.0', 'GHSA-37g9-w4hg-h9qr (transitive, dev tree: happy-dom)', '2026-12-07'],
  ajv: ['8.21.0', 'in-range update 8.20.0 -> 8.21.0 (runtime dependency, lockfile only)', '2026-12-28'],
  pinia: ['4.1.1', 'in-range update 4.1.0 -> 4.1.1 (runtime dependency, lockfile only)', '2026-12-28'],
};

function parse(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(v);
  if (!m) throw new Error(`unparseable version: ${v}`);
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
}

// semver ordering: negative if a < b
export function compare(a, b) {
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn) return -1;
    if (qn) return 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const lockPath = process.env.FLOORS_LOCKFILE || join(root, 'package-lock.json');
const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
const failures = [];

for (const [path, entry] of Object.entries(lock.packages ?? {})) {
  const i = path.lastIndexOf('node_modules/');
  if (i === -1 || !entry.version) continue;
  const name = path.slice(i + 'node_modules/'.length);
  const row = FLOORS[name];
  if (!row) continue;
  if (compare(entry.version, row[0]) < 0) {
    failures.push(`${path} resolves ${entry.version}, below floor ${row[0]} (${row[1]}, ${row[2]})`);
  }
}

if (failures.length) {
  console.error('dependency floors violated:\n  ' + failures.join('\n  '));
  process.exit(1);
}
console.log(`dependency floors ok (${Object.keys(FLOORS).length} listed)`);
