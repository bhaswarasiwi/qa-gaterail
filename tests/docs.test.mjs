import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as qa from '../engine/qa.mjs';

const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (cwd, rel, text) => { fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true }); fs.writeFileSync(path.join(cwd, rel), text); };
const codes = (r) => r.findings.map((f) => f.code);
const cfgOf = (cwd) => qa.mergeConfig(JSON.parse(fs.readFileSync(path.join(cwd, 'qa.config.json'), 'utf8')));

function mkRepo(docs = {}, extra = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-docs-'));
  sh(cwd, 'init', '-q', '-b', 'main');
  sh(cwd, 'config', 'user.email', 't@t'); sh(cwd, 'config', 'user.name', 't');
  put(cwd, 'qa.config.json', JSON.stringify({
    version: 1,
    areas: { fe: { paths: ['src/**'], profile: 'fe' } },
    profiles: { fe: { commands: { test: 'node --version' } } },
    docs,
    ...extra,
  }, null, 2));
  put(cwd, 'src/a.ts', 'export const a = 1;\n');
  put(cwd, 'src/a.test.ts', "import {test} from 'node:test';\ntest('a', () => {});\n");
  sh(cwd, 'add', '-A'); sh(cwd, 'commit', '-q', '-m', 'base');
  return cwd;
}

const note = (id, over = {}, body = '# Note\n\nRule text.\n') => `---\nid: ${id}\nstatus: active\nowner: frontend\nlast_verified: 2026-12-01\nverified_by: src/a.test.ts\napplies_to: [src/**]\ntags: [fe]\n---\n${body}`;

