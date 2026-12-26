# Docs Single Source (`docs`)

Goal: many agents read the repo; each must reach the same rule from the same place. Prose alone drifts, so the gate checks the docs graph the same way it checks code.

Everything here is **opt-in**: without a `docs` block in `qa.config.json`, `check` behaves exactly as before.

## 1. Config

```json
"docs": {
  "notesDir": "docs/notes",
  "index": "docs/INDEX.md",
  "maxAgeDays": 180,
  "maxNodeTokens": 900,
  "canonical": [
    {
      "id": "token.bg-canvas",
      "source": "apps/web/src/index.css",
      "key": "--bg-canvas",
      "docs": ["AGENTS.md", "docs/**/*.md"],
      "allow": []
    }
  ]
}
```

| Field | Default | Meaning |
|---|---|---|
| `notesDir` | none | Folder of atomic notes (`*.md`). Readme and `_`-prefixed files are ignored. |
| `index` | none | Markdown file that must link every note (relative links like `notes/UI-HDR-01.md`). |
| `maxAgeDays` | 180 | Active notes older than this get `N007` (warn). |
| `maxNodeTokens` | 900 | Notes over this get `N008` (warn). Split the node. |
| `canonical[]` | `[]` | Values owned by one source file. Docs must link, not copy. |

## 2. Notes

`docs/notes/UI-HDR-01.md`:

```markdown
---
id: UI-HDR-01
status: active
owner: frontend
last_verified: 2026-12-21
verified_by: apps/web/src/components/layout/Header.test.tsx
topic: ui.header-height
applies_to: [apps/web/src/components/layout/**]
tags: [fe, layout]
---
# Header height

App header is 4.5rem; sidebar is 72px collapsed / 260px expanded.
```

- `id`: `AREA-NAME-NN` (uppercase, at least one dash), unique (`N005`).
- `status`: `active | draft | superseded | archived`. Only `active`/`draft` notes are packed; `superseded`/`archived` are never packed.
- `owner`, `last_verified` (`YYYY-MM-DD`), `verified_by` are required (`N004`).
- `verified_by`: comma-separated repo paths to the tests that enforce the rule, or `manual`. Missing paths get `N006` (warn).
- `applies_to`: globs of code the rule governs. Used to match notes to a diff in `docs pack`.
- `tags`: area names and/or task ids. Used to match notes in `docs pack`.
- `topic`: optional stable subject key (e.g. `ui.header-height`). Active notes sharing a `topic` are potential conflicts; the gate decides precedence, never the agent.
- `supersedes`: id or list of ids this note replaces; `superseded_by`: the replacement note. Either direction resolves precedence even without a shared `topic`.
- Frontmatter accepts scalars, inline arrays (`tags: [fe, layout]`) and block lists.

`docs/INDEX.md` (one page; the only doc an agent reads first):

```markdown
# Notes index
- [Header height](notes/UI-HDR-01.md) — 4.5rem
- [Sidebar width](notes/UI-SIDEBAR-01.md) — 72/260px
```

## 3. Ambiguity: which note to follow (Q&A)

When two notes could govern the same thing, the gate never lets an agent pick:

1. **Explicit supersede link** (`supersedes` / `superseded_by`) wins regardless of topic. If the replaced note is still `active`/`draft`, `N011` warns; only the replacement is authoritative.
2. **Same `topic`, different `last_verified`**: the newer note wins (`N010` warn on the older note). The older note is withheld from `docs pack`/`docs qa` even while it is still marked `active`.
3. **Same `topic`, same newest `last_verified`**: unresolved → `N012` (error). All contenders are withheld; `docs qa` puts the question under **Must ask the human — do not guess** and exits `1`; `check` fails so commands are skipped.
4. **Supersede cycle** (A supersedes B and B supersedes A) or multiple live replacements for one note: `N012`, unresolved.
5. **Stale note** (`last_verified` older than `maxAgeDays`): `N007`; withheld from answers and listed as `STALE — re-verify via <verified_by>`.

`docs pack` prints the short form as `## Decisions (Q&A)` before the notes; `docs qa` prints the full sheet:

```text
# qa-gate Q&A — area=fe (4 questions, ≈180/1200 tokens)

## Must ask the human — do not guess
- Q: Which note should be followed for topic `ui.modal`? A: UNRESOLVED — UI-MODAL-01, UI-MODAL-02 are equally fresh (2026-12-21). Ask the human; do not guess.

## Which note to follow
- Q: Which rule governs topic `ui.header-height`: UI-HDR-02 or UI-HDR-01? A: Follow UI-HDR-02 (last_verified 2026-12-21); UI-HDR-01 is older — do not follow.

## Stale — do not rely without re-verification
- Q: Is UI-OLD-01 still valid? A: STALE — last_verified 2026-01-01 is older than 180 days; re-verify via src/a.test.ts before relying on it.

## Answers — current rules
- Q: What is the rule for `ui.header-height`? (UI-HDR-02; status=active; last_verified=2026-12-21; verified_by=src/a.test.ts)
  A: App header is 4.5rem; sidebar is 72px / 260px.
```

