import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as qa from '../engine/qa.mjs';
import {
  scanNpmrc, scanWorkspaceYaml, lintWorkflow, lintCi, formatCiResult,
  isFullOrApiTest, isRecursiveBuild, isPlaywrightInstall, expandRunners,
} from '../templates/ci-lint.mjs';

const kitRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const template = path.join(kitRoot, 'templates', 'ci-lint.mjs');
const put = (cwd, rel, text) => { fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true }); fs.writeFileSync(path.join(cwd, rel), text); };
const sh = (cwd, ...a) => execFileSync('git', ['-c', 'core.quotePath=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const tmpRepo = (prefix = 'qa-cilint-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const codes = (fs_) => fs_.map((f) => f.code);

const CLEAN_WORKFLOW = `name: Cross-Platform CI

on:
  pull_request:
  push:
    branches: [main]

concurrency:
  group: ci-\${{ github.workflow }}-\${{ github.ref }}
  cancel-in-progress: true

jobs:
  build:
    name: Build & infra-free tests (\${{ matrix.os }})
    runs-on: \${{ matrix.os }}
    strategy:
      fail-fast: false
      matrix:
        os: [ubuntu-latest, windows-latest]
    steps:
      - uses: actions/checkout@v6
      - uses: pnpm/action-setup@v4
        with:
          version: 12
      - name: Install dependencies
        run: pnpm install --frozen-lockfile
      - name: Build workspace
        run: pnpm -r build
      - name: Run infra-free tests (shared + web)
        run: |
          pnpm --filter @qa-audit/shared test
          pnpm --filter @qa-audit/web test

  test:
    name: Full tests + QA gate (ubuntu)
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:16-alpine
        ports:
          - 5432:5432
        options: >-
          --health-cmd "pg_isready -U postgres"
          --health-interval 5s
    steps:
      - uses: actions/checkout@v6
      - uses: pnpm/action-setup@v4
        with:
          version: 12
      - name: Install dependencies
        run: pnpm install --frozen-lockfile
      - name: Build workspace
        run: pnpm -r build
      - name: Install Playwright Chromium
        run: pnpm --filter @qa-audit/api exec playwright install --with-deps chromium
      - name: Migrate and seed database
        run: pnpm db:migrate && pnpm db:seed
      - name: Run full workspace tests
        run: pnpm test
      - name: Run qa-gate check
        env:
          BASE: origin/\${{ github.base_ref }}
          QA_GATE_CHANGE: \${{ contains(github.event.pull_request.labels.*.name, 'gate-change') && '1' || '0' }}
        run: |
          git show "\$BASE:.qa/qa.mjs" > "\$RUNNER_TEMP/qa.mjs" 2>/dev/null || cp .qa/qa.mjs "\$RUNNER_TEMP/qa.mjs"
          node "\$RUNNER_TEMP/qa.mjs" check --ci --base "\$BASE" --run --online --verbose
`;

const QA_GATE_WORKFLOW = `name: qa-gate
on:
  pull_request:
permissions:
  contents: read
jobs:
  qa-gate:            # one aggregate job that always runs
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with: { fetch-depth: 0 }
      - uses: actions/setup-node@v6
        with: { node-version: 22 }
      - name: Run gates
        run: |
          node .qa/qa.mjs check --ci --base "origin/\${{ github.base_ref }}" --run --online --verbose
`;

// ── scanner invariants (A) ─────────────────────────────────────────────────

test('CI-LINT-01: clean fixture passes; comments mentioning allowlist keys are ignored; CLI exits 0 fast', () => {
  const root = tmpRepo();
  put(root, '.npmrc', '# only-built-dependencies=esbuild\n# onlyBuiltDependencies=esbuild\n; allowBuilds=esbuild\nshamefully-hoist=true\n');
  put(root, 'pnpm-workspace.yaml', "packages:\n  - 'packages/*'\n  - 'apps/*'\n\nallowBuilds:\n  esbuild: true\n");
  put(root, '.github/workflows/ci.yml', CLEAN_WORKFLOW);
  put(root, '.github/workflows/qa-gate.yml', QA_GATE_WORKFLOW);

  const s = performance.now();
  const res = lintCi(root);
  const ms = performance.now() - s;
  assert.deepEqual(res.findings, [], JSON.stringify(res.findings, null, 2));
  assert.equal(res.errors, 0);
  assert.equal(res.warnings, 0);
  assert.equal(res.ok, true);
  assert.deepEqual(res.counts, { workflows: 2, npmrc: 1, workspaces: 1 });
  assert.ok(ms < 2000, `lint should be fast, took ${ms.toFixed(0)}ms`);

  const cli = spawnSync(process.execPath, [template, '--root', root], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr || cli.stdout);
  assert.match(cli.stdout.trim(), /^ci-lint: OK - 2 workflow\(s\), 1 \.npmrc, 1 pnpm-workspace\.yaml$/);

  const js = spawnSync(process.execPath, [template, '--root', root, '--json'], { encoding: 'utf8' });
  assert.equal(js.status, 0);
  const parsed = JSON.parse(js.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.counts.npmrc, 1);
  assert.equal(formatCiResult(res), cli.stdout.trim());
});

test('CI-LINT-02: .npmrc scalar/array allowlist keys fail CI001; unrelated keys and comments pass', () => {
  const text = [
    'only-built-dependencies=esbuild',
    'onlyBuiltDependencies = esbuild',
    'allowBuilds=esbuild',
    'onlyBuiltDependencies[]=esbuild',
    'only_built_dependencies=esbuild',
    '# only-built-dependencies=esbuild',
    '; onlyBuiltDependencies=esbuild',
    'strict-peer-dependencies=false',
    'onlyBuiltDependenciesFile=scripts/builds',
  ].join('\n');
  const findings = scanNpmrc(text, '.npmrc');
  assert.deepEqual(findings.map((f) => f.line), [1, 2, 3, 4, 5]);
  assert.ok(findings.every((f) => f.code === 'CI001' && f.sev === 'error'));
  assert.ok(findings[0].msg.includes('only-built-dependencies'));
  assert.deepEqual(scanNpmrc('# only-built-dependencies=esbuild\nshamefully-hoist=true\n'), []);

  const root = tmpRepo();
  put(root, '.npmrc', 'shamefully-hoist=true\nonly-built-dependencies=esbuild\n');
  put(root, 'packages/api/.npmrc', 'onlyBuiltDependencies=esbuild\n');
  const res = lintCi(root);
  assert.equal(res.errors, 2);
  assert.deepEqual(res.findings.map((f) => `${f.file}:${f.line}`), ['.npmrc:2', 'packages/api/.npmrc:1']);
  const cli = spawnSync(process.execPath, [template, '--root', root], { encoding: 'utf8' });
  assert.equal(cli.status, 1);
  assert.ok(cli.stdout.includes('FAIL CI001 .npmrc:2'), cli.stdout);
  assert.ok(cli.stdout.includes('FAIL CI001 packages/api/.npmrc:1'), cli.stdout);
  assert.ok(cli.stdout.includes('2 error(s), 0 warning(s)'), cli.stdout);
});

test('CI-LINT-03: pnpm-workspace.yaml allowBuilds must be a map and onlyBuiltDependencies a list (CI002)', () => {
  const good = [
    "packages:\n  - 'apps/*'",
    'allowBuilds:\n  esbuild: true\n  "@esbuild/linux-x64": false',
    'allowBuilds: { esbuild: true }',
    'allowBuilds: {}',
    'onlyBuiltDependencies:\n  - esbuild\n  - sharp',
    'onlyBuiltDependencies: [esbuild, sharp]',
    'onlyBuiltDependencies: []',
    '# onlyBuiltDependencies: esbuild',
  ].join('\n');
  assert.deepEqual(scanWorkspaceYaml(good, 'pnpm-workspace.yaml'), []);

  const bad = {
    'allowBuilds:\n  - esbuild': /allowBuilds.*not a list/,
    'allowBuilds: [esbuild]': /allowBuilds.*not a list/,
    'allowBuilds: esbuild': /allowBuilds.*not a scalar/,
    'allowBuilds: true': /allowBuilds.*not a scalar/,
    'allowBuilds:\n  true': /allowBuilds.*not a scalar/,
    'onlyBuiltDependencies: esbuild': /onlyBuiltDependencies.*not a scalar or map/,
    'onlyBuiltDependencies: true': /onlyBuiltDependencies.*not a scalar or map/,
    'onlyBuiltDependencies:\n  esbuild: true': /onlyBuiltDependencies.*not a map/,
    'onlyBuiltDependencies:': /onlyBuiltDependencies.*not null/,
  };
  for (const [yaml, re] of Object.entries(bad)) {
    const f = scanWorkspaceYaml(yaml, 'pnpm-workspace.yaml');
    assert.equal(f.length, 1, `${yaml} -> ${JSON.stringify(f)}`);
    assert.equal(f[0].code, 'CI002');
    assert.equal(f[0].sev, 'error');
    assert.match(f[0].msg, re, `${yaml} -> ${f[0].msg}`);
  }

  const root = tmpRepo();
  put(root, 'pnpm-workspace.yaml', 'onlyBuiltDependencies:\n  esbuild: true\n');
  const res = lintCi(root);
  assert.equal(res.ok, false);
  assert.deepEqual(res.findings.map((f) => `${f.code} pnpm-workspace.yaml:1`), ['CI002 pnpm-workspace.yaml:1']);
});

// ── command classification (C) ─────────────────────────────────────────────

test('CI-LINT-04: full/api tests detected, infra-free filtered tests and non-test commands ignored', () => {
  const yes = [
    ['pnpm test'],
    ['pnpm run test'],
    ['pnpm -r test'],
    ['pnpm --recursive test'],
    ['pnpm --filter @qa-audit/api test'],
    ['pnpm --filter=@qa-audit/api test:unit'],
    ['pnpm --filter ./apps/api... test'],
    ['pnpm --filter "./apps/*" test'],
    ['pnpm --dir apps/api test'],
    ['pnpm --filter @qa-audit/api exec vitest run'],
    ['pnpm exec vitest run'],
    ['pnpm vitest run'],
    ['NODE_ENV=test pnpm test'],
    ['pnpm test', 'apps/api'],
    ['npm --prefix apps/api test'],
    ['npm test', '@qa-audit/api'],
    ['vitest run', 'apps/api'],
    ['node --test', 'packages/api'],
  ];
  for (const [cmd, ctx = ''] of yes) assert.equal(isFullOrApiTest(cmd, ctx), true, `expected full/api: ${cmd} (ctx=${ctx})`);

  const no = [
    ['pnpm --filter @qa-audit/shared test'],
    ['pnpm --filter @qa-audit/web test'],
    ['pnpm --filter @qa-audit/api build'],
    ['pnpm -r build'],
    ['pnpm install --frozen-lockfile'],
    ['pnpm db:migrate'],
    ['pnpm db:seed'],
    ['pnpm --filter @qa-audit/api exec playwright install --with-deps chromium'],
    ['pnpm exec playwright test'],
    ['node .qa/qa.mjs check --ci --run --online'],
    ['git show "origin/main:.qa/qa.mjs"'],
    ['pnpm --dir apps/web test'],
    ['pnpm --filter @qa-audit/shared exec vitest run'],
    ['pnpm --filter @qa-audit/shared test', 'apps/api'],
    ['node scripts/test-helper.mjs'],
  ];
  for (const [cmd, ctx = ''] of no) assert.equal(isFullOrApiTest(cmd, ctx), false, `expected NOT full/api: ${cmd} (ctx=${ctx})`);

  assert.equal(isRecursiveBuild('pnpm -r build'), true);
  assert.equal(isRecursiveBuild('pnpm --recursive build'), true);
  assert.equal(isRecursiveBuild('pnpm -r run build'), true);
  assert.equal(isRecursiveBuild('pnpm build'), false);
  assert.equal(isRecursiveBuild('pnpm --filter @qa-audit/shared build'), false);
  assert.equal(isRecursiveBuild('pnpm -r test'), false);
  assert.equal(isRecursiveBuild('pnpm -r --filter @qa-audit/api build'), false);

  assert.equal(isPlaywrightInstall('pnpm --filter @qa-audit/api exec playwright install --with-deps chromium'), true);
  assert.equal(isPlaywrightInstall('pnpm exec playwright install chromium'), true);
  assert.equal(isPlaywrightInstall('pnpm exec playwright test'), false);
  assert.equal(isPlaywrightInstall('playwright install-deps'), false);

  assert.deepEqual(expandRunners('${{ matrix.os }}', { os: ['ubuntu-latest', 'windows-latest'] }), ['ubuntu-latest', 'windows-latest']);
  assert.deepEqual(expandRunners('${{matrix.os}}', { os: ['ubuntu-latest'] }), ['ubuntu-latest']);
  assert.deepEqual(expandRunners('ubuntu-latest', {}), ['ubuntu-latest']);
  assert.deepEqual(expandRunners('${{ matrix.os }}', {}), ['${{ matrix.os }}']);
});

test('CI-LINT-05: workflow checks (services Linux, prior build/Postgres/Playwright, windows warn)', () => {
  // Services on a Windows runner: CI003 + CI007, but infra checks pass.
  const svcWin = lintWorkflow(`jobs:
  t:
    runs-on: windows-latest
    services:
      postgres:
        image: postgres:16
    steps:
      - run: pnpm -r build
      - run: pnpm exec playwright install chromium
      - run: pnpm test
`, '.github/workflows/ci.yml');
  assert.deepEqual(codes(svcWin).sort(), ['CI003', 'CI007']);
  assert.equal(svcWin.find((f) => f.code === 'CI007').sev, 'warn');
  assert.match(svcWin.find((f) => f.code === 'CI003').msg, /require a Linux runner.*windows-latest/);

  // Matrix with a windows leg + services fails CI003; windows leg with DB suite warns CI007.
  const matrixWin = lintWorkflow(`jobs:
  test:
    runs-on: \${{ matrix.os }}
    strategy:
      matrix:
        os: [ubuntu-latest, windows-latest]
    services:
      postgres:
        image: postgres:16
    steps:
      - run: pnpm -r build
      - run: pnpm --filter @qa-audit/api exec playwright install --with-deps chromium
      - run: pnpm test
`, '.github/workflows/ci.yml');
  assert.deepEqual(codes(matrixWin).sort(), ['CI003', 'CI007']);
  assert.match(matrixWin.find((f) => f.code === 'CI003').msg, /ubuntu-latest, windows-latest/);

  // Ubuntu-only services pass.
  const okServices = lintWorkflow(`jobs:
  test:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:16
    steps:
      - run: pnpm -r build
      - run: pnpm exec playwright install --with-deps chromium
      - run: pnpm test
`, '.github/workflows/ci.yml');
  assert.deepEqual(okServices, []);

  // Missing build, postgres and playwright all fire.
  const missing = lintWorkflow(`jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - run: pnpm test
      - run: pnpm -r build
      - run: pnpm exec playwright install chromium
`, '.github/workflows/ci.yml');
  assert.deepEqual(codes(missing).sort(), ['CI004', 'CI005', 'CI006']);
  assert.ok(missing.every((f) => f.sev === 'error'));
  assert.equal(missing.find((f) => f.code === 'CI004').line, 2, 'finding points at the job line');

  // Steps after the test do not count as prior; job with services only lacks build + playwright.
  const ordering = lintWorkflow(`jobs:
  test:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:16
    steps:
      - run: pnpm test
      - run: pnpm -r build
      - run: pnpm exec playwright install chromium
`, '.github/workflows/ci.yml');
  assert.deepEqual(codes(ordering).sort(), ['CI004', 'CI006']);

  // Same-step chain counts in order.
  const chained = lintWorkflow(`jobs:
  test:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:16
    steps:
      - run: pnpm -r build && pnpm exec playwright install chromium && pnpm test
`, '.github/workflows/ci.yml');
  assert.deepEqual(chained, []);

  // Windows leg with full suite, services present -> CI003+CI007; without services adds CI005.
  const winNoSvc = lintWorkflow(`jobs:
  test:
    runs-on: \${{ matrix.os }}
    strategy:
      matrix:
        os: [ubuntu-latest, windows-latest]
    steps:
      - run: pnpm -r build
      - run: pnpm exec playwright install chromium
      - run: pnpm test
`, '.github/workflows/ci.yml');
  assert.deepEqual(codes(winNoSvc).sort(), ['CI005', 'CI007']);

  // cd apps/api context makes pnpm test an api test; same-step build+playwright before it.
  const cdApi = lintWorkflow(`jobs:
  test:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:16
    steps:
      - run: pnpm -r build
      - run: pnpm exec playwright install chromium
      - run: |
          cd apps/api
          pnpm test
`, '.github/workflows/ci.yml');
  assert.deepEqual(cdApi, []);

  // Reusable-workflow job has no steps and is not a failure; missing jobs block is CI000.
  assert.deepEqual(lintWorkflow('jobs:\n  call:\n    uses: ./.github/workflows/other.yml\n', '.github/workflows/x.yml'), []);
  assert.deepEqual(codes(lintWorkflow('name: x\non: push\n', '.github/workflows/x.yml')), ['CI000']);
});

// ── qa-gate integration: area.verify ──────────────────────────────────────

test('CI-LINT-06: qa-gate area.verify runs the linter on CI files only, passes clean and fails bad .npmrc', async () => {
  const cwd = tmpRepo('qa-cilint-int-');
  sh(cwd, 'init', '-q', '-b', 'main');
  sh(cwd, 'config', 'user.email', 't@t');
  sh(cwd, 'config', 'user.name', 't');
  put(cwd, 'qa.config.json', JSON.stringify({
    version: 1,
    protectedAllow: ['.github/workflows/ci.yml'],
    areas: {
      ci: { paths: ['.github/workflows/**', '.npmrc', 'pnpm-workspace.yaml'], verify: 'node scripts/ci-lint.mjs' },
      docs: { paths: ['docs/**'] },
    },
  }, null, 2));
  put(cwd, 'scripts/ci-lint.mjs', fs.readFileSync(template, 'utf8'));
  sh(cwd, 'add', '-A');
  sh(cwd, 'commit', '-q', '-m', 'base');

  // Clean CI change: area ci is profile-less, verify runs and passes -> PASS.
  put(cwd, '.github/workflows/ci.yml', CLEAN_WORKFLOW);
  put(cwd, '.npmrc', '# allowBuilds: esbuild\nshamefully-hoist=true\n');
  put(cwd, 'pnpm-workspace.yaml', 'packages:\n  - apps/*\nallowBuilds:\n  esbuild: true\n');
  const pass = await qa.runCheck({ cwd, mode: 'worktree', run: true });
  assert.equal(pass.errors, 0, JSON.stringify(pass.findings, null, 2));
  assert.equal(pass.verdict, 'PASS');
  assert.equal(pass.ran.length, 1);
  assert.equal(pass.ran[0].area, 'ci');
  assert.equal(pass.ran[0].key, 'verify');
  assert.equal(pass.ran[0].code, 0);
  assert.equal(pass.ran[0].profile, undefined);
  assert.deepEqual(pass.areas, ['ci']);
  const cfg = qa.loadConfig(cwd).cfg;
  const report = qa.formatReport(pass, cfg);
  assert.ok(report.includes('ran: ci.verify=0'), report);
  assert.match(report.split('\n').at(-1), /^qa-gate: PASS errors=0 warnings=0 ran=1 areas=ci files=3$/);
  const agent = qa.formatCheck(pass, cfg, { format: 'agent' });
  assert.ok(agent.startsWith('qa-gate: PASS errors=0 warnings=0 ran=1'), agent);
  assert.ok(agent.includes('ran: ci.verify=0'), agent);
  const ledger = fs.readFileSync(path.join(cwd, '.qa/run/ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);
  assert.equal(ledger.verdict, 'PASS');
  assert.equal(ledger.ran[0].area, 'ci');
  assert.equal(ledger.ran[0].key, 'verify');

  // Bad .npmrc: linter exits 1 -> X001, FAIL, digest carries the CI001 message.
  put(cwd, '.npmrc', 'only-built-dependencies=esbuild\n');
  const fail = await qa.runCheck({ cwd, mode: 'worktree', run: true });
  assert.equal(fail.verdict, 'FAIL');
  assert.equal(fail.errors, 1);
  const x = fail.findings.find((f) => f.code === 'X001');
  assert.ok(x, JSON.stringify(fail.findings, null, 2));
  assert.ok(x.msg.includes('ci.verify exit 1'), x.msg);
  assert.ok(x.msg.includes('CI001'), x.msg);
  assert.equal(fail.ran[0].area, 'ci');
  assert.equal(fail.ran[0].code, 1);
  assert.ok(fs.existsSync(path.join(cwd, '.qa/run/logs/area.ci.verify.log')), 'area log uses area.<area>.<key>');
});

test('CI-LINT-07: area.verify dedupes against profile commands and works alongside staticOnly profiles', async () => {
  const cwd = tmpRepo('qa-cilint-dedupe-');
  sh(cwd, 'init', '-q', '-b', 'main');
  sh(cwd, 'config', 'user.email', 't@t');
  sh(cwd, 'config', 'user.name', 't');
  put(cwd, 'qa.config.json', JSON.stringify({
    version: 1,
    protectedAllow: ['.github/workflows/ci.yml'],
    areas: {
      all: { paths: ['**'], profile: 'p' },
      ci: { paths: ['.github/workflows/**'], verify: 'node scripts/ci-lint.mjs' },
    },
    profiles: { p: { commands: { lint: 'node scripts/ci-lint.mjs', static: 'node -e "0"' }, staticOnly: true } },
  }, null, 2));
  sh(cwd, 'add', '-A');
  sh(cwd, 'commit', '-q', '-m', 'base');
  put(cwd, '.github/workflows/ci.yml', 'name: x\non: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n');

  const calls = [];
  const r = await qa.runCheck({ cwd, mode: 'worktree', run: true, runner: (cmd) => { calls.push(cmd); return { code: 0, output: 'ok' }; } });
  assert.equal(r.verdict, 'PASS');
  assert.deepEqual(calls, ['node scripts/ci-lint.mjs', 'node -e "0"'], 'duplicate area verify is deduped after profile commands');
  assert.ok(r.notes.some((n) => n.includes('deduped command: node scripts/ci-lint.mjs')), JSON.stringify(r.notes));
  assert.deepEqual(r.ran.map((x) => `${x.profile ?? x.area}.${x.key}`), ['p.lint', 'p.static']);
  // Flaky classification labels area commands too.
  let n = 0;
  const flaky = await qa.runCheck({
    cwd, mode: 'worktree', run: true, cfg: qa.mergeConfig({
      version: 1,
      protectedAllow: ['.github/workflows/ci.yml'],
      flakes: { rerun: 1, severity: 'warn' },
      areas: { ci: { paths: ['.github/workflows/**'], verify: 'node scripts/ci-lint.mjs' } },
    }),
    runner: () => ({ code: (++n === 1 ? 1 : 0), output: 'first fail' }),
  });
  assert.equal(flaky.verdict, 'FLAKY');
  assert.equal(flaky.flaky[0].area, 'ci');
  assert.equal(flaky.flaky[0].key, 'verify');
  assert.match(flaky.verdictReason, /^passed only on rerun: ci\.verify \(1 -> 0\)$/);
  assert.match(qa.formatReport(flaky, qa.loadConfig(cwd).cfg), /not verified: passed only on rerun: ci\.verify \(1 -> 0\)/);
  assert.ok(flaky.ran[0].flaky === true && flaky.ran[0].area === 'ci');
});

test('CI-LINT-08: area.verify validation + schema + docs pack expose the command', async () => {
  const errs = qa.validateConfig(qa.mergeConfig({ version: 1, areas: { ci: { paths: ['.github/**'], verify: '' } } }));
  assert.ok(errs.some((e) => e.includes('verify must be a non-empty string')), errs.join(' | '));
  assert.ok(qa.validateConfig(qa.mergeConfig({ version: 1, areas: { ci: { paths: ['.github/**'], verify: 5 } } })).some((e) => e.includes('verify')));
  const schema = JSON.parse(fs.readFileSync(path.join(kitRoot, 'schema/qa.config.schema.json'), 'utf8'));
  assert.equal(schema.$defs.area.properties.verify.type, 'string');
  assert.deepEqual(qa.validateConfig(qa.mergeConfig({ version: 1, areas: { ci: { paths: ['.github/**'], verify: 'node scripts/ci-lint.mjs' } } })), []);

  // docs pack lists active area verify commands with the area label.
  const cwd = tmpRepo('qa-cilint-pack-');
  sh(cwd, 'init', '-q', '-b', 'main');
  sh(cwd, 'config', 'user.email', 't@t');
  sh(cwd, 'config', 'user.name', 't');
  put(cwd, 'qa.config.json', JSON.stringify({
    version: 1,
    areas: {
      ci: { paths: ['.github/workflows/**'], verify: 'node scripts/ci-lint.mjs' },
      app: { paths: ['src/**'], profile: 'p' },
    },
    profiles: { p: { commands: { test: 'node --version' } } },
    docs: { notesDir: 'docs/notes' },
  }, null, 2));
  put(cwd, 'docs/notes/CI-AREA-01.md', '---\nid: CI-AREA-01\nstatus: active\nowner: qa\nlast_verified: 2026-12-01\nverified_by: manual\napplies_to: [.github/**]\n---\n# CI notes\n\nKeep build allowlists in pnpm-workspace.yaml.\n');
  sh(cwd, 'add', '-A');
  sh(cwd, 'commit', '-q', '-m', 'base');
  put(cwd, '.github/workflows/ci.yml', CLEAN_WORKFLOW);
  const cfg = qa.loadConfig(cwd).cfg;
  const pack = qa.buildDocsPack(cwd, cfg, { files: ['.github/workflows/ci.yml'] });
  assert.equal(pack.commands.length, 1);
  assert.deepEqual({ area: pack.commands[0].area, key: pack.commands[0].key, cmd: pack.commands[0].cmd }, { area: 'ci', key: 'verify', cmd: 'node scripts/ci-lint.mjs' });
  const md = qa.formatDocsPack(pack);
  assert.ok(md.includes('- ci.verify: node scripts/ci-lint.mjs'), md);

  // A route with only docs area stays static: verify does not run on unrelated changes.
  fs.rmSync(path.join(cwd, '.github/workflows/ci.yml'));
  put(cwd, 'docs/other.md', '# Other\n');
  const r = await qa.runCheck({ cwd, mode: 'worktree', run: true, runner: () => { throw new Error('runner should not be called for docs-only change'); } });
  assert.equal(r.verdict, 'PASS_STATIC_ONLY');
  assert.equal(r.ran.length, 0);
});
