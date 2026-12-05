# darksoulseek

Discogs collection → Soulseek downloads → library filing. **Rust + Tauri + Vue**, one SQLite store, local only (`127.0.0.1`).

The legacy Electron/Node app was removed from `main`; the last snapshot lives on git branch **`electronjs`**.

## Install

Download the latest **macOS** DMG or **Windows** installer from [Releases](https://github.com/saint-james-fr/discogs_slskd/releases).
The desktop bundles its own slskd and ffmpeg, so there is no separate engine or media tool to install; the builds
are unsigned (see the release notes for the first-launch prompt).

The headless server ships as `darksoulseekd` tarballs and as `ghcr.io/saint-james-fr/darksoulseek` (the image
includes ffmpeg); see
[`deploy/README.md`](deploy/README.md).

## Develop

```bash
just check-changed   # see docs/agents/check-pipeline.md
just check
just dev-desktop    # Tauri app on an isolated dev store (see AGENTS.md)
just dev-web        # browser + daemon; add --scratch-db --scratch-library for throwaway data
```

Read [`AGENTS.md`](AGENTS.md) for invariants, commands, and what not to touch. Product terms: [`GLOSSARY.md`](GLOSSARY.md).