// ───────── frontmatter ─────────
test('frontmatter: scalar, inline array, block array', () => {
  const { meta, body } = qa.parseFrontmatter('---\nid: UI-HDR-01\ntags: [fe, ui]\napplies_to:\n  - apps/web/**\n  - docs/**\n---\n# Header\n');
  assert.equal(meta.id, 'UI-HDR-01');
  assert.deepEqual(meta.tags, ['fe', 'ui']);
  assert.deepEqual(meta.applies_to, ['apps/web/**', 'docs/**']);
  assert.match(body, /^# Header/);
});

// ───────── canonical values ─────────
test('canonicalValues: CSS declaration and markdown table, not prose', () => {
  assert.deepEqual(qa.canonicalValues('--bg-canvas: #E7EEF8;', '--bg-canvas'), ['#E7EEF8']);
  assert.deepEqual(qa.canonicalValues('| `--bg-canvas` | `#F8F9FA` | `#121417` |', '--bg-canvas'), ['#F8F9FA']);
  assert.deepEqual(qa.canonicalValues('use var(--bg-canvas) here', '--bg-canvas'), []);
  assert.deepEqual(qa.canonicalValues('`--bg-canvas` instead of `#fff`', '--bg-canvas'), []);
});

// ───────── note integrity ─────────
test('notes: valid note produces no findings', () => {
  const cwd = mkRepo({ notesDir: 'docs/notes' });
  put(cwd, 'docs/notes/UI-HDR-01.md', note('UI-HDR-01'));
  const { notes, findings } = qa.loadNotes(cwd, cfgOf(cwd), { now: new Date('2026-12-21T00:00:00Z') });
  assert.equal(findings.length, 0);
  assert.equal(notes.length, 1);
  assert.deepEqual(notes[0].applies_to, ['src/**']);
});

test('notes: missing owner, bad date, duplicate id, stale, missing verified_by, over budget', () => {
  const cwd = mkRepo({ notesDir: 'docs/notes', maxAgeDays: 30, maxNodeTokens: 20 });
  put(cwd, 'docs/notes/A-1.md', note('A-1', {}, '# Note\n\nRule.\n').replace('owner: frontend\n', ''));
  put(cwd, 'docs/notes/B-1.md', note('B-1', {}, '# Note\n\nRule.\n').replace('last_verified: 2026-12-01', 'last_verified: 2020-01-01'));
  put(cwd, 'docs/notes/C-1.md', note('C-1', {}, '# Note\n\nRule.\n').replace('verified_by: src/a.test.ts', 'verified_by: src/missing.test.ts'));
  put(cwd, 'docs/notes/D-1.md', note('D-1', {}, '# Note\n\nRule.\n').replace('id: D-1', 'id: B-1'));
  put(cwd, 'docs/notes/E-1.md', note('E-1', {}, '# Note\n\n' + 'long '.repeat(60) + '\n'));
  const got = codes({ findings: qa.loadNotes(cwd, cfgOf(cwd), { now: new Date('2026-12-21T00:00:00Z') }).findings });
  for (const c of ['N004', 'N005', 'N006', 'N007', 'N008']) assert.ok(got.includes(c), `missing ${c} in ${got.join(',')}`);
});

// ───────── index sync ─────────
test('index: unlinked note and dead link are reported', () => {
  const cwd = mkRepo({ notesDir: 'docs/notes', index: 'docs/INDEX.md' });
  put(cwd, 'docs/notes/UI-HDR-01.md', note('UI-HDR-01'));
  put(cwd, 'docs/notes/UI-SIDEBAR-01.md', note('UI-SIDEBAR-01'));
  put(cwd, 'docs/INDEX.md', '# Notes\n\n- [Header](notes/UI-HDR-01.md)\n- [Gone](notes/UI-GONE-01.md)\n');
  const got = codes({ findings: qa.lintDocs(cwd, cfgOf(cwd)) });
  assert.ok(got.includes('N009'));
});

// ───────── canonical single source ─────────
test('canonical: duplicate value warns, drift errors, missing key errors', () => {
  const cwd = mkRepo({ canonical: [{ id: 'token.bg-canvas', source: 'src/tokens.css', key: '--bg-canvas', docs: ['docs/**/*.md'] }] });
  put(cwd, 'src/tokens.css', ':root {\n  --bg-canvas: #E7EEF8;\n}\n[data-theme="dark"] {\n  --bg-canvas: #080A0D;\n}\n');
  put(cwd, 'docs/dup.md', '| `--bg-canvas` | `#E7EEF8` |\n');
  put(cwd, 'docs/drift.md', '`--bg-canvas` | `#F8F9FA`\n');
  const f = qa.lintDocs(cwd, cfgOf(cwd));
  const got = f.map((x) => `${x.code}:${x.path}`);
  assert.ok(got.includes('N002:docs/dup.md'), got.join(','));
  assert.ok(got.includes('N003:docs/drift.md'), got.join(','));

  const cwd2 = mkRepo({ canonical: [{ id: 'token.nope', source: 'src/tokens.css', key: '--missing', docs: ['docs/**/*.md'] }] });
  put(cwd2, 'src/tokens.css', ':root { --bg-canvas: #E7EEF8; }\n');
  assert.ok(codes({ findings: qa.lintDocs(cwd2, cfgOf(cwd2)) }).includes('N001'));
});

test('canonical: allow-list silences a known legacy doc', () => {
  const cwd = mkRepo({ canonical: [{ id: 'token.bg-canvas', source: 'src/tokens.css', key: '--bg-canvas', docs: ['docs/**/*.md'], allow: ['docs/legacy.md'] }] });
  put(cwd, 'src/tokens.css', ':root { --bg-canvas: #E7EEF8; }\n');
  put(cwd, 'docs/legacy.md', '`--bg-canvas` | `#F8F9FA`\n');
  assert.equal(qa.lintDocs(cwd, cfgOf(cwd)).length, 0);
});

// ───────── check integration ─────────
test('check: docs findings are part of the gate result', async () => {
  const cwd = mkRepo({ canonical: [{ id: 'token.bg-canvas', source: 'src/tokens.css', key: '--bg-canvas', docs: ['docs/**/*.md'] }] });
  put(cwd, 'src/tokens.css', ':root { --bg-canvas: #E7EEF8; }\n');
  put(cwd, 'docs/drift.md', '`--bg-canvas` | `#F8F9FA`\n');
  sh(cwd, 'add', '-A'); sh(cwd, 'commit', '-q', '-m', 'docs');
  const res = await qa.runCheck({ cwd, mode: 'worktree' });
  assert.ok(res.findings.some((f) => f.code === 'N003' && f.sev === 'error'), JSON.stringify(res.findings));
  assert.ok('docs' in res.timings);
});

test('config: docs.canonical is validated', () => {
  const errs = qa.validateConfig(qa.mergeConfig({ version: 1, docs: { canonical: [{ id: 'x', source: 'a.css', key: '--k' }] } }));
  assert.ok(errs.some((e) => e.includes('docs.canonical[0].docs')), errs.join('; '));
  const warns = qa.validateConfigWarnings({ version: 1, docs: { noteDir: 'docs/notes' } });
  assert.ok(warns.some((w) => w.includes('unknown docs field')));
});

// ───────── context pack ─────────
test('pack: selects by applies_to, includes profile commands, respects budget', () => {
  const cwd = mkRepo({ notesDir: 'docs/notes' });
  put(cwd, 'docs/notes/UI-HDR-01.md', note('UI-HDR-01'));
  put(cwd, 'docs/notes/UI-OTHER-01.md', note('UI-OTHER-01').replace('applies_to: [src/**]', 'applies_to: [other/**]').replace('tags: [fe]', 'tags: [other]'));
  const pack = qa.buildDocsPack(cwd, cfgOf(cwd), { files: ['src/a.ts'], budgetTokens: 200 });
  assert.equal(pack.configured, true);
  assert.deepEqual(pack.notes.map((n) => n.id), ['UI-HDR-01']);
  assert.deepEqual(pack.areas, ['fe']);
  assert.equal(pack.commands[0].cmd, 'node --version');
  const md = qa.formatDocsPack(pack);
  assert.match(md, /## UI-HDR-01 — Note/);
  assert.ok(!/^# Note$/m.test(md), 'leading H1 is not repeated');

  const tiny = qa.buildDocsPack(cwd, cfgOf(cwd), { files: ['src/a.ts'], budgetTokens: 1 });
  assert.equal(tiny.notes.length, 0);
  assert.ok(tiny.omitted >= 1);
});

test('pack: no docs config is explicit, not silent', () => {
  const cwd = mkRepo();
  const pack = qa.buildDocsPack(cwd, cfgOf(cwd), { files: ['src/a.ts'] });
  assert.equal(pack.configured, false);
  assert.match(qa.formatDocsPack(pack), /docs\.notesDir/);
});

// ───────── ambiguity: stale vs new, supersede links, Q&A ─────────
const NOW = new Date('2026-12-21T00:00:00Z');
const WORLD = { now: NOW };

function noteF(id, fields = {}, body = '# Note\n\nRule text.\n') {
  const base = {
    id, status: 'active', owner: 'frontend', last_verified: '2026-12-01',
    verified_by: 'src/a.test.ts', applies_to: '[src/**]', tags: '[fe]',
  };
  const merged = { ...base, ...fields };
  const lines = Object.entries(merged)
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${k}: ${v}`);
  return `---\n${lines.join('\n')}\n---\n${body}`;
}

test('conflict: stale and newer note share a topic → N010, follow the newer one', () => {
  const cwd = mkRepo({ notesDir: 'docs/notes' });
  put(cwd, 'docs/notes/UI-HDR-01.md', noteF('UI-HDR-01', { topic: 'ui.header', last_verified: '2026-01-01' }, '# Old\n\nHeight 3rem.\n'));
  put(cwd, 'docs/notes/UI-HDR-02.md', noteF('UI-HDR-02', { topic: 'ui.header', last_verified: '2026-12-01' }, '# New\n\nHeight 4.5rem.\n'));
  const cfg = cfgOf(cwd);
  const findings = qa.lintDocs(cwd, cfg, WORLD);
  assert.ok(findings.some((f) => f.code === 'N010' && f.path === 'docs/notes/UI-HDR-01.md'), JSON.stringify(findings));
  assert.ok(!findings.some((f) => f.code === 'N010' && f.path === 'docs/notes/UI-HDR-02.md'));
  assert.ok(!findings.some((f) => f.code === 'N012'));

  const pack = qa.buildDocsPack(cwd, cfg, { files: ['src/a.ts'], ...WORLD });
  assert.deepEqual(pack.notes.map((n) => n.id), ['UI-HDR-02']);
  assert.equal(pack.skipped, 1);
  const fd = pack.decisions.find((d) => d.kind === 'freshness');
  assert.equal(fd.follow, 'UI-HDR-02');
  assert.deepEqual(fd.ignore, ['UI-HDR-01']);
  const md = qa.formatDocsPack(pack);
  assert.match(md, /## Decisions \(Q&A\)/);
  assert.match(md, /Follow UI-HDR-02/);
  assert.match(md, /withheld/);

  const qaRes = qa.buildDocsQa(cwd, cfg, { files: ['src/a.ts'], ...WORLD });
  assert.equal(qaRes.unresolved, false);
  assert.deepEqual(qaRes.answers.map((a) => a.id), ['UI-HDR-02']);
  const qmd = qa.formatDocsQa(qaRes);
  assert.match(qmd, /## Which note to follow/);
  assert.match(qmd, /Follow UI-HDR-02/);
  assert.match(qmd, /Height 4\.5rem/);
});

test('conflict: equally fresh active notes are UNRESOLVED (N012) — pack withholds both, qa asks the human', () => {
  const cwd = mkRepo({ notesDir: 'docs/notes' });
  put(cwd, 'docs/notes/UI-MODAL-01.md', noteF('UI-MODAL-01', { topic: 'ui.modal', last_verified: '2026-12-01' }, '# A\n\nRadius 8px.\n'));
  put(cwd, 'docs/notes/UI-MODAL-02.md', noteF('UI-MODAL-02', { topic: 'ui.modal', last_verified: '2026-12-01' }, '# B\n\nRadius 12px.\n'));
  const cfg = cfgOf(cwd);
  const findings = qa.lintDocs(cwd, cfg, WORLD);
  assert.equal(findings.filter((f) => f.code === 'N012').length, 2);
  assert.ok(!findings.some((f) => f.code === 'N010'));

  const pack = qa.buildDocsPack(cwd, cfg, { files: ['src/a.ts'], ...WORLD });
  assert.equal(pack.notes.length, 0);
  assert.equal(pack.skipped, 2);
  assert.equal(pack.decisions[0].kind, 'unresolved');
  assert.match(qa.formatDocsPack(pack), /UNRESOLVED — UI-MODAL-01, UI-MODAL-02 are equally fresh/);

  const qaRes = qa.buildDocsQa(cwd, cfg, { files: ['src/a.ts'], ...WORLD });
  assert.equal(qaRes.unresolved, true);
  const qmd = qa.formatDocsQa(qaRes);
  assert.match(qmd, /## Must ask the human/);
  assert.match(qmd, /do not guess/);
});

test('supersede: link resolves without topic; active old note warns N011; superseded old note is clean', () => {
  const cwd = mkRepo({ notesDir: 'docs/notes' });
  put(cwd, 'docs/notes/UI-SIDEBAR-01.md', noteF('UI-SIDEBAR-01', { last_verified: '2026-12-01' }, '# Old\n\nWidth 240px.\n'));
  put(cwd, 'docs/notes/UI-SIDEBAR-02.md', noteF('UI-SIDEBAR-02', { last_verified: '2026-12-10', supersedes: '[UI-SIDEBAR-01]' }, '# New\n\nWidth 260px.\n'));
  let cfg = cfgOf(cwd);
  let findings = qa.lintDocs(cwd, cfg, WORLD);
  assert.ok(findings.some((f) => f.code === 'N011' && f.path === 'docs/notes/UI-SIDEBAR-01.md'));
  assert.ok(!findings.some((f) => f.code === 'N012'));

  let pack = qa.buildDocsPack(cwd, cfg, { files: ['src/a.ts'], ...WORLD });
  assert.deepEqual(pack.notes.map((n) => n.id), ['UI-SIDEBAR-02']);
  assert.equal(pack.decisions.find((d) => d.kind === 'superseded').follow, 'UI-SIDEBAR-02');
  assert.match(qa.formatDocsPack(pack), /follow UI-SIDEBAR-02 \(supersedes UI-SIDEBAR-01\)/);

  // Old note correctly marked superseded → no N011.
  put(cwd, 'docs/notes/UI-SIDEBAR-01.md', noteF('UI-SIDEBAR-01', { status: 'superseded', last_verified: '2026-12-01' }, '# Old\n\nWidth 240px.\n'));
  cfg = cfgOf(cwd);
  findings = qa.lintDocs(cwd, cfg, WORLD);
  assert.ok(!findings.some((f) => f.code === 'N011'), JSON.stringify(findings));
  pack = qa.buildDocsPack(cwd, cfg, { files: ['src/a.ts'], ...WORLD });
  assert.deepEqual(pack.notes.map((n) => n.id), ['UI-SIDEBAR-02']);
  assert.equal(pack.decisions.find((d) => d.kind === 'superseded').old, 'UI-SIDEBAR-01');
});

test('supersede: unknown target warns N011; cycle is N012 and unresolved in qa', () => {
  const cwd = mkRepo({ notesDir: 'docs/notes' });
  put(cwd, 'docs/notes/UI-A-01.md', noteF('UI-A-01', { supersedes: '[UI-GHOST-01]' }));
  let findings = qa.lintDocs(cwd, cfgOf(cwd), WORLD);
  assert.ok(findings.some((f) => f.code === 'N011' && /unknown note UI-GHOST-01/.test(f.msg)));

  put(cwd, 'docs/notes/UI-B-01.md', noteF('UI-B-01', { supersedes: '[UI-B-02]' }, '# B1\n\nRule B1.\n'));
  put(cwd, 'docs/notes/UI-B-02.md', noteF('UI-B-02', { supersedes: '[UI-B-01]' }, '# B2\n\nRule B2.\n'));
  const cfg = cfgOf(cwd);
  findings = qa.lintDocs(cwd, cfg, WORLD);
  assert.ok(findings.some((f) => f.code === 'N012' && /supersede cycle/.test(f.msg)), JSON.stringify(findings));
  const qaRes = qa.buildDocsQa(cwd, cfg, { files: ['src/a.ts'], ...WORLD });
  assert.equal(qaRes.unresolved, true);
  assert.match(qa.formatDocsQa(qaRes), /supersede cycle/);
  assert.ok(!qaRes.answers.some((a) => a.id === 'UI-B-01' || a.id === 'UI-B-02'));
});

test('stale: stale note is withheld from pack/qa and flagged for re-verification', () => {
  const cwd = mkRepo({ notesDir: 'docs/notes', maxAgeDays: 30 });
  put(cwd, 'docs/notes/UI-OLD-01.md', noteF('UI-OLD-01', { last_verified: '2026-01-01' }, '# Old\n\nOld rule.\n'));
  const cfg = cfgOf(cwd);
  const findings = qa.lintDocs(cwd, cfg, WORLD);
  assert.ok(findings.some((f) => f.code === 'N007'));

  const pack = qa.buildDocsPack(cwd, cfg, { files: ['src/a.ts'], ...WORLD });
  assert.equal(pack.notes.length, 0);
  assert.equal(pack.skipped, 1);
  assert.equal(pack.decisions[0].kind, 'stale');
  assert.match(qa.formatDocsPack(pack), /STALE — last_verified 2026-01-01 is older than 30 days/);

  const qaRes = qa.buildDocsQa(cwd, cfg, { files: ['src/a.ts'], ...WORLD });
  assert.equal(qaRes.unresolved, false);
  assert.equal(qaRes.answers.length, 0);
  const qmd = qa.formatDocsQa(qaRes);
  assert.match(qmd, /## Stale — do not rely without re-verification/);
  assert.match(qmd, /re-verify via src\/a\.test\.ts/);
});

test('CLI: docs qa exits 1 while a topic is unresolved, 0 once a newer note wins', () => {
  const kit = fileURLToPath(new URL('../engine/qa.mjs', import.meta.url));
  const cwd = mkRepo({ notesDir: 'docs/notes' });
  put(cwd, 'docs/notes/UI-X-01.md', noteF('UI-X-01', { topic: 'ui.x', last_verified: '2026-12-01' }, '# X1\n\nRule X1.\n'));
  put(cwd, 'docs/notes/UI-X-02.md', noteF('UI-X-02', { topic: 'ui.x', last_verified: '2026-12-01' }, '# X2\n\nRule X2.\n'));
  const run = () => spawnSync(process.execPath, [kit, 'docs', 'qa', '--cwd', cwd, '--files', 'src/a.ts'], { encoding: 'utf8' });
  let r = run();
  assert.equal(r.status, 1, r.stderr || r.stdout);
  assert.match(r.stdout, /UNRESOLVED/);

  put(cwd, 'docs/notes/UI-X-02.md', noteF('UI-X-02', { topic: 'ui.x', last_verified: '2026-12-10' }, '# X2\n\nRule X2.\n'));
  r = run();
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /Follow UI-X-02/);
  assert.match(r.stdout, /Rule X2\./);
});
