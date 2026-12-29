---
name: qa-gate
description: Run QA gates before any code change is called done: bug fix, feature, refactor, dependency or test/config edit, commit or PR. Not for read-only questions or docs-only edits. Needs .qa/qa.mjs in the project.
---

# qa-gate

Gates run via `node .qa/qa.mjs` at zero LLM cost. They exist because you cannot grade your own work reliably. Treat the verdict as binding, except for the false-positive protocol below.

## Loop
1. Orient once per task: `node .qa/qa.mjs context --active --json` (use `context --json` only to debug detection); load each active area's `ref` (project standards) if set. Work only inside the reported `scope`/`area`. If a value is `unknown`, or you see `C005`/`C007`, stop and ask. Guessing a language, target or permission causes wrong-environment passes.
2. Fixing a bug or touching tests: read `references/verify.md` first.
3. Edit.
4. Verify: `node .qa/qa.mjs check --run`. Output: `qa-gate: <VERDICT> errors= warnings= ran=`, `ran:` (commands, exit codes), `not verified:` (why). Area `verify` (e.g. `ci.verify`) is a pre-flight check: fix the named file, don't rerun. Fix each error's cause; `explain <CODE>` only if unclear. After 3 attempts or the same findings twice, stop and report.
5. Report (below). Never say "done" without `qa-gate: PASS` from this turn; other verdicts are not a clean pass — report them as-is.

## Hard rules, and why
- Never edit protected paths (qa.config.json, .qa/**, CI workflows, .claude/settings*, CODEOWNERS): never write the checker's policy. Exception: `node .qa/qa.mjs scope add <globs...>` — append-only scope widening for the current task.
- Never delete, skip, `.only` or weaken a test, or lower a threshold: a green run you manufactured proves nothing.
- Add a dependency only if needed, confirm it exists, name it: invented packages are a supply-chain attack path.
- Never commit secrets or .env. Never use `--no-verify`, `core.hooksPath` or env switches that skip hooks.
- If a hook denies an action, do not rephrase or route around it (another command, script or tool). Tell the human what you needed and why.
- Stay in the active area: backend work stays out of frontend unless `check` activates both (contract change).
- Status changes: `node .qa/qa.mjs transition <machine> <from> <to>` must return ok.

## Docs single source
If `docs.notesDir` is set: run `node .qa/qa.mjs docs pack` (or `docs qa`) once; read only its output, not the docs tree. Follow only the winner in "Decisions (Q&A)"; `UNRESOLVED`/`STALE`: stop and ask the human, never pick a note yourself. Never copy a canonical value (`docs.canonical`) into docs; link its source. `N001`–`N012` are gate-owned. Cite followed note ids/topics in the report.

## Waves JSON
If `waves.file` is set: read `node .qa/qa.mjs waves show --active` instead of scanning long wave logs. Update `waves.json` (`waves add`/`waves task-done`/`waves done`; `waves done` refuses unfinished tasks); never edit `CHANGELOG.md` for waves—`waves rotate` (manual only) appends only fully-done stale waves (`W001`–`W003`). Preserve user text verbatim in its original language. Legacy `WAVES.md`: offer migration per `docs/waves.md`, preserving user details verbatim.

## Verdicts: quote verbatim, never shorten to PASS
- `PASS`: static gates + configured commands (profile + active area `verify`) ran and passed.
- `PASS_STATIC_ONLY`: static gates only (`--run` unused, no profile command applies, or `staticOnly`). Say "tests not run".
- `FLAKY`: a command failed once then passed every rerun (`X002`, `flakes.rerun`). Evidence, not a clean pass; root cause open.
- `UNVERIFIED`: `C006` manual target (mobile, desktop, embedded). Name the manual check a human must run.
- `FAIL`: errors > 0. Persistent command failure is `X001`; pass-then-fail reruns stay `FAIL`.
- Engine cannot run (node missing, `MODULE_NOT_FOUND`, silent hook): say so, run once from the project root, list what is unverified. Never substitute your own judgment for a verdict.
- **P003 (uncommitted config)**: warn, not error. Ask the human to commit `qa.config.json`; never commit it yourself.

## False positives
The scanners are heuristics. If a finding looks wrong, do not dodge it (split literals, rename, obfuscate). Report code, `file:line` and why. The human decides: `design.allow` and `secretAllow` are human-owned.

## References: load one each, only for the active area
Active area `ref` (may be a project file), language, platform, and target (only when `verification` is not `local`). Read `references/context.md` only if a context field is unclear. Never load a reference for an inactive area.

## Report: max 6 lines, in the human's language, codes verbatim
- Areas changed; files touched. New dependencies or none.
- Verdict line verbatim (`qa-gate: <VERDICT> ...`) and `ran:` commands/exit codes; if none ran, say why (`not verified:` / notes).
- Not verified: manual targets, skipped or flaky commands, docs/Q&A sources followed (`docs pack`/`docs qa` note ids or "none").
- Open risks, or "none".
