# Changelog

## 0.4.2

### Fixed
- **Adapter policy files no longer deadlock after `update`:** `.clinerules/qa-gate.md`, `.cursor/rules/qa-gate.mdc`, and `.opencode/plugin/qa-gate.js` are wholly kit-generated (like the skill dirs), so a worktree change to them is `P003` (`warn`) and never `S001`. CI still fails them without the gate-change label. `opencode.json` remains user-owned and is not exempted.

## 0.4.1

### Fixed
- **`update` commits no longer deadlock:** a worktree change to `.qa/qa.mjs`, `.qa/.version`, or `.qa/adapters/**` is now `P003` (`warn`) when `.qa/.version.engineHash` matches the current engine — provably written by the human-only `update`/`install` CLI. A tampered engine cannot fake the hash (writing `.qa/.version` is itself blocked), so mismatches stay hard `P001` errors, in CI and worktree.
- **Installed skill dirs are protected by default** (`.claude|.agents|.opencode/skills/qa-gate/**`): agents cannot edit the checker's own skill text, and `update`-written skill changes no longer surface as `S001` once the scope allow-list is rewritten.

## 0.4.0

### Fixed
- **Control-file S001 deadlock:** `.qa/task.json` and `qa.config.json` (like `.qa/scope.json` before) are no longer flagged `S001` outside-task-scope. They are gate control files that can never be listed in an allow-list, so the documented human fixes (`task set`, `config allow-*`) previously created new blocking errors and deadlocked `git commit`.
- **Human commit of intentional protected changes:** `QA_GATE_CHANGE=1` now also works outside CI (worktree check, e.g. from a git pre-commit hook). It only downgrades severities: `P001`→`warn`, and pending protected-path files are excused from `S001`. Agents cannot set it for the pre-tool hook (hook env is separate) and still cannot edit protected paths, so this is a human escape hatch, not a bypass.

### Added
- **`scope add <globs...>`** — additive-only scope widening (appends, dedupes, never removes/reorders). Safe to expose to agents through the host's normal command confirmation, replacing a full human CLI round-trip for the common "one more path needed" loop. `scope set`/`clear` remain human-only. SKILL.md, `context.md`, and the AGENTS block template document it.

## 0.3.0

### Breaking
- **Default CLI output is now `agent` mode** on non-TTY stdout (`check`, `doctor`, `install`). `check` now prints a verdict line (`qa-gate: <VERDICT> errors= warnings= [ran=]`), optional `ran:` / `not verified:` lines, and `details: .qa/run/last-check.txt` when findings exist. Use `--verbose` for full output or `--json` for machine-readable output.
- **Explicit verdicts:** `check` returns `verdict` (`PASS`, `PASS_STATIC_ONLY`, `FAIL`, `FLAKY`, `UNVERIFIED`) and `verdictReason`; ledger entries keep `decision` and add `verdict`/`flaky`. Exit code is still `errors ? 1 : 0`.
- **`C002` is conditional:** it fires only when `--run` is used, an active profile with commands is expected, and none ran; docs-only/unmapped changes and `staticOnly: true` profiles note the skip instead. For mapped non-static profiles `C002` remains an error in `--ci`.
- **`X002` (new warning):** flaky command that failed once then passed every opt-in rerun. Never silently `PASS`; the verdict is `FLAKY`. Not upgraded to error in CI unless `flakes.severity` is `error`.
- **New opt-in config `flakes: { rerun: 0, severity: "warn" }`** (rerun 0–3) and profile `staticOnly: true`. Existing configs need no changes.
- **`state.json` schema v2:** keyed by `<ide>:<sessionId>` (`{ schemaVersion: 2, sessions: {} }`). Older state files reset on first run.
- **Hook commands include `--ide <id>`.** Legacy commands without `--ide` remain supported via `unknown:<sessionId>`.
- **`C002` is now an error in `--ci`** for active profiles with commands expected ("No commands configured or run" fails CI gates); docs-only/unmapped changes and `staticOnly: true` profiles are exempt.
- **`.qa/.version` added:** `install` writes `.qa/.version`; `update` reads it (or falls back to `0.0.0` with a warning when upgrading pre-0.3.0 repos).
- **`P001` → `P003` (`warn`) for uncommitted `qa.config.json`, `.qa/scope.json`, `.qa/task.json` in worktree** (`P001` remains `error` in CI and for `.qa/qa.mjs`). `P001`/`P002` messages now point to the human CLI.
- **Update safety:** `doctor` warns on unknown config fields (`config.fields`) and on CI workflows that run `--run` while dependency install is still a `TODO(human)` placeholder (`ci.deps`). `update` validates the existing config against the new engine, prints notes/warnings without blocking, backs up config + IDE files, and never overwrites `qa.config.json`.

