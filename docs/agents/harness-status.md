# Agent harness — shipped vs brainstorm

Source brainstorm: [2026-11-17-tooling-and-agent-harness-brainstorm.md](../brainstorms/2026-11-17-tooling-and-agent-harness-brainstorm.md).

| Item | Status |
|------|--------|
| `just check` / `check-changed` / `fix` / `test` / `scenario` | **Shipped** — see [check-pipeline.md](check-pipeline.md) |
| Worktree harness — `just worktree list/add/remove` | **Shipped** — see [concurrent-sessions.md](concurrent-sessions.md) |
| Cursor `format.sh`, `stop` → `check-changed` | **Shipped** |
| Scoped `.cursor/rules`, `AGENTS.md` | **Shipped** |
| Tauri `scratch` feature + peer `:5279` | **Shipped** — one-off in AGENTS.md, not a `just` recipe |
| UI **audit** harness (`web/audit.html` + `yarn dev`) | **Shipped** — see [verify-ui.md](verify-ui.md) |
| Git pre-commit / `check-staged` | **Removed** (too slow for default local flow) |
| CI (GitHub Actions) | **Shipped** — `.github/workflows/`, see [ci.md](ci.md) |
| `debug-bridge` (browser ↔ full IPC without daemon) | **Not built** — use audit mock or `just dev-web` |
| `darksoulseek-scenarios` skill | **Not built** — use nextest scenario one-liner in AGENTS.md + [testing rule](../../.cursor/rules/testing.mdc) |
| PR **corpus** job | **Shipped** — `scripts/check-corpus.sh` in `check-ci.sh` |
| `just logs --release` structured filter | **Not built** |

Update this table when harness behavior changes — one row per user-visible lever, not a second copy of `justfile`.