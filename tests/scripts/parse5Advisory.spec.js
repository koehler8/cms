import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// parse5 GHSA-wp8c-jm64-5g84 (denial of service through incorrect low-surrogate
// pairing; vulnerable range >=7.0.0 <8.1.1).
//
// The lockfile holds two parse5 copies: a peer-only one at the root (reached
// through vite-ssg -> jsdom, `parse5 ^8.0.0`) and one nested under @unhead/vue
// (through unhead 2.x, `parse5 ^7.3.0`). The root copy can move to a fixed 8.x
// release; no 7.x release fixes the advisory, so the copy under @unhead/vue is
// declared as an accepted advisory in builder/dependency-holds.json until
// @unhead/vue leaves 2.x.
//
// Everything here is an invariant between the lockfile and the holds file, or
// the scanner's own verdict: no exact resolved version is pinned, so the checks
// keep holding when the lockfile moves on, when the 7.x copy goes away, or when
// the hold is retired together with it.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCANNER = path.join(ROOT, 'builder/scanners/dependencies.mjs');
const GHSA = 'GHSA-wp8c-jm64-5g84';

const readJson = (rel) => JSON.parse(readFileSync(path.join(ROOT, rel), 'utf8'));
const lock = readJson('package-lock.json');
const holds = readJson('builder/dependency-holds.json');

const parse = (v) => {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};
const cmp = (a, b) => {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
};
// The advisory's vulnerable range: >=7.0.0 <8.1.1
const vulnerable = (v) => {
  const p = parse(v);
  return !!p && cmp(p, [7, 0, 0]) >= 0 && cmp(p, [8, 1, 1]) < 0;
};

const parse5Copies = Object.entries(lock.packages)
  .filter(([key, entry]) => /(^|\/)node_modules\/parse5$/.test(key) && entry && entry.version)
  .map(([key, entry]) => ({ key, ...entry }));
const vulnerableCopies = parse5Copies.filter((c) => vulnerable(c.version));

