<!-- qa-gate:start -->
## QA gate
- Before "done": `node .qa/qa.mjs check --run` must pass. On failure read `.qa/run/last-check.txt`, fix, re-run. Quote the verdict verbatim (`PASS`, `PASS_STATIC_ONLY`, `FAIL`, `FLAKY`, `UNVERIFIED`); never shorten one to `PASS`.
- Never edit protected paths (qa.config.json, .qa/, .github/workflows, .claude/settings*, .agents/hooks.json). Never skip, delete or weaken tests/thresholds. Never use --no-verify. A hook denial is final.
- Human-only commands (config, update, scope set/clear, task, install, init): ask the human, except append-only `scope add`. No new dependency, secret or .env unless required; name new deps.
- Stay in scope (.qa/scope.json); same findings after 3 attempts: stop and report. Details: skill `qa-gate`.
<!-- qa-gate:end -->
