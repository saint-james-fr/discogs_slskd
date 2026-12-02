# darksoulseek

Discogs collection → Soulseek downloads → library filing. **Rust + Tauri + Vue**, one SQLite store, local only (`127.0.0.1`).

The legacy Electron/Node app was removed from `main`; the last snapshot lives on git branch **`electronjs`**.

## Develop

```bash
just check-changed   # see docs/agents/check-pipeline.md
just check
just dev-desktop    # Tauri app on an isolated dev store (see AGENTS.md)
just dev-web        # browser + daemon reload, isolated dev store
just scratch        # fakes only, never touches live data
```

Read [`AGENTS.md`](AGENTS.md) for invariants, commands, and what not to touch. Product terms: [`GLOSSARY.md`](GLOSSARY.md).