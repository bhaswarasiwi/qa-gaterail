import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as qa from '../engine/qa.mjs';

const kitRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (cwd, rel, text) => { fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true }); fs.writeFileSync(path.join(cwd, rel), text); };
const codes = (r) => r.findings.map((f) => f.code);

function mkProject(cfg = baseCfg()) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-verdict-'));
  sh(cwd, 'init', '-q', '-b', 'main');
  sh(cwd, 'config', 'user.email', 't@t');
  sh(cwd, 'config', 'user.name', 't');
  put(cwd, 'package.json', JSON.stringify({ name: 'x', scripts: { test: 'node -e "process.exit(0)"' } }, null, 2));
  if (cfg) put(cwd, 'qa.config.json', JSON.stringify(cfg, null, 2));
  sh(cwd, 'add', '-A');
  sh(cwd, 'commit', '-q', '-m', 'base');
  sh(cwd, 'checkout', '-q', '-b', 'feat');
  return cwd;
}

function baseCfg(extra = {}) {
  return {
    version: 1,
    areas: {
      app: { paths: ['src/**'], profile: 'app' },
      docs: { paths: ['docs/**', '**/*.md'] },
    },
    profiles: { app: { commands: { test: 'npm test --silent' } } },
    ...extra,
  };
}

function readLedger(cwd) {
  return fs.readFileSync(path.join(cwd, '.qa/run/ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
}

// ───────── explicit verdict states ─────────

test('VERDICT-01: PASS, PASS_STATIC_ONLY, FAIL are explicit; ran and ledger carry the verdict', async () => {
  const cwd = mkProject();
  put(cwd, 'src/a.ts', 'export const a = 1;\n');

  const staticOnly = await qa.runCheck({ cwd, mode: 'worktree' });
  assert.equal(staticOnly.verdict, 'PASS_STATIC_ONLY');
  assert.equal(staticOnly.verdictReason, '--run not used');
  assert.equal(staticOnly.errors, 0);
  assert.deepEqual(staticOnly.ran, []);
  const staticOut = qa.formatCheck(staticOnly, qa.loadConfig(cwd).cfg, { format: 'agent' });
  assert.ok(staticOut.startsWith('qa-gate: PASS_STATIC_ONLY errors=0 warnings=0'), staticOut);
  assert.ok(staticOut.includes('not verified: --run not used'), staticOut);

  const pass = await qa.runCheck({ cwd, mode: 'worktree', run: true, runner: () => ({ code: 0, output: 'ok' }) });
  assert.equal(pass.verdict, 'PASS');
  assert.equal(pass.verdictReason, null);
  assert.equal(pass.ran.length, 1);
  assert.equal(pass.ran[0].profile, 'app');
  assert.equal(pass.ran[0].key, 'test');
  assert.equal(pass.ran[0].code, 0);
  assert.equal(pass.ran[0].attempts, undefined, 'single attempt keeps the old ran shape');
  const report = qa.formatReport(pass, qa.loadConfig(cwd).cfg);
  const reportLines = report.split('\n');
  assert.equal(reportLines.at(-2), 'ran: app.test=0');
  assert.match(reportLines.at(-1), /^qa-gate: PASS errors=0 warnings=0 ran=1 areas=app files=1$/);
  const entry = readLedger(cwd).at(-1);
  assert.equal(entry.verdict, 'PASS');
  assert.equal(entry.decision, 'pass');
  assert.equal(entry.ran[0].key, 'test');
  const passOut = qa.formatCheck(pass, qa.loadConfig(cwd).cfg, { format: 'agent' });
  assert.ok(passOut.startsWith('qa-gate: PASS errors=0 warnings=0 ran=1'), passOut);

  const fail = await qa.runCheck({ cwd, mode: 'worktree', run: true, runner: () => ({ code: 1, output: 'boom' }) });
  assert.equal(fail.verdict, 'FAIL');
  assert.equal(fail.errors, 1);
  assert.ok(codes(fail).includes('X001'));
  const failOut = qa.formatCheck(fail, qa.loadConfig(cwd).cfg, { format: 'agent' });
  assert.ok(failOut.startsWith('qa-gate: FAIL errors=1 warnings=0 ran=1'), failOut);
  assert.ok(failOut.includes('details: .qa/run/last-check.txt'), failOut);
  assert.equal(readLedger(cwd).at(-1).decision, 'fail');
});

test('VERDICT-02: manual target emits C006 and UNVERIFIED, never plain PASS', async () => {
  const cfg = {
    version: 1,
    context: { targets: { phone: { kind: 'mobile' } } },
    areas: { mobile: { paths: ['apps/mobile/**'], profile: 'm', target: 'phone' } },
    profiles: { m: { commands: { test: 'echo ok' } } },
  };
  const cwd = mkProject(cfg);
  put(cwd, 'apps/mobile/App.tsx', 'export const App = () => null;\n');
  const r = await qa.runCheck({ cwd, mode: 'worktree', run: true, runner: () => ({ code: 0, output: '' }) });
  assert.equal(r.errors, 0);
  assert.equal(codes(r).filter((c) => c === 'C006').length, 1);
  assert.equal(r.verdict, 'UNVERIFIED');
  assert.match(r.verdictReason, /manual verification required: phone/);
  const out = qa.formatCheck(r, qa.loadConfig(cwd).cfg, { format: 'agent' });
  assert.ok(out.startsWith('qa-gate: UNVERIFIED errors=0 warnings=1 ran=1'), out);
  assert.ok(out.includes('not verified: manual verification required: phone'), out);
  assert.ok(!/^qa-gate: PASS /m.test(out), out);
});

test('VERDICT-03: CLI check --json exposes verdict; static-only exits 0 and writes a fresh artifact', () => {
  const cwd = mkProject();
  put(cwd, 'src/a.ts', 'export const a = 1;\n');
  const jr = spawnSync(process.execPath, [path.join(kitRoot, 'engine/qa.mjs'), 'check', '--cwd', cwd, '--json'], { encoding: 'utf8' });
  assert.equal(jr.status, 0, jr.stderr);
  const j = JSON.parse(jr.stdout);
  assert.equal(j.verdict, 'PASS_STATIC_ONLY');
  assert.equal(j.verdictReason, '--run not used');
  const ar = spawnSync(process.execPath, [path.join(kitRoot, 'engine/qa.mjs'), 'check', '--cwd', cwd], { encoding: 'utf8' });
  assert.equal(ar.status, 0, ar.stderr);
  assert.ok(ar.stdout.startsWith('qa-gate: PASS_STATIC_ONLY'), ar.stdout);
  assert.ok(fs.existsSync(path.join(cwd, '.qa/run/last-check.txt')));
});

// ───────── conditional C002 ─────────

test('C002-COND: docs-only and staticOnly profiles skip C002; active code profile without commands keeps C002 (CI error)', async () => {
  // Docs-only change: no active profile, no commands to run → static gates only, no C002.
  const cwd = mkProject();
  put(cwd, 'docs/guide.md', '# Guide\n');
  const docsRes = await qa.runCheck({ cwd, mode: 'worktree', run: true, runner: () => { throw new Error('no command should run for docs-only'); } });
  assert.ok(!codes(docsRes).includes('C002'), codes(docsRes).join(','));
  assert.equal(docsRes.verdict, 'PASS_STATIC_ONLY');
  assert.ok(docsRes.notes.some((n) => n.includes('no active profile')), docsRes.notes.join('|'));

  // Explicit staticOnly profile: opt-out acknowledged in notes, no C002.
  const c2 = mkProject(baseCfg({ profiles: { app: { commands: {}, staticOnly: true } } }));
  put(c2, 'src/a.ts', 'export const a = 1;\n');
  const st = await qa.runCheck({ cwd: c2, mode: 'worktree', run: true });
  assert.ok(!codes(st).includes('C002'), codes(st).join(','));
  assert.equal(st.verdict, 'PASS_STATIC_ONLY');
  assert.ok(st.notes.some((n) => n.includes('staticOnly')), st.notes.join('|'));

  // Mapped profile without commands and without staticOnly: guard stays (warn local, error CI).
  const c3 = mkProject(baseCfg({ profiles: { app: { commands: {} } } }));
  put(c3, 'src/a.ts', 'export const a = 1;\n');
  const local = await qa.runCheck({ cwd: c3, mode: 'worktree', run: true });
  assert.equal(local.findings.find((f) => f.code === 'C002')?.sev, 'warn');
  assert.equal(local.verdict, 'PASS_STATIC_ONLY');
  sh(c3, 'add', '-A');
  sh(c3, 'commit', '-q', '-m', 'change');
  const ci = await qa.runCheck({ cwd: c3, mode: 'ci', base: 'main', run: true });
  assert.equal(ci.findings.find((f) => f.code === 'C002')?.sev, 'error');
  assert.equal(ci.verdict, 'FAIL');

  // Project with no profiles at all (static gates only): never blocked by C002, local or CI.
  const c4 = mkProject({ version: 1, areas: { app: { paths: ['src/**'] } } });
  put(c4, 'src/a.ts', 'export const a = 1;\n');
  const noProf = await qa.runCheck({ cwd: c4, mode: 'worktree', run: true });
  assert.ok(!codes(noProf).includes('C002'), codes(noProf).join(','));
  assert.equal(noProf.verdict, 'PASS_STATIC_ONLY');
  assert.ok(noProf.notes.some((n) => n.includes('no active profile')), noProf.notes.join('|'));
  sh(c4, 'add', '-A');
  sh(c4, 'commit', '-q', '-m', 'static only change');
  const noProfCi = await qa.runCheck({ cwd: c4, mode: 'ci', base: 'main', run: true });
  assert.ok(!codes(noProfCi).includes('C002'), codes(noProfCi).join(','));
  assert.equal(noProfCi.errors, 0);

  const errs = qa.validateConfig(qa.mergeConfig({ version: 1, profiles: { app: { staticOnly: 'yes' } } }));
  assert.ok(errs.some((e) => e.includes('staticOnly must be a boolean')), errs.join('|'));
});

// ───────── flaky rerun protocol ─────────

test('FLAKY-01: consistent rerun pass is classified FLAKY (warning, never silent PASS) with evidence', async () => {
  const cwd = mkProject(baseCfg({ flakes: { rerun: 2 } }));
  put(cwd, 'src/a.ts', 'export const a = 1;\n');
  let calls = 0;
  const runner = () => { calls++; return calls === 1 ? { code: 1, output: 'flaky failure' } : { code: 0, output: 'ok' }; };
  const r = await qa.runCheck({ cwd, mode: 'worktree', run: true, runner });
  assert.equal(calls, 3);
  assert.equal(r.errors, 0);
  assert.equal(r.verdict, 'FLAKY');
  assert.equal(r.warnings, 1);
  assert.equal(r.findings.find((f) => f.code === 'X002')?.sev, 'warn');
  assert.equal(r.flaky.length, 1);
  assert.deepEqual(r.flaky[0].codes, [1, 0, 0]);
  assert.equal(r.flaky[0].attempts, 3);
  assert.equal(r.ran.length, 1);
  assert.equal(r.ran[0].code, 0);
  assert.equal(r.ran[0].flaky, true);
  assert.equal(r.ran[0].attempts, 3);
  assert.match(r.verdictReason, /passed only on rerun: app\.test/);
  assert.ok(fs.existsSync(path.join(cwd, r.flaky[0].log)), r.flaky[0].log);
  const out = qa.formatCheck(r, qa.loadConfig(cwd).cfg, { format: 'agent' });
  assert.ok(out.startsWith('qa-gate: FLAKY errors=0 warnings=1 ran=1'), out);
  assert.ok(out.includes('not verified: passed only on rerun'), out);
  const entry = readLedger(cwd).at(-1);
  assert.equal(entry.verdict, 'FLAKY');
  assert.equal(entry.flaky[0].codes[0], 1);
});

test('FLAKY-02: inconsistent reruns stay X001/FAIL; severity error fails; default rerun=0 never retries', async () => {
  const cwd = mkProject(baseCfg({ flakes: { rerun: 2 } }));
  put(cwd, 'src/a.ts', 'export const a = 1;\n');
  const seq = [1, 0, 1];
  let i = 0;
  const r = await qa.runCheck({ cwd, mode: 'worktree', run: true, runner: () => ({ code: seq[i++], output: 'x' }) });
  assert.equal(i, 3);
  assert.equal(r.verdict, 'FAIL');
  assert.equal(r.errors, 1);
  assert.ok(codes(r).includes('X001') && !codes(r).includes('X002'));
  assert.match(r.findings.find((f) => f.code === 'X001').msg, /after 3 attempts \(exit codes: 1 -> 0 -> 1\)/);
  assert.equal(r.flaky.length, 0);

  const c2 = mkProject(baseCfg({ flakes: { rerun: 1, severity: 'error' } }));
  put(c2, 'src/a.ts', 'export const a = 1;\n');
  let n = 0;
  const r2 = await qa.runCheck({ cwd: c2, mode: 'worktree', run: true, runner: () => (++n === 1 ? { code: 1, output: 'x' } : { code: 0, output: '' }) });
  assert.equal(n, 2);
  assert.equal(r2.errors, 1);
  assert.equal(r2.findings.find((f) => f.code === 'X002')?.sev, 'error');
  assert.equal(r2.verdict, 'FLAKY');

  const c3 = mkProject();
  put(c3, 'src/a.ts', 'export const a = 1;\n');
  let m = 0;
  const r3 = await qa.runCheck({ cwd: c3, mode: 'worktree', run: true, runner: () => { m++; return { code: 1, output: 'boom' }; } });
  assert.equal(m, 1, 'flakes.rerun defaults to 0: zero behavior change without config');
  assert.equal(r3.verdict, 'FAIL');
  assert.equal(r3.flaky.length, 0);
  assert.equal(qa.mergeConfig().flakes.rerun, 0);
});

test('FLAKES-CFG: flakes config validation, defaults, and unknown-field warnings', () => {
  assert.deepEqual(qa.mergeConfig({ version: 1 }).flakes, { rerun: 0, severity: 'warn' });
  assert.deepEqual(qa.validateConfig(qa.mergeConfig({ version: 1, flakes: { rerun: 3, severity: 'error' } })), []);
  for (const bad of [-1, 4, 1.5, '2']) {
    const errs = qa.validateConfig(qa.mergeConfig({ version: 1, flakes: { rerun: bad } }));
    assert.ok(errs.some((e) => e.includes('flakes.rerun')), `rerun=${bad}: ${errs.join('|')}`);
  }
  assert.ok(qa.validateConfig(qa.mergeConfig({ version: 1, flakes: { severity: 'fatal' } })).some((e) => e.includes('flakes.severity')));
  assert.ok(qa.validateConfig({ ...qa.mergeConfig(), flakes: 'always' }).some((e) => e.includes('flakes must be an object')));
  assert.ok(qa.validateConfigWarnings({ version: 1, flakes: { reruns: 2 } }).some((w) => w.includes('flakes field "reruns"')));
});

// ───────── update safety ─────────

test('UPG-01: package/VERSION aligned; old config stays valid and gains no new-gate findings', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(kitRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.version, qa.VERSION);
  const oldCfg = baseCfg();
  assert.deepEqual(qa.validateConfig(qa.mergeConfig(oldCfg)), []);
  assert.deepEqual(qa.validateConfigWarnings(oldCfg), []);
  const cwd = mkProject(oldCfg);
  put(cwd, 'src/a.ts', 'export const a = 1;\n');
  const r = await qa.runCheck({ cwd, mode: 'worktree', run: true, runner: () => ({ code: 0, output: '' }) });
  assert.equal(r.verdict, 'PASS');
  assert.ok(!codes(r).some((c) => /^(N\d|X002)$/.test(c)), codes(r).join(','));
});

test('UPG-02: update dry-run/apply preserve qa.config.json and docs; notes and config backup are printed', () => {
  const cwd = mkProject();
  put(cwd, 'docs/notes/RULE-1.md', '---\nid: RULE-1\nstatus: active\nowner: qa\nlast_verified: 2026-12-01\nverified_by: manual\ntopic: rule-1\n---\n# Rule\n\nText.\n');
  qa.writeVersionFile(cwd, { kitVersion: '0.2.0', adapters: ['claude-code'] });
  put(cwd, '.github/workflows/qa-gate.yml', 'name: qa-gate\n# TODO(human): install your project dependencies here (npm ci)\nrun: node .qa/qa.mjs check --ci --run\n');
  const cfgBefore = fs.readFileSync(path.join(cwd, 'qa.config.json'), 'utf8');
  const noteBefore = fs.readFileSync(path.join(cwd, 'docs/notes/RULE-1.md'), 'utf8');

  const run = (argv) => {
    const logs = [];
    const orig = console.log;
    console.log = (...a) => logs.push(a.join(' '));
    try { return { rc: qa.cmdUpdate(cwd, argv), out: logs.join('\n') }; } finally { console.log = orig; }
  };

  const dry = run(['--from', kitRoot, '--dry-run']);
  assert.equal(dry.rc, 0);
  assert.ok(dry.out.includes('preserved (human-owned): qa.config.json, .qa/scope.json, .qa/task.json'), dry.out);
  assert.equal(fs.readFileSync(path.join(cwd, 'qa.config.json'), 'utf8'), cfgBefore);
  const runDir = path.join(cwd, '.qa/run');
  assert.equal((fs.existsSync(runDir) ? fs.readdirSync(runDir) : []).filter((n) => n.startsWith('backup-')).length, 0, 'dry-run must not write a backup');

  const applied = run(['--from', kitRoot]);
  assert.equal(applied.rc, 0);
  assert.ok(applied.out.includes('custom .github/workflows/qa-gate.yml detected'), applied.out);
  assert.ok(applied.out.includes('qa.config.json untouched'), applied.out);
  assert.equal(fs.readFileSync(path.join(cwd, 'qa.config.json'), 'utf8'), cfgBefore);
  assert.equal(fs.readFileSync(path.join(cwd, 'docs/notes/RULE-1.md'), 'utf8'), noteBefore);
  assert.equal(qa.readVersionFile(cwd).kitVersion, qa.VERSION);
  const backups = fs.readdirSync(path.join(cwd, '.qa/run')).filter((n) => n.startsWith('backup-'));
  assert.equal(backups.length, 1);
  assert.ok(fs.existsSync(path.join(cwd, '.qa/run', backups[0], 'qa.config.json')), 'config is backed up');

  const rows = qa.doctor(cwd);
  assert.deepEqual(rows.filter((x) => x.status === 'FAIL'), []);
  assert.equal(rows.find((x) => x.id === 'ci.deps')?.status, 'warn');
});

test('UPG-03: doctor surfaces unknown config fields without making them blocking', () => {
  const cwd = mkProject({ ...baseCfg(), flake: { rerun: 2 } });
  const rows = qa.doctor(cwd);
  const row = rows.find((r) => r.id === 'config.fields');
  assert.equal(row?.status, 'warn');
  assert.ok(row.msg.includes('flake'), row.msg);
  assert.notEqual(rows.find((r) => r.id === 'config')?.status, 'FAIL', 'unknown fields warn, they never block');
});
