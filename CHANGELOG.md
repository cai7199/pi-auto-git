# Changelog

## 0.1.3 — 2026-12-04

### Fixed

- The broken-config warning now names the path, the parse error, and the exact fallback: deny list empty, enabled still true.

## 0.1.2 — 2026-12-03

### Fixed

- User config now defaults to `<agentDir>/auto-git.json` instead of the package checkout.
  `pi update --extensions` resets the package directory, so editing `extensions/auto-git/auto-git.json`
  silently lost the deny list and other tuning on every update.
- A customized config left in the legacy package location is copied to the agent directory on the
  first start; the old file is kept as a backup. A legacy file containing only defaults is not
  copied, so future bundled defaults still apply. `AUTO_GIT_CONFIG` still overrides both.

> Upgrading from 0.1.1: `pi update --extensions` resets the old package checkout before 0.1.2 can
> migrate it. If you customized `extensions/auto-git/auto-git.json`, copy it to
> `<agentDir>/auto-git.json` **before** updating.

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