### Added
- **Active context exposes profile routing (`context --active --json`):** each active area now includes optional `ref` (profile standards file, may be project-owned), `commands` keys, `gates`, `staticOnly: true`, and area `verify` (command string), omitted when unset. Additive and compact; `contextFingerprint` tracks them; `explainContextField` resolves them (e.g. `areas.fe.ref`). Lets agents load project-owned standards without reading `qa.config.json`.
- **Skill/standards gap fixes:** `frontend.md` clarifies diff-aware `F001`–`F004` (hex/rgb errors, inline style/arbitrary px warnings) and that contrast is controlled by token values via `F001` (no full WCAG contrast engine bundled); `verify.md` notes profile commands run on every `check --run` and that heavy workspace builds (`pnpm -r build`, shared before dependents) belong in CI or run once unless intentionally in a profile; `context.md`/`SKILL.md` tell agents to load each active area's `ref`; README/`docs/upgrade.md` document that installed skill dirs are replaced on `update` and project-specific standards belong in a project-owned `profile.ref` file or `AGENTS.md` outside the managed block.
- **Area-level `verify` command (opt-in):** `areas.<name>.verify` runs via `check --run` only when that area is active; deduped with profile commands, works without a profile, recorded as `{ area, key: "verify" }` and shown as `<area>.verify=0` in `ran:`; validated (`C001`), schema'd, included in `docs pack`, and supported by `flakes.rerun`. Existing configs unchanged. See `docs/ci-preflight.md`.
- **CI pre-flight linter template (`templates/ci-lint.mjs`):** zero-dependency, offline, deterministic `<1s` scanner for `.npmrc`/`npmrc`, `pnpm-workspace.yaml`, and `.github/workflows/*.yml|yaml`. Rules `CI001` (no `.npmrc` build-allowlist keys), `CI002` (`allowBuilds` map / `onlyBuiltDependencies` list shape), `CI003` (`services:` requires Linux runner, matrix expanded), `CI004`/`CI005`/`CI006` (full or api pnpm tests need prior `pnpm -r build`, Postgres service, prior `playwright install`), `CI007` warn (DB/Playwright suite on a windows leg). Infra-free non-api filtered tests and `qa-gate check --run` are ignored. Copy to `scripts/ci-lint.mjs` and register in a profile-less `ci` area. See `docs/ci-preflight.md` for rule table, limits, the `pretest` build-guard spec, and real-project registration.
- `templates/qa.config.example.json` now includes a `ci` area with `verify: "node scripts/ci-lint.mjs"`.
- `tests/ci-lint.test.mjs` (8 tests): npmrc/workspace scanners, command classification, workflow lint rules, `area.verify` dedupe/flaky/validation/docs-pack integration with `qa-gate check --run`.
- **Structured waves JSON (`waves` config, opt-in):** `waves show [--active] [--json]`, `waves lint`, `waves add`, `waves done`, and `waves rotate [--dry-run] [--json]` with deterministic sliding-window rotation (`keepDone`, `maxDoneAgeDays`) into append-only `CHANGELOG.md` (`W001`–`W003`). Preserves user-written wave text verbatim in its original language; all kit instructions and output stay in English. See `docs/waves.md`.
- `qa.mjs update` now prints a migration tip if legacy `WAVES.md` / `docs/WAVES.md` is detected without `waves.file` configured.
- `qa.mjs update --from <kit>` (`--dry-run`, `--force`, `--ide`) with dynamic `engine/` + `skill/` diffing and automatic backup to `.qa/run/backup-<ts>/`. Human-only (`B001` blocks agents).
- `doctor` `version` row checking `.qa/.version` against `engine.VERSION`.
- `docs/upgrade.md` documenting both `0.2.0 → 0.3.0` and `0.3.0+` upgrade paths.
- `qa.mjs config` CLI (`show`, `allow-design`, `allow-secret`, `allow-dep`, `allow-protected`, `remove-allow`) with atomic write, `.qa/run/qa.config.json.bak` backup, and `.qa/run/allow-audit.jsonl` audit trail. Human-only; agent blocked from calling it (`B001`).
- `protectedAllow` in `qa.config.json` (unlocks non-gate paths like `.github/workflows/ci-windows.yml` while keeping core gate files `qa.config.json`, `.qa/**`, `.github/workflows/qa-gate*.yml` un-bypassable).
- Interactive security level prompt on TTY `install` (and `--security strict|balanced|relaxed` flag).
- `docs/human-workflow.md` for solo/non-technical users.
- `docs` config (opt-in, zero effect when absent) for a machine-checked single source: atomic notes (`docs.notesDir`) with `id/status/owner/last_verified/verified_by`, index sync (`docs.index`), token budget, and `docs.canonical` values that other docs must link to instead of copying. Rules `N001`–`N009` run inside `check` (and `doctor` adds a `docs` row); `docs lint` reports them directly.
- `qa.mjs docs pack [--area] [--task] [--files] [--budget N] [--json]`: deterministic, token-bounded slice of the notes matching the current diff/area/task plus the active profile commands.
- Docs ambiguity gate `N010`–`N012`: notes sharing `topic` are ordered by `last_verified` (newer wins, `N010` warn on the older); `supersedes`/`superseded_by` links resolve precedence (`N011` warn if the replaced note is still active); equally fresh contenders, supersede cycles or multiple live replacements are `N012` (error, unresolved).
- `qa.mjs docs qa [--area] [--task] [--files] [--budget N] [--json]`: Q&A decision sheet ("which note should I follow?" + one answer per current rule + stale list). Stale, superseded and unresolved notes are withheld from answers; exits `1` while any topic is unresolved.
- `docs pack` now prints `Decisions (Q&A)` from the same analysis and withholds stale/superseded/unresolved notes (`skipped` count); `N001`–`N012` checked by `docs lint`/`check`.
- `docs/single-source.md`: config, note frontmatter, canonical semantics, commands.
- Flaky rerun protocol (`X002`): with `flakes.rerun > 0`, a failing command is retried; if every rerun passes the result is `FLAKY` with exit-code evidence and saved log, otherwise `X001`/`FAIL`. Default `rerun: 0` keeps the old single-run behavior.
- `C006`: active targets with `verification: manual` now emit a warning and the verdict `UNVERIFIED` instead of a plain `PASS`.
- `doctor` rows `config.fields` (unknown keys from `validateConfigWarnings`) and `ci.deps` (`--run` workflow without dependency install).
- `update` prints engine/install notes, validates existing `qa.config.json`, and backs up `qa.config.json`, `AGENTS.md`, `CLAUDE.md`, IDE settings/rules/skills/plugins in `.qa/run/backup-<ts>/`.
- `verdict.test.mjs` (10 tests): verdict states, agent output, conditional `C002`, flaky reruns, config validation, update safety.
- `parseFrontmatter` now parses inline arrays (`[a, b]`) and block lists (`- item`) in addition to scalars.
- `context --active --json` for agents (active areas only, omitting `sources`, `capabilities`, `orphanAreas`, and `task.note`).
- `.qa/run/checks/<ts>-<hash>.txt` (max 5) and `.qa/run/last-check.txt` (plain copy) on `check --run`, plus `.qa/run/last-install.json`.
- `C003` (`gateWaivers`) explicitly excludes `.qa/` and `*.md`/`*.mdx`/`*.txt`/`*.rst`/`*.adoc`.
- `doctor` repairs legacy `$CLAUDE_PROJECT_DIR` hook commands with a warning.

