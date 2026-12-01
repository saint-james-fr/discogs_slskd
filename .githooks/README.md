# Git hooks (optional)

```bash
git config core.hooksPath .githooks   # on
git config --local --unset-all core.hooksPath   # off
```

Pre-commit: gitleaks (if installed) + `just check-staged`.