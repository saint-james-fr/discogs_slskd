# Git hooks (optional)

Off by default. Enable locally:

```bash
just hooks-on
```

Pre-commit runs **gitleaks** (if installed) and **`just check-staged`** (scoped to staged Rust/web paths — not the full gate). Disable with `just hooks-off`.