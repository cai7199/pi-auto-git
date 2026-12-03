# Changelog

## 0.1.1 — 2026-12-03

- `npm test` now runs on Node 22 and Node 26; Node 26 removed `--experimental-transform-types`.
- `pack-check` auto-detects Pi's install tree under `~/.pi/agent/install/releases`, `PI_CODING_AGENT_DIR`, or `PI_RELEASES`.

## 0.1.0 — 2026-12-03

First public release.

- Auto-initialize a git repository before Pi edits a directory.
- Conservative `.gitignore` creation; never overwrites an existing file.
- `commit: false` by default; existing files are never promoted to a baseline.
- Built-in protection for drive roots, home, temp, Windows/system directories, Pi's agent directory and `node_modules`.
- `deny` list with `${VAR}` / `%VAR%` expansion; `/auto-git status` and `/auto-git allow`.
- Shared `repo-ensure.ts` implementation with `pi-subagent`; `AUTO_GIT_CONFIG` lets both use one config.
- `pack-check` release self-check.