### Fixed
- **Waves done/rotation safety:** `waves done --id <waveId>` no longer force-marks unfinished tasks `"done"`; it refuses (exit 1, file untouched) while any task is unfinished and lists the task ids. New `waves task-done --wave <waveId> --task <taskId>` marks a single finished task; `waves done` preserves an existing `doneAt` unless `--done-at` is passed. `waves rotate` remains manual-only and never changes statuses; `check`, `lint`, `doctor`, hooks, and `update` never rotate or mark done. Rotation still requires `wave.status === "done"` and every task `"done"` (missing status counts as unfinished).
- `target` fallback inference from changed file extensions (`CTX-08`) plus `targetHint`.
- Doc-only areas (`docs/**`, `**/*.md`) no longer inherit the root `package.json` language (`CTX-09`).
- `orphanAreas` detects declared areas whose base paths do not exist (`CTX-10`).
- `install` no longer copies `skill/qa-gate/evals/` into target repos (`INS-02`).
- `formatReport` groups repeated findings by code (`FMT-01`).
- Workflow templates add `--verbose` to `check --ci --run`; unmodified `v0.2.0` workflows auto-upgrade by SHA1 match.
- Check artifacts (`.qa/run/last-check.txt`) are written for every non-JSON `check` run, not only `--run`, so `details:` is never stale. `last-check.txt` is written even for `PASS_STATIC_ONLY`.
- `verify.md` and `context.md` align with verdicts: `FLAKY`/`UNVERIFIED`/`PASS_STATIC_ONLY` are reported, never disguised as `PASS`; manual targets emit `C006`/`UNVERIFIED`.

