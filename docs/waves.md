# Structured Waves JSON & Deterministic Changelog Rotation

Keep active task waves small and machine-readable in JSON, and let `qa-gate` deterministically rotate older completed waves into `CHANGELOG.md` at zero LLM cost. **Rotation is explicit:** only `node .qa/qa.mjs waves rotate` moves waves; `check`, `waves lint`, `doctor`, hooks, and `update` never mark anything done and never rotate.

All tooling, CLI output, rules, and instructions are in English. **User-written wave content (`title`, `summary`, `tasks[].title`, `refs`) is preserved verbatim in the user's original language.**

## 1. Enable in `qa.config.json` (Opt-in)

```json
"waves": {
  "file": "docs/waves.json",
  "changelog": "CHANGELOG.md",
  "keepDone": 2,
  "maxDoneAgeDays": 14
}
```

| Field | Default | Meaning |
|---|---|---|
| `file` | `null` | Path to structured waves JSON. `null` disables wave gates. |
| `changelog` | `"CHANGELOG.md"` | Append-only changelog where rotated waves are written. |
| `keepDone` | `2` | Number of most recent fully-done waves kept in `waves.json`. |
| `maxDoneAgeDays` | `14` | Rotate done waves older than this many days even if within `keepDone`. |

## 2. `waves.json` Format (v1)

```json
{
  "version": 1,
  "waves": [
    {
      "id": "P17",
      "title": "Login refactor",
      "status": "active",
      "priority": 17,
      "doneAt": null,
      "summary": "Keep user text in its original language without translating or altering details.",
      "tasks": [
        { "id": "P17-1", "title": "Fix session check", "status": "done" },
        { "id": "P17-2", "title": "Add regression test", "status": "open" }
      ],
      "refs": ["apps/api/src/auth.ts"]
    }
  ]
}
```

- Wave `status`: `planned | active | done | blocked`.
- Task `status`: `open | active | done | blocked`.
- A wave is eligible for rotation **only** when `wave.status === "done"` and every task in `wave.tasks` (if any) is `"done"`. A missing task status counts as unfinished. Planned, active, blocked, or mixed waves (done wave with any unfinished task) are never rotated out.

## 3. Commands

```bash
node .qa/qa.mjs waves show --active                  # compact view of non-done waves
node .qa/qa.mjs waves show --json                    # full waves.json
node .qa/qa.mjs waves lint                           # validate schema (W001) & rotation readiness (W002)
node .qa/qa.mjs waves add --id P18 --title "Export CSV" --status active --priority 18
node .qa/qa.mjs waves task-done --wave P17 --task P17-1   # mark one finished task done
node .qa/qa.mjs waves done --id P17 --summary "Completed and verified"   # refuses while any task is unfinished
node .qa/qa.mjs waves rotate --dry-run               # preview what moves to CHANGELOG.md
node .qa/qa.mjs waves rotate                         # append stale done waves to CHANGELOG.md & trim waves.json
```

### Marking done & rotation safety (explicit only)

- Nothing in `check`, `waves lint`, `doctor`, hooks, or `update` sets a status to `"done"` or calls rotation. `W002` only warns that eligible waves are ready to rotate.
- `waves done --id <waveId>` **refuses** (exit 1, file untouched) while any task in that wave is not `"done"`, and lists the unfinished task ids. It never force-marks tasks. Mark each finished task with `waves task-done --wave <waveId> --task <taskId>` — normally by the agent that completed that task, or a human — then run `waves done`.
- `waves rotate` only appends already-eligible waves to `waves.changelog` and removes them from `waves.json`; it never changes the status of kept waves or their tasks. Unfinished tasks stay in `waves.json` with their status untouched.
- The engine cannot verify **who** ran a command or edited the JSON; only the agent that finished the task or a human should mark tasks/waves done. `docs/waves.json` is writable by agents on purpose (they update their own tasks).

## 4. Rules

| Code | Sev | Meaning | Fix |
|---|---|---|---|
| `W001` | error | Invalid `waves.json` (JSON, version, duplicate id, status) | Fix `waves.json` |
| `W002` | warn | Done waves exceed `keepDone` / `maxDoneAgeDays` | Run `node .qa/qa.mjs waves rotate` |
| `W003` | warn | Both `waves.file` and `waves.changelog` modified in the same diff | Update `waves.json` only and run `waves rotate` |

## 5. Migrating from Legacy `WAVES.md`

When upgrading a repo that still uses a Markdown file such as `WAVES.md` or `docs/WAVES.md`:
1. Ask the human to enable `"waves": { "file": "docs/waves.json", "changelog": "CHANGELOG.md", "keepDone": 2, "maxDoneAgeDays": 14 }` in `qa.config.json`.
2. Convert existing wave/task entries into `docs/waves.json` **preserving all user-written titles, summaries, and details verbatim in the original language**.
3. Run `node .qa/qa.mjs waves lint` and `node .qa/qa.mjs waves rotate --dry-run`.
4. Stop editing `CHANGELOG.md` directly for wave tasks—update `docs/waves.json` and run `waves rotate` instead.
