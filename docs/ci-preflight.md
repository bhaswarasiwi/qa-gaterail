# CI Pre-Flight Gates (`area.verify`, opt-in)

Pushing a broken workflow or package-manager setting burns GitHub Actions minutes and AI-loop tokens. Three cheap layers catch those mistakes before push; none replaces the real Linux CI test job.

## 1. Area `verify` command (engine feature)

Areas in `qa.config.json` accept an optional `verify` command string. It runs only when that area is active (changed files match `paths`) and `check --run` is used. Existing configs are unaffected until a `verify` key is added.

```json
"ci": {
  "paths": [".github/workflows/**", ".npmrc", "pnpm-workspace.yaml"],
  "verify": "node scripts/ci-lint.mjs"
}
```

Behavior:

- Validated by `validateConfig` (`C001` if not a non-empty string); declared in `schema/qa.config.schema.json`.
- No `profile` is required for the area (useful for config-only areas). It does not trigger `C007` (no language/profile detection).
- Command order: active profile commands first, then active areas' `verify` commands. Identical command strings run once; later duplicates add a `deduped command: ...` note.
- Results are recorded as `{ "area": "ci", "key": "verify", "code": 0, "ms": ... }` in `ran`, shown as `ci.verify=0` in `ran:` / summary output, and logged to `.qa/run/logs/area.ci.verify.log`.
- Failure emits `X001` and fails the verdict. `flakes.rerun` works on area commands too, with labels like `ci.verify`.
- An active area `verify` counts as an expected command (like a profile command), so `C002` does not fire when it runs. A profile-less area without `verify` still behaves as before: no commands, static-only note, no `C002`.
- `docs pack` lists active area `verify` commands in its `## Verify` section with the same `area.key` label.
- Not run: when the area is inactive, when `--run` is omitted, or when static errors already block commands. `PASS` requires at least one command to run; a CI change with no `--run` stays `PASS_STATIC_ONLY`.

## 2. Shipped linter template (`templates/ci-lint.mjs`)

Copy `templates/ci-lint.mjs` from the kit into your repo as `scripts/ci-lint.mjs` (human/agent with normal edit rights to `scripts/`), then register the `ci` area above. It is single-file, zero-dependency, offline, deterministic, and skips `.git`, `node_modules`, `dist`, `build`, `.qa`, and similar directories. Typical run: ~0.1s on a small repo.

```bash
node scripts/ci-lint.mjs              # human or CI direct run
node scripts/ci-lint.mjs --json       # machine-readable result
node .qa/qa.mjs check --run           # runs it through the active `ci` area
```

Exit code: `0` = no errors (warnings allowed), `1` = errors, `2` = bad CLI usage. Findings are sorted and printed as `FAIL|WARN <code> <file>:<line> <message>` followed by a `ci-lint:` summary.

| Code | Severity | Rule |
|---|---|---|
| `CI001` | error | Any `.npmrc` / `npmrc` (recursively) must not assign build-allowlist keys: `only-built-dependencies`, `onlyBuiltDependencies`, `allowBuilds` (scalar or `[]=` form). Comment lines are ignored. A scalar `only-built-dependencies=...` in `.npmrc` crashes older pnpm bundled in `pnpm/action-setup`; keep allowlists in `pnpm-workspace.yaml`. |
| `CI002` | error | `pnpm-workspace.yaml`: `allowBuilds` must be a mapping (`esbuild: true`, flow map `{ ... }`, or empty `{}`), not a list/scalar; `onlyBuiltDependencies` must be a list (`- esbuild` or `[esbuild, ...]`), not a mapping/scalar/null. |
| `CI003` | error | Workflow job with `services:` must resolve to a Linux runner. `runs-on: ${{ matrix.<key> }}` is expanded from `strategy.matrix`; any windows/macos leg or unresolvable runner fails. Container service containers are not supported on Windows/macOS runners. |
| `CI004` | error | Job running full or api tests must have a prior `pnpm -r build` (or `--recursive`/`run build`) command, so workspace `dist/` exists before tests. Same-step `&&` chains count when the build comes first; steps after the test do not count. |
| `CI005` | error | Job running full or api tests must declare a Postgres service (service name or `image:` containing `postgres`). |
| `CI006` | error | Job running full or api tests must have a prior `playwright install` command (`install-deps` alone does not count). |
| `CI007` | warn | DB/Playwright full suite is scheduled on a windows leg; run it on ubuntu. |