describe('parse5 GHSA-wp8c-jm64-5g84 — lockfile', () => {
  it('has a parse5 copy to reason about (the negative control for every check below)', () => {
    expect(parse5Copies.length).toBeGreaterThan(0);
  });

  it('no parse5 copy outside the 7.x line sits in the advisory\'s vulnerable range', () => {
    const stillVulnerable = vulnerableCopies
      .filter((c) => parse(c.version)[0] !== 7)
      .map((c) => `${c.key} ${c.version}`);
    expect(stillVulnerable).toEqual([]);
  });

  it('every parse5 entry is a complete registry entry whose tarball matches its version', () => {
    for (const c of parse5Copies) {
      expect(c.resolved, c.key).toMatch(new RegExp(`/parse5-${c.version.replace(/\./g, '\\.')}\\.tgz$`));
      expect(c.integrity, c.key).toMatch(/^sha\d+-/);
    }
  });

  it('every dependency a parse5 copy declares resolves in the lockfile, nested or hoisted', () => {
    // Node's lookup: the package's own node_modules, then each enclosing one, then the root.
    const resolves = (from, dep) => {
      let dir = from;
      for (;;) {
        if (lock.packages[`${dir}/node_modules/${dep}`]) return true;
        const i = dir.lastIndexOf('/node_modules/');
        if (i === -1) break;
        dir = dir.slice(0, i);
      }
      return Boolean(lock.packages[`node_modules/${dep}`]);
    };
    const missing = [];
    for (const c of parse5Copies) {
      for (const dep of Object.keys(c.dependencies || {})) {
        if (!resolves(c.key, dep)) missing.push(`${c.key} -> ${dep}`);
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('parse5 GHSA-wp8c-jm64-5g84 — builder/dependency-holds.json', () => {
  it('a copy that must stay in the vulnerable range is accepted by a scope-less parse5 hold with a dated reason', () => {
    if (vulnerableCopies.length === 0) return; // nothing left to accept: the hold is retired with it
    const hold = holds.find((h) => h.package === 'parse5' && Array.isArray(h.acceptedAdvisories) && h.acceptedAdvisories.includes(GHSA));
    expect(hold, `a parse5 hold accepting ${GHSA}`).toBeTruthy();
    // a scope "major" hold accepts no advisories: the scanner rejects the entry
    expect(hold).not.toHaveProperty('scope');
    expect(hold.reason).toMatch(/\b\d{4}-\d{2}-\d{2}\b/);
    expect(hold.reason).toMatch(/unhead/i);
    // the range must cover every vulnerable copy, or the scanner still reports it
    const m = /^(\d+)\.x$/.exec(hold.range);
    expect(m, `hold range ${hold.range} should be N.x`).toBeTruthy();
    for (const c of vulnerableCopies) expect(parse(c.version)[0], c.key).toBe(Number(m[1]));
  });

  it('the @unhead/vue hold no longer claims its 2.x line is patched', () => {
    const hold = holds.find((h) => h.package === '@unhead/vue');
    if (!hold) return; // hold retired once @unhead/vue moves on
    expect(hold.scope).toBe('major');
    expect(hold.range).toBe('2.x');
    expect(hold.reason).not.toMatch(/2\.x line is patched/i);
  });
});

// ------------------------------------------------------- the scanner's verdict

// A stub `npm` on PATH answers `audit` with a report built from THIS lockfile's
// real parse5 copies and `view` with nothing (E404), so the run is hermetic.
const NPM_STUB = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
if (args[0] === 'audit') {
  const text = fs.readFileSync(path.join(__dirname, 'audit.json'), 'utf8');
  process.stdout.write(text);
  process.exit(Object.keys(JSON.parse(text).vulnerabilities || {}).length ? 1 : 0);
}
process.stdout.write(JSON.stringify({ error: { code: 'E404', summary: 'not found' } }));
process.exit(1);
`;

const tmpDirs = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop(), { recursive: true, force: true });
});

function auditFor(copies) {
  if (copies.length === 0) return { auditReportVersion: 2, vulnerabilities: {}, metadata: {} };
  return {
    auditReportVersion: 2,
    vulnerabilities: {
      parse5: {
        name: 'parse5',
        severity: 'high',
        isDirect: false,
        via: [
          {
            source: 1,
            name: 'parse5',
            dependency: 'parse5',
            title: 'parse5: denial of service through incorrect low-surrogate pairing',
            url: `https://github.com/advisories/${GHSA}`,
            severity: 'high',
            cwe: [],
            cvss: { score: 0, vectorString: '' },
            range: '>=7.0.0 <8.1.1',
          },
        ],
        effects: [],
        range: '>=7.0.0 <8.1.1',
        nodes: copies.map((c) => c.key),
        fixAvailable: true,
      },
    },
    metadata: {},
  };
}

function runScanner() {
  const bin = mkdtempSync(path.join(tmpdir(), 'cms-parse5-bin-'));
  tmpDirs.push(bin);
  writeFileSync(path.join(bin, 'npm'), NPM_STUB);
  chmodSync(path.join(bin, 'npm'), 0o755);
  writeFileSync(path.join(bin, 'audit.json'), JSON.stringify(auditFor(vulnerableCopies)));
  const res = spawnSync(process.execPath, [SCANNER], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
  });
  let findings;
  try {
    findings = JSON.parse(res.stdout);
  } catch {
    findings = undefined;
  }
  return { findings, stderr: res.stderr };
}

describe('parse5 GHSA-wp8c-jm64-5g84 — dependencies scanner on this repo', () => {
  it('reports no advisory for the lockfile\'s parse5 copies, no holds-invalid and no blind finding', () => {
    const { findings, stderr } = runScanner();
    expect(Array.isArray(findings), `stdout was not a JSON array. stderr: ${stderr}`).toBe(true);
    expect(findings.filter((f) => `${f.title}\n${f.detail}`.includes(GHSA))).toEqual([]);
    expect(findings.filter((f) => /dependency holds invalid/i.test(f.title))).toEqual([]);
    expect(findings.filter((f) => /dependency scanner blind/i.test(f.title))).toEqual([]);
  });
});
