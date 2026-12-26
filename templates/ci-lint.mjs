#!/usr/bin/env node
// qa-gate CI pre-flight linter - deterministic, zero-dependency, offline (<1s).
//
// Copy this file to `scripts/ci-lint.mjs` in your repo and register an area in
// qa.config.json (human-owned):
//
//   "ci": {
//     "paths": [".github/workflows/**", ".npmrc", "pnpm-workspace.yaml"],
//     "verify": "node scripts/ci-lint.mjs"
//   }
//
// `node .qa/qa.mjs check --run` then runs it whenever CI config changes, before push.
//
// Checks:
//   CI001  .npmrc/npmrc must not set build-allowlist keys (only-built-dependencies,
//          onlyBuiltDependencies, allowBuilds); keep them in pnpm-workspace.yaml.
//   CI002  pnpm-workspace.yaml: allowBuilds must be a map; onlyBuiltDependencies
//          must be a list.
//   CI003  workflow jobs with `services:` must run on a Linux runner.
//   CI004  jobs running full/api pnpm tests need a prior `pnpm -r build` step.
//   CI005  jobs running full/api pnpm tests need a Postgres service container.
//   CI006  jobs running full/api pnpm tests need a prior `playwright install` step.
//   CI007  warn: DB/Playwright suite scheduled on a windows leg.
//
// Honest limit: cannot emulate service-container networking, Docker, or
// `playwright install --with-deps`. The Linux CI test job stays the proof.
//
// Usage: node scripts/ci-lint.mjs [--root <dir>] [--json] [--help]
// Exit: 0 = no errors (warnings allowed), 1 = errors, 2 = bad CLI usage.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', '.next', '.turbo', 'coverage',
  '.qa', '.cache', 'vendor', 'target',
]);
const MAX_FILES = 20000;

const finding = (code, sev, file, line, msg) => ({ code, sev, file, line: line ?? null, msg });

function stripYamlComment(s) {
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) {
        if (quote === "'" && s[i + 1] === "'") { i++; continue; }
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i);
  }
  return s;
}

function yamlScalar(raw) {
  let v = stripYamlComment(raw).trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    v = v.slice(1, -1);
  }
  return v;
}

function parseFlowList(raw) {
  const v = stripYamlComment(raw).trim();
  if (!v.startsWith('[') || !v.endsWith(']')) return null;
  const inner = v.slice(1, -1).trim();
  if (!inner) return [];
  return inner.split(',').map((s) => yamlScalar(s)).filter(Boolean);
}

// ── .npmrc / npmrc invariant ───────────────────────────────────────────────

export function scanNpmrc(text, file = '.npmrc') {
  const out = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) return;
    const m = /^([A-Za-z0-9_.-]+)(\s*\[\s*\])?\s*=\s*(.*)$/.exec(line);
    if (!m) return;
    const key = m[1].toLowerCase().replace(/[-_]/g, '');
    if (key !== 'onlybuiltdependencies' && key !== 'allowbuilds') return;
    out.push(finding(
      'CI001', 'error', file, i + 1,
      `"${m[1]}" must not be set in ${path.basename(file)}; move the build allowlist to pnpm-workspace.yaml (allowBuilds map or onlyBuiltDependencies list)`,
    ));
  });
  return out;
}

// ── pnpm-workspace.yaml shape ──────────────────────────────────────────────