What counts as "full or api tests" (kept narrow to avoid flagging the infra-free Windows leg):

- Full tests: `pnpm test`, `pnpm run test`, `pnpm -r test` / `--recursive test`, root `pnpm --filter` wildcard/brace/`...` selectors, `pnpm exec vitest run` / `pnpm vitest run`.
- Api tests: `--filter` or `--dir`/`-C`/`--prefix` or `cd` context targeting `@scope/api`, `apps/api`, `packages/api`, or `api`; `vitest`/`jest`/`mocha` run in that context; `npm`/`yarn`/`bun` tests only when api-scoped.
- Not tests: specific non-api filtered tests such as `pnpm --filter @qa-audit/shared test` or `pnpm --filter @qa-audit/web test` (infra-free suites), filtered `build`/`db:migrate`/`db:seed`/`playwright install` commands, and `node .qa/qa.mjs check ... --run`.
- Test names/scripts with a suffix like `test:unit` count; `--if-present`, `--silent`, `-s`, `-w`, `--parallel`, `--stream` are ignored as flags.

The workflow parser handles a practical YAML subset (`jobs`, `runs-on`, `strategy.matrix` inline/block lists plus `include` `os:` entries, `services`, `steps` with scalar or block `run:`), not the full YAML spec.

## 3. Test-build guard (`pretest`, project-side)

Tests in `apps/api` import `@qa-audit/shared` through its built `dist/`; a fresh checkout has no `dist/`, so local and CI runs fail with `ERR_MODULE_NOT_FOUND` unless the workspace is built first. The kit cannot know your workspace layout, so add a small guard in project `package.json` files (human-owned):

- `apps/api/package.json` scripts:
  ```json
  "pretest": "pnpm --filter @qa-audit/shared build"
  ```
- Optionally also root `package.json` scripts: `"pretest": "pnpm --filter @qa-audit/shared build"` so a root `pnpm test` builds `shared` once before any package tests run.

pnpm 12.23.0 was verified locally to run `pretest` before `test` for `pnpm test` (`enable-pre-post-scripts` unset). If your pnpm config disables pre/post scripts, set `enable-pre-post-scripts=true` or call the build explicitly (`pnpm -r build`) before tests. This is a one-line script edit, not an AI loop: it makes local test runs match the CI sequence, which already runs `pnpm -r build` before `pnpm test`.

## 4. Real-project registration (for `D:\Automation\test-management-system`)

Protected files (`qa.config.json`, `.qa/`, `.github/workflows/**`) are human-owned; apply these yourself:

1. Copy the template into the repo as `scripts/ci-lint.mjs` (e.g. from the kit path `templates/ci-lint.mjs`).
2. Add to `qa.config.json` `areas`:
   ```json
   "ci": {
     "paths": [".github/workflows/**", ".npmrc", "pnpm-workspace.yaml"],
     "verify": "node scripts/ci-lint.mjs"
   }
   ```
3. Add the `pretest` script from section 3 to `apps/api/package.json` (and optionally root `package.json`).
4. Run `node scripts/ci-lint.mjs` directly and `node .qa/qa.mjs check --run` after touching CI files. Expect `ran: ci.verify=0` and `qa-gate: PASS ...`. A `ci-windows.yml` change should pass; reverting `.npmrc` to a scalar `only-built-dependencies=...` should fail with `CI001` before push.

## 5. Honest limits

- The linter is structural pre-flight, not a CI emulator. It cannot verify service-container networking, Docker image pulls, `playwright install --with-deps` system packages, browser launch, migrations/seeds, secrets/env wiring, or runner image drift. The ubuntu `test` job (Postgres service + `pnpm -r build` + Playwright install + `pnpm test`) remains the real integration proof.
- YAML parsing is a subset; exotic anchors, composite `uses` actions that run tests internally, expression-based `runs-on` beyond `matrix.<key>`, and scripts invoking tests through custom wrappers are not analyzed. Fail-closed applies only to `services:` jobs with unresolvable runners; the windows warning requires a resolved windows runner.
- `.npmrc` scanning is textual and skips comment lines; it does not evaluate variable expansion or package-manager config layering. It intentionally flags any assignment of the allowlist keys in `.npmrc`/`npmrc`, array syntax included.
- `verify` commands run arbitrary configured shell strings (same trust model as profile commands); they are deterministic/semi-deterministic checks, not a replacement for tests raised from the spec. Keep them fast (<1s) and offline.