## 0.2.0

### Fixed
- **Hook never fired on Linux/macOS.** The POSIX adapter quoted the whole string `.qa/qa.mjs hook pre-tool` as one shell word, so Node exited 1 (non-blocking) and every gate was bypassed. The command is now `node .qa/qa.mjs hook ...` on every platform.
- **`doctor` reported a false green.** It called Node on the script directly. It now runs the exact command stored in `.claude/settings.json` through a shell.
- **`install`/`init` did not repair old settings.** Hook commands written by 0.1.0 are rewritten; the merge stays idempotent.
- **Bash hook bypasses.** Token-aware analysis replaces regex-only rules: `git commit -n/-nm/-anm`, `;` inside a message, `git -c core.hooksPath=...`, `git config core.hooksPath`, `HUSKY=0`/`SKIP=`, `bash -c`, `git push +ref / -fu / --mirror`, writes to protected paths via `python`/`node`/`dd`/`truncate`, `rm -rf ..`. Legit commands that mention these words in a message are no longer blocked.
- Protected paths match case-insensitively (macOS/Windows).
- Stop hook no longer loops forever once the retry budget is spent (releases with a loud message when `stop_hook_active`).

### Changed
- `SKILL.md` rewritten: core loop first, reasons for each rule, "what a pass does not mean" (`C002`, manual targets, engine unavailable), false-positive protocol, one language. New `references/verify.md` (repro-first, spec-derived tests, flaky handling, honest "not verified").
- AGENTS block: "A hook denial is final: do not route around it."

### Added
- Tests HK-01..HK-06 (76 total). Five of them fail on 0.1.0 by design.
- `skill/qa-gate/evals/`: four cases in skill-creator format (with/without-skill comparison). Fixtures validated; model runs not executed.
