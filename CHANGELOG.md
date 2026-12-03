# Changelog

## 0.1.0 — 2026-12-03

First public release.

- Auto-initialize a git repository before Pi edits a directory.
- Conservative `.gitignore` creation; never overwrites an existing file.
- `commit: false` by default; existing files are never promoted to a baseline.
- Built-in protection for drive roots, home, temp, Windows/system directories, Pi's agent directory and `node_modules`.
- `deny` list with `${VAR}` / `%VAR%` expansion; `/auto-git status` and `/auto-git allow`.
- Shared `repo-ensure.ts` implementation with `pi-subagent`; `AUTO_GIT_CONFIG` lets both use one config.
- `pack-check` release self-check.