Unresolved topics (including cycles) are always listed because they block authoritative docs; resolved/stale entries are filtered to the active area/files/task. Withheld notes are reported as `… N note(s) withheld`.

## 4. Canonical values

A literal that exists in exactly one source file must not be restated elsewhere.

- `source` is read as text; every occurrence of `key` followed directly by a value (`--bg-canvas: #E7EEF8`, or ``| `--bg-canvas` | `#E7EEF8` |``) contributes to the allowed set.
- Every doc matched by `docs` is scanned the same way:
  - same value → `N002` (warn): duplicate; replace with a link to `source`.
  - different value → `N003` (error): drift; the source wins.
  - source file or key missing → `N001` (error).
- `allow` lists doc globs exempt from `N002`/`N003` (legacy docs). Prefer fixing the doc over adding an allow entry.

Prose that merely mentions the key (`var(--bg-canvas)`, `` `--bg-canvas` instead of `#fff` ``) is ignored: only separators (`` ` ``, `*`, `|`, whitespace, `:`, `=`) may sit between key and value.

## 5. Commands

```bash
node .qa/qa.mjs docs lint                 # N001–N012 for the whole repo; exit 1 on errors
node .qa/qa.mjs docs lint --verbose       # one line per finding
node .qa/qa.mjs docs lint --json

node .qa/qa.mjs docs pack                 # pack for the current worktree diff
node .qa/qa.mjs docs pack --area fe --task QA-18c --budget 900
node .qa/qa.mjs docs pack --files apps/web/src/Header.tsx --json

node .qa/qa.mjs docs qa                   # Q&A decision sheet for the current diff
node .qa/qa.mjs docs qa --area fe --task QA-18c --budget 900   # exit 1 while a topic is unresolved
```

- `check` runs `docs lint` on every invocation (including `--ci`), so stale/duplicated docs fail the gate like code findings.
- `doctor` adds a `docs` row when `notesDir` or `canonical` is configured.
- `docs pack` is deterministic and bounded: it selects `active`/`draft` notes whose `applies_to` matches the changed files (`+3`), whose `tags` match active areas (`+2`), or whose `tags` match `--task` (`+4`), sorted by score then `last_verified`; notes are added until `--budget` tokens (default 1200) is reached. It also lists the deduped commands of the active profiles and active area `verify` commands (`<area>.verify`). Stale, superseded and unresolved notes are withheld and summarized in `Decisions (Q&A)`; `docs qa` prints the full Q&A sheet (default budget also 1200).

## 6. Rules

| Code | Sev | Meaning | Fix |
|---|---|---|---|
| `N001` | error | Canonical source/key missing or has no literal | Fix `docs.canonical` |
| `N002` | warn | Doc duplicates a canonical value | Link to `source` |
| `N003` | error | Doc value differs from source | Replace with link to `source` |
| `N004` | error | Note frontmatter invalid | Add `id`, `status`, `owner`, `last_verified`, `verified_by` |
| `N005` | error | Duplicate note id | Merge/rename; IDs are references |
| `N006` | warn | `verified_by` path missing | Point to the test or `manual` |
| `N007` | warn | Active note stale | Re-verify and update `last_verified` |
| `N008` | warn | Note over token budget | Split the node |
| `N009` | warn | Note not in index / dead note link | Update `docs/INDEX.md` |
| `N010` | warn | Active notes share a `topic`; older one is ambiguous | Follow the newer `last_verified`; mark the older note `superseded`/`archived` |
| `N011` | warn | Supersede link unknown, or replaced note still active/draft | Point at a real note; set old status to `superseded` |
| `N012` | error | Topic unresolved (equal freshness), supersede cycle, or multiple live replacements | Ask the human which note wins; do not guess |

## 7. Wiring into `AGENTS.md`

Keep it to the router line, not essays:

```markdown
- Docs: read `docs/INDEX.md`; for a change run `node .qa/qa.mjs docs pack` and read only the returned notes. Never copy canonical values (`qa.config.json` → `docs.canonical`); link to the source.
```

The gate owns the checks; the skill (`SKILL.md`, "Docs single source") already tells agents to run `docs pack` when `docs.notesDir` is configured.
