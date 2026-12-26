# Upgrading `qa-gaterail`

## From `0.2.0` → `0.3.0` (One-Time Upgrade)

Engine `0.2.0` does not include the `update` command. Run `install` from the updated kit once:

```bash
cd /path/to/qa-gaterail && git pull
cd /path/to/app
node /path/to/qa-gaterail/engine/qa.mjs install --target . --ide auto
node .qa/qa.mjs doctor
git add -A && git commit -m "chore(qa): upgrade to 0.3.0"
```

## From `0.3.0+` → Newer Releases

Once `.qa/.version` is present, upgrade in-place with automatic backup to `.qa/run/backup-<ts>/`:

```bash
# Preview changes without writing
node .qa/qa.mjs update --from /path/to/qa-gaterail --dry-run

# Apply upgrade (preserves qa.config.json, .qa/scope.json, .qa/task.json)
node .qa/qa.mjs update --from /path/to/qa-gaterail
node .qa/qa.mjs doctor
git add -A && git commit -m "chore(qa): update qa-gaterail"
```

## Notes
- `update` is a human-only command (`B001` blocks agents from calling it).
- If `.qa/.version` is missing in a repo that already has `.qa/qa.mjs`, `update` assumes a pre-`0.3.0` installation (`0.0.0`) with a warning and upgrades safely.
- `qa.config.json`, `.qa/scope.json`, and `.qa/task.json` are never overwritten by `update` (`install` also never overwrites an existing `qa.config.json`).
- **Update safety:** all newer gates/features are opt-in and existing configs stay valid:
  - `docs` is inactive without a `docs` block; `flakes.rerun` defaults to `0`; `C002` fires only for active profiles with commands (docs-only/unmapped changes and `staticOnly: true` profiles are not blocked). `areas.<name>.verify` is optional and adds no findings to configs without it; `docs pack` only lists it when that area is active.
  - `update --dry-run` prints planned file changes, preserved files, and config check notes without writing anything.
  - `update` backs up `qa.config.json`, `AGENTS.md`, `CLAUDE.md`, IDE settings/hooks/rules/skills/plugins, and the engine to `.qa/run/backup-<ts>/`, then prints validation notes for the existing config against the new engine.
  - `doctor` reports `config.fields` (unknown keys) and `ci.deps` (workflow runs `--run` with a `TODO(human)` dependency-install placeholder) as warnings, never as failures. Replace the placeholder with your real install command (e.g. `npm ci`) so `--run` works in CI.
  - Installed skill copies (`.claude/`, `.opencode/`, `.agents/skills/qa-gate/`) are replaced from the kit (backed up first). Keep project-specific rules in a project-owned `profile.ref` file (for example `docs/qa/frontend.md`) or in `AGENTS.md` outside the managed `qa-gate` block; `context --active --json` exposes each active area's `ref`, `commands` keys, `gates`, `staticOnly`, and `verify` so agents can route without reading `qa.config.json`.
  - New agent output uses explicit verdicts: quote `qa-gate: <VERDICT> ...` verbatim (`PASS`, `PASS_STATIC_ONLY`, `FAIL`, `FLAKY`, `UNVERIFIED`).