export function scanWorkspaceYaml(text, file = 'pnpm-workspace.yaml') {
  const out = [];
  const lines = text.split(/\r?\n/);
  const indentOf = (l) => /^(\s*)/.exec(l)[1].length;
  const ignored = (l) => !l.trim() || /^\s*#/.test(l);
  const isListItem = (l) => /^\s*-(?:\s|$)/.test(l);
  const isMapItem = (l) => /^\s*(?:"[^"]+"|'[^']+'|[^\s:#][^:]*?)\s*:/.test(l);
  const top = /^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*:\s*(.*)$/;

  for (let i = 0; i < lines.length; i++) {
    if (ignored(lines[i])) continue;
    const m = top.exec(lines[i]);
    if (!m) continue;
    const key = m[1] ?? m[2] ?? m[3];
    if (key !== 'allowBuilds' && key !== 'onlyBuiltDependencies') continue;
    const rest = stripYamlComment(m[4]).trim();
    const nested = [];
    for (let j = i + 1; j < lines.length; j++) {
      if (ignored(lines[j])) continue;
      if (indentOf(lines[j]) === 0) break;
      nested.push(lines[j]);
    }
    const first = nested[0] ?? null;
    if (key === 'allowBuilds') {
      if (rest) {
        if (/^\[/.test(rest) || /^-(?:\s|$)/.test(rest)) {
          out.push(finding('CI002', 'error', file, i + 1, '"allowBuilds" must be a mapping (package: true|false), not a list'));
        } else if (rest.startsWith('{')) {
          // inline flow mapping is valid
        } else {
          out.push(finding('CI002', 'error', file, i + 1, '"allowBuilds" must be a mapping (package: true|false), not a scalar; e.g. allowBuilds:\\n  esbuild: true'));
        }
      } else if (first && isListItem(first)) {
        out.push(finding('CI002', 'error', file, i + 1, '"allowBuilds" must be a mapping (package: true|false), not a list'));
      } else if (first && !isMapItem(first)) {
        out.push(finding('CI002', 'error', file, i + 1, '"allowBuilds" must be a mapping (package: true|false), not a scalar'));
      }
    } else {
      if (rest) {
        if (rest.startsWith('[')) {
          // inline flow list is valid
        } else if (/^[|>]/.test(rest) || /^[^[{]/.test(rest)) {
          out.push(finding('CI002', 'error', file, i + 1, '"onlyBuiltDependencies" must be a list (e.g. [esbuild] or - esbuild), not a scalar or map'));
        }
      } else if (!first) {
        out.push(finding('CI002', 'error', file, i + 1, '"onlyBuiltDependencies" must be a list (e.g. [esbuild] or - esbuild), not null'));
      } else if (isMapItem(first) && !isListItem(first)) {
        out.push(finding('CI002', 'error', file, i + 1, '"onlyBuiltDependencies" must be a list (- esbuild), not a map'));
      } else if (!isListItem(first)) {
        out.push(finding('CI002', 'error', file, i + 1, '"onlyBuiltDependencies" must be a list (e.g. [esbuild] or - esbuild), not a scalar'));
      }
    }
  }
  return out;
}

// ── workflow YAML subset parser (jobs/runs-on/strategy.matrix/services/steps) ─

const indentOf = (l) => l.search(/\S/);
const isIgnored = (l) => !l.trim() || /^\s*#/.test(l);

function blockAfter(lines, idx, indent) {
  const out = [];
  for (let j = idx + 1; j < lines.length; j++) {
    const e = lines[j];
    const raw = e.raw;
    if (isIgnored(raw)) { out.push(e); continue; }
    if (indentOf(raw) <= indent) break;
    out.push(e);
  }
  return out;
}

function childIndent(block) {
  let min = Infinity;
  for (const e of block) {
    if (isIgnored(e.raw)) continue;
    min = Math.min(min, indentOf(e.raw));
  }
  return min === Infinity ? null : min;
}

function findProp(lines, indent, key) {
  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx].raw;
    if (isIgnored(raw) || indentOf(raw) !== indent) continue;
    const m = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(raw.trim());
    if (m && m[1] === key) return { idx, rest: m[2] };
  }
  return null;
}

function parseMatrix(jobLines, propIndent) {
  const matrix = {};
  const strat = findProp(jobLines, propIndent, 'strategy');
  if (!strat) return matrix;
  const stratBlock = blockAfter(jobLines, strat.idx, propIndent);
  const stratIndent = childIndent(stratBlock);
  if (stratIndent == null) return matrix;
  const matIdx = stratBlock.findIndex((e) => indentOf(e.raw) === stratIndent && /^matrix\s*:/.test(e.raw.trim()));
  if (matIdx < 0) return matrix;
  const matRest = stripYamlComment(stratBlock[matIdx].raw.trim().replace(/^matrix\s*:\s*/, '')).trim();
  if (matRest) return matrix;
  const matBlock = blockAfter(stratBlock, matIdx, stratIndent);
  const keyIndent = childIndent(matBlock);
  if (keyIndent == null) return matrix;
  for (let k = 0; k < matBlock.length; k++) {
    const e = matBlock[k];
    if (isIgnored(e.raw) || indentOf(e.raw) !== keyIndent) continue;
    const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(e.raw.trim());
    if (!m) continue;
    const key = m[1];
    const value = stripYamlComment(m[2]).trim();
    if (key === 'include') {
      for (const le of blockAfter(matBlock, k, keyIndent)) {
        const mm = /^\s*(?:-\s+)?os\s*:\s*(.+)$/.exec(le.raw);
        if (mm) (matrix.os ??= []).push(yamlScalar(mm[1]));
      }
      continue;
    }
    if (key === 'exclude') continue;
    if (value) {
      const flow = parseFlowList(value);
      matrix[key] = flow ?? [yamlScalar(value)];
    } else {
      const vals = [];
      for (const le of blockAfter(matBlock, k, keyIndent)) {
        const mm = /^-\s*(.+)$/.exec(stripYamlComment(le.raw).trim());
        if (mm) vals.push(yamlScalar(mm[1]));
      }
      matrix[key] = vals;
    }
  }
  return matrix;
}

function parseRunsOn(jobLines, propIndent) {
  const prop = findProp(jobLines, propIndent, 'runs-on');
  if (!prop) return '';
  const rest = stripYamlComment(prop.rest).trim();
  if (rest) {
    const flow = parseFlowList(rest);
    if (flow) return flow.join(' ');
    return yamlScalar(rest);
  }
  const labels = [];
  for (const e of blockAfter(jobLines, prop.idx, propIndent)) {
    const mm = /^-\s*(.+)$/.exec(stripYamlComment(e.raw).trim());
    if (mm) labels.push(yamlScalar(mm[1]));
  }
  return labels.join(' ');
}

function parseServices(jobLines, propIndent) {
  const prop = findProp(jobLines, propIndent, 'services');
  if (!prop) return { has: false, postgres: false, names: [] };
  const rest = stripYamlComment(prop.rest).trim();
  const block = blockAfter(jobLines, prop.idx, propIndent);
  const nonIgnored = block.filter((e) => !isIgnored(e.raw));
  if (rest === '{}' || (!rest && nonIgnored.length === 0)) return { has: false, postgres: false, names: [] };
  if (rest) {
    return { has: true, postgres: /postgres/i.test(rest), names: [] };
  }
  const svcIndent = childIndent(block);
  const names = [];
  let postgres = false;
  for (const e of block) {
    if (isIgnored(e.raw)) continue;
    const ind = indentOf(e.raw);
    const trimmed = e.raw.trim();
    if (ind === svcIndent) {
      const m = /^("[^"]+"|'[^']+'|[A-Za-z0-9_.-]+)\s*:/.exec(trimmed);
      if (m) {
        const name = yamlScalar(m[1]);
        names.push(name);
        if (/postgres/i.test(name)) postgres = true;
      }
    }
    const img = /^image\s*:\s*(.+)$/.exec(trimmed);
    if (img && /postgres/i.test(yamlScalar(img[1]))) postgres = true;
  }
  return { has: names.length > 0 || nonIgnored.length > 0, postgres, names };
}

function dedentLines(lines) {
  const kept = lines.filter((l) => l.trim() && !/^\s*#/.test(l));
  if (!kept.length) return [];
  const min = kept.reduce((m, l) => Math.min(m, indentOf(l)), Infinity);
  return kept.map((l) => l.slice(min));
}

function stepFromLines(lines) {
  const nonIgnored = lines.filter((e) => !isIgnored(e.raw));
  const propIndent = childIndent(nonIgnored);
  if (propIndent == null) return { name: '', run: '', uses: '' };
  const nameProp = findProp(lines, propIndent, 'name');
  const usesProp = findProp(lines, propIndent, 'uses');
  const runProp = findProp(lines, propIndent, 'run');
  let run = '';
  if (runProp) {
    const rest = stripYamlComment(runProp.rest).trim();
    if (/^[|>][+-]?\d*$/.test(rest)) {
      const block = blockAfter(lines, runProp.idx, propIndent).map((e) => e.raw);
      run = dedentLines(block).join('\n');
    } else {
      run = yamlScalar(runProp.rest);
    }
  }
  return {
    name: nameProp ? yamlScalar(nameProp.rest) : '',
    uses: usesProp ? yamlScalar(usesProp.rest) : '',
    run,
  };
}

function parseSteps(jobLines, propIndent) {
  const sp = findProp(jobLines, propIndent, 'steps');
  if (!sp) return [];
  const block = blockAfter(jobLines, sp.idx, propIndent);
  const nonIgnored = block.filter((e) => !isIgnored(e.raw));
  if (!nonIgnored.length) return [];
  const itemIndent = Math.min(...nonIgnored.map((e) => indentOf(e.raw)));
  const rawItems = [];
  let cur = null;
  for (const e of block) {
    const raw = e.raw;
    if (isIgnored(raw)) { if (cur) cur.push(e); continue; }
    const ind = indentOf(raw);
    if (ind === itemIndent && /^-(?:\s|$)/.test(raw.trim())) {
      const after = raw.trim().replace(/^-\s?/, '');
      cur = after ? [{ raw: ' '.repeat(itemIndent + 2) + after, i: e.i }] : [];
      rawItems.push(cur);
    } else if (cur) {
      cur.push(e);
    }
  }
  return rawItems.map(stepFromLines);
}

export function parseWorkflow(text) {
  const entries = text.split(/\r?\n/).map((raw, i) => ({ raw, i }));
  let jobsIdx = -1;
  for (let i = 0; i < entries.length; i++) {
    if (/^jobs\s*:\s*(?:#.*)?$/.test(entries[i].raw)) { jobsIdx = i; break; }
  }
  if (jobsIdx < 0) return { hasJobs: false, jobs: [] };
  let end = entries.length;
  for (let i = jobsIdx + 1; i < entries.length; i++) {
    if (!isIgnored(entries[i].raw) && indentOf(entries[i].raw) === 0) { end = i; break; }
  }
  const region = entries.slice(jobsIdx + 1, end);
  let jobIndent = null;
  for (const e of region) {
    if (isIgnored(e.raw)) continue;
    const ind = indentOf(e.raw);
    if (jobIndent == null || ind < jobIndent) jobIndent = ind;
  }
  if (jobIndent == null) return { hasJobs: true, jobs: [] };
  const rawJobs = [];
  let cur = null;
  for (const e of region) {
    const raw = e.raw;
    if (isIgnored(raw)) { if (cur) cur.lines.push(e); continue; }
    const ind = indentOf(raw);
    if (ind === jobIndent) {
      const m = /^("[^"]+"|'[^']+'|[A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(raw.trim());
      if (m) {
        cur = { name: yamlScalar(m[1]), line: e.i + 1, lines: [] };
        rawJobs.push(cur);
        continue;
      }
    }
    if (cur) cur.lines.push(e);
  }
  const jobs = rawJobs.map((job) => {
    const nonIgnored = job.lines.filter((e) => !isIgnored(e.raw));
    const propIndent = childIndent(nonIgnored);
    if (propIndent == null) return { name: job.name, line: job.line, runsOn: '', matrix: {}, services: { has: false, postgres: false, names: [] }, steps: [], commands: [] };
    const matrix = parseMatrix(job.lines, propIndent);
    const steps = parseSteps(job.lines, propIndent);
    const commands = [];
    steps.forEach((st, si) => {
      if (!st.run) return;
      let ctx = '';
      for (const rawLine of st.run.split(/\r?\n/)) {
        let line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        line = line.replace(/\s+#.*$/, '').trim();
        if (!line) continue;
        for (const part of line.split(/\s*(?:&&|\|\||;)\s*/)) {
          let cmd = part.trim().replace(/^\(+/, '').replace(/\)+$/, '').trim();
          if (!cmd) continue;
          const cd = /^cd\s+("([^"]+)"|'([^']+)'|(\S+))$/.exec(cmd);
          if (cd) { ctx = cd[2] ?? cd[3] ?? cd[4] ?? ''; continue; }
          commands.push({ cmd, cwd: ctx, stepIndex: si, stepName: st.name });
        }
      }
    });
    return {
      name: job.name, line: job.line,
      runsOn: parseRunsOn(job.lines, propIndent),
      matrix,
      services: parseServices(job.lines, propIndent),
      steps,
      commands,
    };
  });
  return { hasJobs: true, jobs };
}

// ── command classification ─────────────────────────────────────────────────

function shellWords(s) {
  const words = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(s))) words.push(m[1] ?? m[2] ?? m[3]);
  return words;
}

const isApiPath = (s) => /(?:^|[\\/])api(?:[\\/]|$)/i.test(s)
  || /@[^/\s]+\/api\b/i.test(s)
  || /^api(?:\.\.\.)?$/.test(s);

export function isFullOrApiTest(command, cwdContext = '') {
  const raw = String(command || '').trim().replace(/^\(+/, '').replace(/\)+$/, '').trim();
  if (!raw) return false;
  const tokens = shellWords(raw).map((t) => t.replace(/^\(+/, '').replace(/\)+$/, ''));
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i++;
  if (tokens[i] === 'env') i++;
  const first = tokens[i] ?? '';
  const base = first.split(/[\\/]/).pop();
  const ctx = String(cwdContext || '');
  const isApi = isApiPath(ctx) || isApiPath(raw)
    || /\b(?:apps|packages)[\\/]api\b|@[A-Za-z0-9_-]+\/api\b/i.test(`${ctx} ${raw}`);
  const managers = ['pnpm', 'npm', 'yarn', 'bun'];
  if (!managers.includes(base)) {
    if (!isApi) return false;
    if (['vitest', 'jest', 'mocha'].includes(base)) return true;
    if (base === 'node' && tokens.includes('--test')) return true;
    if (['tsx', 'ts-node'].includes(base) && tokens.some((t) => /test/i.test(t))) return true;
    return false;
  }
  if (base !== 'pnpm') {
    if (!isApi) return false;
    return tokens.some((t) => /^test(?::|$)/.test(t)) || tokens.some((t) => ['vitest', 'jest', 'mocha'].includes(t));
  }
  const filters = [];
  const dirs = [];
  let recursive = false;
  let script = null;
  let execCmd = null;
  let j = i + 1;
  while (j < tokens.length) {
    const t = tokens[j];
    if (t === '--') { j++; continue; }
    if (t === '-r' || t === '--recursive') { recursive = true; j++; continue; }
    if (t === '-w' || t === '--workspace-root' || t === '--if-present' || t === '--silent' || t === '-s'
      || t === '--parallel' || t === '--stream' || t === '--aggregate-output') { j++; continue; }
    if (t === '--workspace-concurrency') { j += 2; continue; }
    if (t === '--filter' || t === '-F') { if (tokens[j + 1]) filters.push(tokens[j + 1]); j += 2; continue; }
    if (t.startsWith('--filter=')) { filters.push(t.slice('--filter='.length)); j++; continue; }
    if (t.startsWith('-F=')) { filters.push(t.slice(3)); j++; continue; }
    if (t === '--dir' || t === '-C' || t === '--prefix') { if (tokens[j + 1]) dirs.push(tokens[j + 1]); j += 2; continue; }
    if (/^--(?:dir|prefix)=/.test(t)) { dirs.push(t.slice(t.indexOf('=') + 1)); j++; continue; }
    if (t.startsWith('-')) { j++; continue; }
    if (t === 'run' || t === 'run-script') {
      let k = j + 1;
      while (k < tokens.length && tokens[k].startsWith('-')) k++;
      script = tokens[k] ?? null;
    } else if (t === 'exec') {
      let k = j + 1;
      while (k < tokens.length && tokens[k].startsWith('-')) k++;
      execCmd = tokens[k] ?? null;
    } else {
      script = t;
      if (['vitest', 'jest', 'mocha'].includes(t)) execCmd = t;
    }
    break;
  }
  const scriptIsTest = !!script && (/^test(?::|$)/.test(script) || script === 't');
  const execIsTest = !!execCmd && ['vitest', 'jest', 'mocha'].includes(execCmd);
  if (!scriptIsTest && !execIsTest) return false;
  const dirIsApi = dirs.some((d) => isApiPath(d));
  const filterIsApi = filters.some((f) => isApiPath(f));
  const filterIsBroad = filters.some((f) => /[*{}]|\.\.\./.test(f));
  if (dirIsApi || filterIsApi || recursive || filterIsBroad) return true;
  if (filters.length > 0) return false; // specific non-api filtered test (infra-free)
  if (dirs.length > 0) return false; // specific non-api --dir test (infra-free)
  return true; // root / full workspace test
}

export function isRecursiveBuild(command) {
  const words = shellWords(String(command || ''));
  const p = words.indexOf('pnpm');
  if (p < 0) return false;
  const args = words.slice(p + 1);
  if (args.some((w) => w === '--filter' || w === '-F' || w === '--dir' || w === '-C' || w === '--prefix'
    || /^--(?:filter|dir|prefix)=/.test(w))) return false;
  const recursive = args.some((w) => w === '-r' || w === '--recursive');
  return recursive && args.includes('build');
}

export function isPlaywrightInstall(command) {
  return /\bplaywright\b[^\n]*\binstall\b(?!-)/.test(String(command || ''));
}

export function expandRunners(template, matrix = {}) {
  if (!template) return [];
  const parts = String(template).split(/(\$\{\{[^}]*\}\})/g);
  let acc = [''];
  for (const p of parts) {
    const m = /^\$\{\{\s*matrix\.([A-Za-z0-9_-]+)\s*\}\}$/.exec(p);
    if (m && Array.isArray(matrix[m[1]]) && matrix[m[1]].length) {
      acc = acc.flatMap((a) => matrix[m[1]].map((v) => a + v));
    } else {
      acc = acc.map((a) => a + p);
    }
  }
  return [...new Set(acc)];
}

function classifyRunner(runner) {
  const s = String(runner).toLowerCase();
  if (/ubuntu|linux/.test(s)) return 'linux';
  if (/windows/.test(s)) return 'windows';
  if (/macos|osx|darwin/.test(s)) return 'macos';
  return 'unknown';
}

const snippet = (s) => {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > 64 ? `${t.slice(0, 61)}...` : t;
};

export function lintWorkflow(text, file = '.github/workflows/ci.yml') {
  const out = [];
  const parsed = parseWorkflow(text);
  if (!parsed.hasJobs) {
    out.push(finding('CI000', 'error', file, 1, 'workflow has no top-level "jobs:" block'));
    return out;
  }
  for (const job of parsed.jobs) {
    const runners = expandRunners(job.runsOn, job.matrix);
    const kinds = runners.map(classifyRunner);
    if (job.services.has && (kinds.length === 0 || kinds.some((k) => k !== 'linux'))) {
      out.push(finding(
        'CI003', 'error', file, job.line,
        `job "${job.name}": services require a Linux runner, but runs-on expands to ${runners.join(', ') || '(unknown)'}`,
      ));
    }
    const firstTest = job.commands.findIndex((c) => isFullOrApiTest(c.cmd, c.cwd));
    if (firstTest < 0) continue;
    const prior = job.commands.slice(0, firstTest);
    const testCmd = job.commands[firstTest].cmd;
    if (!prior.some((c) => isRecursiveBuild(c.cmd))) {
      out.push(finding(
        'CI004', 'error', file, job.line,
        `job "${job.name}": full/api tests (${snippet(testCmd)}) need a prior "pnpm -r build" step so workspace dist/ exists before tests`,
      ));
    }
    if (!job.services.postgres) {
      out.push(finding(
        'CI005', 'error', file, job.line,
        `job "${job.name}": full/api tests need a Postgres service container (services.postgres)`,
      ));
    }
    if (!prior.some((c) => isPlaywrightInstall(c.cmd))) {
      out.push(finding(
        'CI006', 'error', file, job.line,
        `job "${job.name}": full/api tests need a prior "playwright install" step`,
      ));
    }
    if (kinds.includes('windows')) {
      const win = runners.filter((r) => classifyRunner(r) === 'windows').join(', ');
      out.push(finding(
        'CI007', 'warn', file, job.line,
        `job "${job.name}": DB/Playwright suite is scheduled on a windows leg (${win}); run it on ubuntu (windows runners cannot host service containers)`,
      ));
    }
  }
  return out;
}

// ── repo scan + CLI ────────────────────────────────────────────────────────

function discover(root) {
  const out = { workflows: [], npmrc: [], workspaces: [] };
  let seen = 0;
  const visit = (dir, depth) => {
    if (depth > 10 || seen > MAX_FILES) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of ents) {
      const abs = path.join(dir, ent.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) visit(abs, depth + 1);
        continue;
      }
      if (!ent.isFile()) continue;
      seen++;
      if (ent.name === '.npmrc' || ent.name === 'npmrc') out.npmrc.push(rel);
      else if (ent.name === 'pnpm-workspace.yaml' || ent.name === 'pnpm-workspace.yml') out.workspaces.push(rel);
      else if (rel.startsWith('.github/workflows/') && /\.ya?ml$/i.test(ent.name)) out.workflows.push(rel);
    }
  };
  visit(root, 0);
  return out;
}

