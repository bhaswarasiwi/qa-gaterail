# Human Workflow — Adding Waivers Without Editing JSON

The agent cannot edit `qa.config.json`. That is by design: the checker's
policy is human-owned. To add a waiver, run the CLI **from your terminal**
(not via the agent):

## Allow a design token finding (`F001`–`F004`)

```bash
node .qa/qa.mjs config allow-design \
  --file apps/web/src/components/modals/ExportReportModal.tsx \
  --code F001 \
  --reason "Standalone HTML template requires inline hex colors" \
  --owner "you@example.com"
```

Then commit:

```bash
git add qa.config.json
git commit -m "chore(qa): allow F001 in ExportReportModal"
```

## Allow a secret pattern

```bash
node .qa/qa.mjs config allow-secret \
  --file "apps/api/src/fixtures/**" \
  --reason "test fixtures contain fake keys"
```

## Allow a dependency

```bash
node .qa/qa.mjs config allow-dep \
  --name left-pad \
  --reason "required by legacy code, migration tracked in ISSUE-123"
```

## Allow a non-gate CI workflow (`protectedAllow`)

Core gate files (`qa.config.json`, `.qa/**`, `.github/workflows/qa-gate*.yml`) can never be unlocked, but you can allow non-gate workflows (like `ci-windows.yml`):

```bash
node .qa/qa.mjs config allow-protected \
  --file .github/workflows/ci-windows.yml \
  --reason "app CI workflow can be updated during build fixes"
```

## Show current waivers

```bash
node .qa/qa.mjs config show
```

## Remove a waiver

```bash
node .qa/qa.mjs config remove-allow --section design --file apps/web/x.tsx --code F001
```

## Why not edit `qa.config.json` directly?

- Hooks block the agent from editing it (`P001`) or calling `qa.mjs config` (`B001`).
- Manual edits are error-prone (JSON syntax, schema drift).
- The CLI validates before writing atomically, saves a backup at `.qa/run/qa.config.json.bak`, and appends an audit trail to `.qa/run/allow-audit.jsonl`.
- `check` treats uncommitted config changes in the worktree as `P003` (`warn`), not `P001` (`error`), so you can verify before committing—though you should commit soon to avoid confusion in multi-agent sessions.

## Widening task scope

`scope set` / `scope clear` replace the allow-list and stay human-only:

```bash
node .qa/qa.mjs scope set apps/** packages/** docs/** render.yaml
```

Agents may only widen **additively** — `scope add` appends new globs, dedupes,
never removes or reorders — so it is safe to grant in the agent's permission
prompt:

```bash
node .qa/qa.mjs scope add .env.example package.json
```

`scope add` is the cheap path out of `S001`. Keep it narrow: add only the paths
the current task genuinely needs, and let `scope set` reset the list per task.
Control files (`.qa/task.json`, `.qa/scope.json`, `qa.config.json`) are never
`S001` themselves — otherwise the documented fix would create a new blocker.

## Committing an intentional protected-path change

Protected paths (CI workflows, `.github/workflows/**`, `.qa/qa.mjs`) cannot be
edited by the agent. When **you** intentionally stage such a change, the
pre-commit hook would still fail `P001` — that is the deadlock. Declare the
intent from your own terminal:

```bash
git add .github/workflows/security.yml
QA_GATE_CHANGE=1 git commit -m "chore(ci): add SBOM job to security workflow"
```

`QA_GATE_CHANGE=1` only lowers severities (`P001` → `warn`, protected paths
exempt from `S001`); it never turns a failure into a pass. It cannot bypass the
engine's own file: `.qa/qa.mjs`, `qa.config.json` and `.claude/settings*.json`
stay `error` in a worktree even with the flag, and CI still enforces them.
The flag is also meaningful in CI on gate-change PRs (label/workflow input),
where human review is the source of trust.

Files written by `update`/`install` itself (`.qa/qa.mjs`, `.qa/.version`,
`.qa/adapters/**`, the installed `*/skills/qa-gate/**` dirs, and the adapter
policy files `.clinerules/qa-gate.md`, `.cursor/rules/qa-gate.mdc`,
`.opencode/plugin/qa-gate.js`) are the exception: the engine files are
auto-excused (`P003` warn) whenever their hash matches `.qa/.version`, and
skill/adapter files are excused from `S001` because those paths are protected —
a normal `git commit` after `update` needs no flag.
