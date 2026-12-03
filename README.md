# pi-auto-git

Give Pi a safety net before it edits a directory: if the working directory is not a git repository, initialize one, and write a conservative `.gitignore` when none exists. Existing files are never committed automatically.

This is the companion package to [`pi-subagent`](https://github.com/cai7199/pi-subagent). The subagent extension uses the same repository logic before creating worker worktrees; installing `pi-auto-git` extends it to the main session.

## Install

Requires Pi 1.7 or newer and Node 22.19+.

```sh
pi install git:github.com/cai7199/pi-auto-git
```

After the npm release:

```sh
pi install npm:pi-auto-git
```

Restart Pi after installing. The extension checks three places:

1. the session `cwd` at `session_start`;
2. the parent directory of a `write` / `edit` target;
3. literal paths after `cd`, `chdir`, `Set-Location` or `sl` in shell commands.

A directory is checked once per session. Existing repositories, including ancestor repositories, are never touched.

## What it does

- `git init` in a non-repository directory.
- Writes a `.gitignore` only when the directory has none and the ignore list is non-empty.
- Leaves `commit` off by default. `commit: true` would run `git add -A` and promote every existing file to a trusted baseline — useful only when you really mean it.
- Refuses drive roots, the home directory, temp directories, Windows/system directories, Pi's own agent directory, `node_modules` and `.git` internals.

## Configuration

Default config path: `<agentDir>\auto-git.json` (`agentDir` is `PI_CODING_AGENT_DIR`, or
`%USERPROFILE%\.pi\agent`). The file shipped at `extensions/auto-git/auto-git.json` is the
bundled default and the legacy location, not the place to edit.

The legacy file is still read when no user config exists. On first start, a **customized** legacy
config is copied to the agent directory (old file kept as a backup); a legacy file that only
contains defaults is left alone so future bundled defaults still apply. Override either with
`AUTO_GIT_CONFIG`.

> Upgrading from 0.1.1: `pi update --extensions` resets the old package checkout before this
> version can migrate it. If you customized `extensions/auto-git/auto-git.json`, copy it to
> `<agentDir>\auto-git.json` **before** updating.

```sh
set AUTO_GIT_CONFIG=%USERPROFILE%\.pi\agent\auto-git.json
```

```json
{
  "schema": 1,
  "enabled": true,
  "commit": false,
  "initialBranch": "",
  "ignore": [".env", ".env.*", "node_modules/", "*.log", "*.pem", "*.key"],
  "deny": ["${PI_CODING_AGENT_DIR}/../../workspace", "~/scratch"]
}
```

| Key | Meaning |
| --- | --- |
| `enabled` | Master switch. |
| `commit` | Commit existing files after `git init`. Off by default; see the warning above. |
| `initialBranch` | Passed to `git init --initial-branch` when set. |
| `ignore` | `.gitignore` lines written only when the directory has no `.gitignore`. |
| `deny` | Directories whose entire subtree is never auto-initialized. Absolute paths or `~` are best; relative entries resolve against the process cwd. |

`deny` supports `${VAR}` and `%VAR%` placeholders from the current process environment. An unresolved placeholder disables that entry rather than silently dropping it; `/auto-git status` reports it by index.

Deny entries are machine-specific. Keep them in the agent config, not in a shared repository.

## Commands

| Command | Description |
| --- | --- |
| `/auto-git status` | Show the resolved config path, enabled state, ignore list and deny entries. |
| `/auto-git allow <dir>` | Temporarily allow a denied directory for this session. |

## Sharing config with pi-subagent

`pi-subagent` contains the same repository helper but looks for `auto-git.json` inside its own package. To share one deny list, point both at the same file:

```sh
set AUTO_GIT_CONFIG=%USERPROFILE%\.pi\agent\auto-git.json
```

Both packages honor `AUTO_GIT_CONFIG`. Without the override, `pi-auto-git` reads the agent file
while `pi-subagent` keeps its package fallback.

## Testing

```sh
npm install
npm test
npm run pack-check
```

`pack-check` packs the package, installs the tarball into a temporary directory, and loads the installed entry with Pi's jiti loader.

## Design notes

- Initialization is deliberately conservative: no hooks, no commits of existing files, no repository maintenance.
- A failed `git init` is reported once and does not block the edit.
- The same `repo-ensure.ts` implementation is shared with `pi-subagent`; the two packages carry byte-identical copies.

## License

MIT © 2026 cai7199