export function lintCi(root = process.cwd()) {
  const absRoot = path.resolve(root);
  const files = discover(absRoot);
  const findings = [];
  const read = (rel) => {
    try { return fs.readFileSync(path.join(absRoot, rel), 'utf8'); } catch (e) {
      findings.push(finding('CI000', 'error', rel, null, `cannot read: ${e.message}`));
      return null;
    }
  };
  for (const rel of files.npmrc) { const t = read(rel); if (t != null) findings.push(...scanNpmrc(t, rel)); }
  for (const rel of files.workspaces) { const t = read(rel); if (t != null) findings.push(...scanWorkspaceYaml(t, rel)); }
  for (const rel of files.workflows) { const t = read(rel); if (t != null) findings.push(...lintWorkflow(t, rel)); }
  findings.sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0)
    || a.code.localeCompare(b.code) || a.msg.localeCompare(b.msg));
  const errors = findings.filter((f) => f.sev === 'error').length;
  const warnings = findings.length - errors;
  return {
    ok: errors === 0,
    errors,
    warnings,
    findings,
    counts: { workflows: files.workflows.length, npmrc: files.npmrc.length, workspaces: files.workspaces.length },
  };
}

export function formatCiResult(res, { json = false } = {}) {
  if (json) return JSON.stringify(res, null, 2);
  const lines = res.findings.map((f) => `${f.sev === 'error' ? 'FAIL' : 'WARN'} ${f.code} ${f.file}${f.line ? `:${f.line}` : ''} ${f.msg}`);
  const c = res.counts;
  const status = res.errors ? `${res.errors} error(s), ${res.warnings} warning(s)` : res.warnings ? `0 errors, ${res.warnings} warning(s)` : 'OK';
  lines.push(`ci-lint: ${status} - ${c.workflows} workflow(s), ${c.npmrc} .npmrc, ${c.workspaces} pnpm-workspace.yaml`);
  return lines.join('\n');
}

const HELP = `ci-lint - qa-gate CI pre-flight linter (offline, deterministic)
Usage: node scripts/ci-lint.mjs [--root <dir>] [--json]
Scans .npmrc/npmrc, pnpm-workspace.yaml and .github/workflows/*.yml.
Exit 0 = no errors (warnings allowed), 1 = errors, 2 = bad usage.`;

function main(argv) {
  let root = process.cwd();
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') { root = path.resolve(argv[++i] ?? '.'); }
    else if (a === '--json') json = true;
    else if (a === '--help' || a === '-h') { console.log(HELP); return 0; }
    else if (!a.startsWith('-')) root = path.resolve(a);
    else { console.error(`ci-lint: unknown option ${a}`); return 2; }
  }
  const res = lintCi(root);
  console.log(formatCiResult(res, { json }));
  return res.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
