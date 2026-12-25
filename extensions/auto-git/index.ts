/**
 * auto-git.ts — 干活的目录没有 git 仓库时自动 git init
 *
 * 目的：被要求干活的目录常常不是 git 仓库，改坏了没有 diff 可看、没有回退点。
 * 检查三处：
 *   ① 会话启动时的 cwd（ctx.cwd）
 *   ② write / edit 的目标文件所在目录（新建文件的父目录会按 write 的行为先建出来）
 *   ③ bash / powershell 命令里的 cd、chdir、Set-Location、sl 目标（只认字面路径；win32 下 Git Bash 的 /c/… 与 /tmp/… 会换算）
 * 命中「不是仓库」就 git init；同一个目录每个会话只检查一次。
 *
 * 默认只建仓库：不自动 commit（需要身份，还可能把密钥提交上去）。
 * .gitignore 只在目录里还没有这个文件、且 ignore 清单非空时写一份——随包的 auto-git.json 带了
 * .env / node_modules/ / *.log / *.pem / *.key，新装的机器开箱就有一份兜底；已有文件永不改写。
 *
 * 不想自动 git 化的目录，全部由 auto-git.json 的 deny 决定，随时手改、下一次目录检查就重读：
 *   "deny": ["${PI_CODING_AGENT_DIR}/../../workspace", "~/scratch"]
 * 一个条目管整棵子树：命中的目录及其所有子目录都不 git init，改为提示
 *   auto-git: git init blocked in <目录> — deny list covers <命中的配置项>
 * 写绝对路径最稳（相对路径按当前进程 cwd 解析），正反斜杠都行，~ 会展开；
 * 环境变量占位符 ${VAR} 与 %VAR% 都支持（读当前进程环境）：变量未设 / 为空、或展开后仍残留占位符，
 * 该条目失效（不静默放过），/auto-git status 逐条按索引报出：deny[i] 解析失败: …
 *
 * 另有内置保护位置（配置里写不写都不碰）：盘根、家目录、临时目录、Windows / Program Files /
 * ProgramData、pi 自己的配置目录（PI_CODING_AGENT_DIR）、node_modules 和 .git 内部。
 * 会话内可用 /auto-git allow <目录> 临时放行（压过 deny），/auto-git status 会列出 deny 清单。
 *
 * 明确不做：不碰已有仓库（含祖先目录里的仓库）、不改写仓库内容、不装钩子、不做 GC 之类维护。
 */

import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "../lib/host.ts";
import { CONFIG_DENY_PREFIX, CONFIG_PATH as LEGACY_CONFIG_PATH, DEFAULT_CONFIG, createConfigReader, ensureRepoAsync, expandDenyEntries, expandDenyEntry, expandUserPath, loadConfig, pathKey, setGitEnabledOverride, type AutoGitConfig } from "../lib/repo-ensure.ts";

// 测试与既有调用方仍从 auto-git.ts 取这些名字
export * from "../lib/repo-ensure.ts";

/* ── 候选路径 ────────────────────────────────────────────────────────────
 * 「什么时候、对哪个目录调用 ensureRepo」——只有这一个扩展需要，就住在同一个文件里。
 * 全部是纯函数：不碰 pi、不碰文件系统（除了读环境与平台判断）。
 */

/** 用户配置：agent 目录，升级/重装包都不碰。 */
export function autoGitUserConfig(env: NodeJS.ProcessEnv = process.env): string {
	const dir = env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
	return join(dir, "auto-git.json");
}

/** 显式环境变量优先，否则 agent 目录。 */
export function autoGitConfigPath(env: NodeJS.ProcessEnv = process.env): string {
	return env.AUTO_GIT_CONFIG || autoGitUserConfig(env);
}

export type LegacyConfigMigration = { from: string; to: string; ok: boolean; error?: string };

/**
 * 把旧版包内配置搬到 agent 目录。
 *
 * 只在 agent 配置不存在、包内旧配置存在且内容**不是纯默认值**时动手：随包示例会随版本更新，
 * 复制它只会把旧默认冻结在用户目录。先写同目录临时文件再 rename；并发会话已经搬完时，
 * 目标已存在也按成功处理。包内旧文件不删，迁移失败时它仍是唯一可读的配置。
 */
export function migrateLegacyConfig(
	from: string = LEGACY_CONFIG_PATH,
	to: string = autoGitUserConfig(),
): LegacyConfigMigration | undefined {
	if (from === to || existsSync(to) || !existsSync(from)) return undefined;
	let problem: Error | undefined;
	const legacy = loadConfig(from, (error) => { problem = error; });
	if (problem) return undefined;
	if (JSON.stringify(legacy) === JSON.stringify(DEFAULT_CONFIG)) return undefined;
	let tmp: string | undefined;
	try {
		mkdirSync(dirname(to), { recursive: true });
		tmp = `${to}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
		copyFileSync(from, tmp);
		renameSync(tmp, to);
		return { from, to, ok: true };
	} catch (error) {
		if (tmp !== undefined) {
			try {
				rmSync(tmp, { force: true });
			} catch {
				/* 清不掉也只是留一个临时文件，不影响读取 */
			}
		}
		if (existsSync(to)) return { from, to, ok: true };
		return { from, to, ok: false, error: String(error) };
	}
}

const PATH_TOKEN = /^(?:"([^"]+)"|'([^']+)'|([^\s;&|()<>]+))$/;

function takePath(rest: string): string | undefined {
	const match = PATH_TOKEN.exec(rest.trim());
	const raw = (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
	if (!raw) return undefined;
	// 开关（-C / --cwd / /d）和变量、通配符都解析不出确定目录，跳过。
	if (/^[-]/.test(raw) || /[$`*?%]/.test(raw)) return undefined;
	// 斜杠开头：win32 下 Git Bash / MSYS 的路径可换算（/c/… → C:\…、/tmp/… → 临时目录），其余仍丢弃。
	if (raw.startsWith("/")) {
		if (process.platform === "win32") {
			const drive = /^\/([a-zA-Z])(\/.*)?$/.exec(raw);
			if (drive) {
				const rest = (drive[2] ?? "").split("/").filter(Boolean).join("\\");
				return `${drive[1].toUpperCase()}:\\${rest}`;
			}
			const tmp = /^\/tmp(?:\/(.*))?$/.exec(raw);
			if (tmp) {
				const rest = (tmp[1] ?? "").split("/").filter(Boolean).join("\\");
				return rest ? `${tmpdir()}\\${rest}` : tmpdir();
			}
		}
		return process.platform === "win32" ? undefined : raw;
	}
	return raw;
}

/** 只认字面路径的 cd / chdir / Set-Location / sl；变量、通配符、开关一律跳过（win32 下 Git Bash 的 /c/… /tmp/… 例外，换算成盘符/临时目录）。 */
export function commandDirs(command: string, cwd: string): string[] {
	const dirs: string[] = [];
	let quote: string | undefined;
	let start = 0;
	let current = cwd;
	for (let i = 0; i <= command.length; i++) {
		const ch = command[i];
		if (ch === "\"" || ch === "'") {
			if (quote === ch) quote = undefined;
			else if (!quote) quote = ch;
			continue;
		}
		if (ch === "`" || ch === "^" || (ch === "\\" && /[\\"';&|()<>#\r\n$]/.test(command[i + 1] ?? ""))) return [];
		if (quote) continue;
		const and = ch === "&" && command[i + 1] === "&";
		if (!and && /[|&()<>#{}]/.test(ch ?? "")) return [];
		if (ch !== undefined && ch !== "\n" && ch !== ";" && !and) continue;
		const part = command.slice(start, i).trim();
		const match = /^(?:cd|chdir)(?:\s+\/d)?\s+(.+)$|^(?:set-location|sl)(?:\s+-literalpath|\s+-path)?\s+(.+)$/i.exec(part);
		if (match) {
			const raw = takePath(match[1] ?? match[2]);
			if (!raw) return [];
			current = expandUserPath(raw, current);
			dirs.push(current);
		} else if (/^(?:cd|chdir|set-location|sl|pushd|popd)(?:\s|$)/i.test(part)) {
			return [];
		}
		if (and) i++;
		start = i + 1;
	}
	return quote ? [] : dirs;
}

/** write / edit 给父目录；shell 给 cd 目标。其余工具没有确定的落点，返回空。 */
export function candidateDirs(toolName: string, input: unknown, cwd: string): string[] {
	const args = (input ?? {}) as Record<string, unknown>;
	if (toolName === "write" || toolName === "edit") {
		const target = typeof args.path === "string" ? args.path.trim() : "";
		return target ? [dirname(expandUserPath(target, cwd))] : [];
	}
	if (toolName === "bash" || toolName === "shell" || toolName === "powershell") {
		const command = typeof args.command === "string" ? args.command : "";
		return command ? commandDirs(command, cwd) : [];
	}
	return [];
}

/**
 * 「本次涉及的文件」：只 write / edit 有确定目标。给 ensureRepo 的 paths 用，
 * 初始提交就只收这一份改动，不会是整个目录。
 *
 * 注意 tool_call 跑在文件落盘**之前**：这里的路径经常还不存在，ensureRepo 会自己过滤，
 * 显式路径筛空会跳过首提；shell 只有目录，没有文件范围。
 */
export function candidateFiles(toolName: string, input: unknown, cwd: string): string[] {
	const args = (input ?? {}) as Record<string, unknown>;
	if (toolName !== "write" && toolName !== "edit") return [];
	const target = typeof args.path === "string" ? args.path.trim() : "";
	return target ? [expandUserPath(target, cwd)] : [];
}

/** /auto-git status 的输出行；处理器只负责 notify。 */
function statusLines(config: AutoGitConfig, enabledOverride: boolean | undefined, checked: Set<string>, created: string[], configPath: string): string[] {
	const display = (dir: string) => dir.replace(/\\/g, "/");
	const denyLines = config.deny.length
		? config.deny.slice(0, 8).map((entry, i) => {
			const state = expandDenyEntry(entry);
			if (state.value === undefined) return `deny[${i}] 解析失败: ${state.reason}（条目失效，占位符写法见 auto-git.json 的 _help）`;
			let marker = "unavailable";
			try {
				marker = statSync(expandUserPath(state.value), { throwIfNoEntry: false }) ? "exists" : "missing";
			} catch { /* e.g. inaccessible drive */ }
			return state.value === entry ? `deny[${i}]: ${entry} (${marker})` : `deny[${i}]: ${entry} → ${state.value} (${marker})`;
		})
		: [`deny list: none — add directories to "deny" in auto-git.json to block auto git init`];
	if (config.deny.length > 8) denyLines.push(`deny list: +${config.deny.length - 8} more`);
	const lines = [
		`auto-git: enabled=${config.enabled}${enabledOverride === undefined ? "" : " (session override)"} commit=${config.commit} initialBranch=${config.initialBranch || "(git default)"} ignore=${config.ignore.length} deny=${config.deny.length}`,
		...denyLines,
		`This session: ${checked.size} director${checked.size === 1 ? "y" : "ies"} checked, ${created.length} initialized`,
		created.length ? `Initialized: ${created.map(display).join(", ")}` : "Initialized: none",
		`Config: ${configPath.replace(/\\/g, "/")}`,
	];
	return lines;
}

// ── 扩展本体 ──────────────────────────────────────────────────────────────

export default function autoGit(pi: ExtensionAPI) {
	const readConfig = createConfigReader();
	let configFile = autoGitConfigPath();
	const configPath = () => process.env.AUTO_GIT_CONFIG || configFile;
	let config = DEFAULT_CONFIG;
	// 会话内的 on/off 只管本会话，不能被每次重读配置冲掉。
	let enabledOverride: boolean | undefined;
	let previousFile: AutoGitConfig | undefined;
	const refresh = (force = false, onError?: (error: Error) => void): AutoGitConfig => {
		const file = readConfig(configPath(), force, onError);
		if (previousFile !== file) {
			previousFile = file;
			for (const key of configDenied) {
				checked.delete(key);
				notified.delete(key);
			}
			configDenied.clear();
		}
		config = enabledOverride === undefined ? file : { ...file, enabled: enabledOverride };
		return config;
	};
	const checked = new Set<string>();
	// 已确认目录的 raw 路径 → realpath 比较键：稳态下 write/edit/bash 每次 tool_call 都免再同步 realpath。
	// 只缓存已有结论的目录（缺失目录可能下次才建出来）；session_start / forget 清空。
	const keyCache = new Map<string, string>();
	const configDenied = new Set<string>();
	let pending = new Map<string, Promise<void>>();
	const allowed = new Set<string>();
	const denied = new Set<string>();
	const notified = new Set<string>();
	const created: string[] = [];

	const notify = (ctx: ExtensionContext, text: string, level: "info" | "warning") => {
		try {
			ctx.ui?.notify?.(text, level);
		} catch {
			/* notify 是可选能力：无头调用方 ctx.ui 为 undefined，这里的错误不能阻断目录检查 */
		}
	};

	const display = (dir: string) => dir.replace(/\\/g, "/");

	const handle = async (dir: string, ctx: ExtensionContext, create = false, paths?: string[]) => {
		if (!dir) return;
		let key = keyCache.get(dir);
		if (key !== undefined) {
			if (checked.has(key) && !configDenied.has(key)) return;
		} else {
			try {
				key = pathKey(dir);
			} catch {
				return;
			}
		}
		const cachedKey = key;
		const active = pending.get(cachedKey);
		if (active) {
			if (checked.has(cachedKey)) keyCache.set(dir, cachedKey);
			return active;
		}
		if (!refresh().enabled || checked.has(cachedKey)) {
			if (checked.has(cachedKey)) keyCache.set(dir, cachedKey);
			return;
		}
		const sessionPending = pending;
		const operation = checkDirectory(dir, cachedKey, ctx, create, paths, sessionPending);
		sessionPending.set(cachedKey, operation);
		try {
			await operation;
			if (checked.has(cachedKey)) {
				if (keyCache.size >= 1024 && !keyCache.has(dir)) {
					const oldest = keyCache.keys().next();
					if (!oldest.done) keyCache.delete(oldest.value);
				}
				keyCache.set(dir, cachedKey);
			}
		} finally {
			sessionPending.delete(cachedKey);
		}
	};

	const checkDirectory = async (dir: string, key: string, ctx: ExtensionContext, create: boolean, paths: string[] | undefined, sessionPending: typeof pending) => {
		// deny 条目先在消费层做占位符展开再交给 ensureRepo：失效条目被剔除，/auto-git status 按索引报出（不静默放过）。
		const { entries: denyEntries } = expandDenyEntries(config.deny);
		const result = await ensureRepoAsync(dir, { ...config, deny: denyEntries }, { allow: allowed, deny: denied, create, paths });
		if (pending !== sessionPending) return;
		// 只缓存「有结论」的。missing（目录还没建出来）是暂时的：模型下一步 write 就会把它建出来，
		// 提前写进 checked 会让这个目录整个会话都得不到 .git。failed / no-git 是环境级状态，
		// 留着缓存——否则每次工具调用都要白起一个 git 子进程。
		if (result.action !== "missing") checked.add(key);
		if (result.action === "initialized") {
			created.push(result.dir);
			let suffix = "";
			if (result.commit?.ok) suffix = " (with an initial commit)";
			else if (result.commit) suffix = ` (initial commit skipped: ${result.commit.detail})`;
			notify(ctx, `auto-git: initialized a git repository in ${display(result.dir)}${suffix}`, "info");
			return;
		}
		if (notified.has(key)) return;
		if (result.action === "denied") {
			notified.add(key);
			const byConfig = result.reason?.startsWith(CONFIG_DENY_PREFIX);
			if (byConfig) configDenied.add(key);
			const level = byConfig ? "info" : "warning";
			notify(ctx, `auto-git: git init blocked in ${display(result.dir)} — ${result.reason}`, level);
		} else if (result.action === "no-git") {
			notified.add(key);
			notify(ctx, "auto-git: git is not on PATH — no repository was created", "warning");
		} else if (result.action === "failed") {
			notified.add(key);
			notify(ctx, `auto-git: git init failed in ${display(result.dir)} — ${result.detail}`, "warning");
		}
	};

	pi.on("session_start", async (_event, ctx) => {
		enabledOverride = undefined;
		setGitEnabledOverride(ctx.sessionManager, undefined);
		const userPath = autoGitUserConfig();
		const hasUser = existsSync(userPath);
		const migration = !process.env.AUTO_GIT_CONFIG && !hasUser ? migrateLegacyConfig(LEGACY_CONFIG_PATH, userPath) : undefined;
		if (migration?.ok) {
			configFile = migration.to;
			notify(ctx, `auto-git: 旧版包内配置已迁移到 ${display(migration.to)}`, "info");
		} else {
			configFile = process.env.AUTO_GIT_CONFIG || (hasUser ? userPath : existsSync(LEGACY_CONFIG_PATH) ? LEGACY_CONFIG_PATH : userPath);
			if (migration !== undefined && !migration.ok) {
				notify(ctx, `auto-git: 旧版包内配置迁移失败（${migration.error ?? "unknown"}）；请手动把 ${migration.from} 改到 ${migration.to}`, "warning");
			}
		}
		let problem: Error | undefined;
		refresh(false, (error) => {
			problem = error;
		});
		// 配置读坏必须说出来：静默回落 defaults 意味着 deny 清单变空、enabled 仍为 true，
		// 于是本该受保护的位置会静默收到一个 `git init`。
		if (problem) {
			notify(
				ctx,
				`auto-git: config broken (${configPath()}): ${problem.message}; using defaults (deny empty, enabled=${DEFAULT_CONFIG.enabled})`,
				"warning",
			);
		}
		checked.clear(), configDenied.clear(), allowed.clear(), denied.clear(), notified.clear(), created.length = 0;
		keyCache.clear();
		pending = new Map();
		await handle(ctx.cwd, ctx);
	});

	pi.on("session_shutdown", (_event, ctx) => {
		setGitEnabledOverride(ctx.sessionManager, undefined);
	});

	pi.on("tool_call", async (event, ctx) => {
		const create = event.toolName === "write" || event.toolName === "edit";
		// paths 只对新建仓库的初始提交生效（已有仓库走 already 分支，不碰它的 index）。
		const dirs = candidateDirs(event.toolName, event.input, ctx.cwd);
		if (dirs.length === 0) return;
		const touched = create ? candidateFiles(event.toolName, event.input, ctx.cwd) : undefined;
		for (const dir of dirs) await handle(dir, ctx, create, touched);
	});

	pi.registerCommand("auto-git", {
		description: "Show or toggle automatic git init for working directories",
		handler: async (args, ctx) => {
			const [action = "status", ...rest] = String(args ?? "").trim().split(/\s+/).filter(Boolean);
			const argument = rest.join(" ").trim();

			if (action === "on" || action === "off") {
				enabledOverride = action === "on";
				setGitEnabledOverride(ctx.sessionManager, enabledOverride);
				config = { ...config, enabled: enabledOverride };
				ctx.ui?.notify?.(`auto-git: ${config.enabled ? "enabled" : "disabled"} for this session (config file still says ${readConfig(configPath()).enabled ? "enabled" : "disabled"})`, "info");
				return;
			}
			if (action === "reload") {
				enabledOverride = undefined;
				setGitEnabledOverride(ctx.sessionManager, undefined);
				refresh(true);
				checked.clear();
				ctx.ui?.notify?.(`auto-git: config reloaded, enabled=${config.enabled} commit=${config.commit} deny=${config.deny.length}`, "info");
				return;
			}
			if (action === "allow" || action === "deny") {
				if (!argument) {
					ctx.ui?.notify?.(`usage: /auto-git ${action} <directory>`, "warning");
					return;
				}
				const key = pathKey(expandUserPath(argument, ctx.cwd));
				checked.delete(key);
				configDenied.delete(key);
				notified.delete(key);
				if (action === "allow") allowed.add(key), denied.delete(key);
				else denied.add(key), allowed.delete(key);
				ctx.ui?.notify?.(`auto-git: ${action === "allow" ? "allowed" : "denied"} ${key.replace(/\\/g, "/")} for this session`, "info");
				return;
			}
			if (action === "init") {
				const dir = argument ? expandUserPath(argument, ctx.cwd) : ctx.cwd;
				// 关掉时不能说「没事可做」——那是两件事。handle 的第一道就是 enabled，静默返回会让人
				// 以为命令没生效。
				if (!refresh().enabled) {
					ctx.ui?.notify?.("auto-git: disabled for this session — run /auto-git on first", "warning");
					return;
				}
				const key = pathKey(dir);
				checked.delete(key);
				const before = created.length;
				await handle(dir, ctx, false);
				// 用 created 的增量判断「刚建好」，不拿字符串比 dir：Windows 上大小写、斜杠、
				// 有无尾斜杠都能差一个字符，比出 false 就会在建好之后报「没事可做」。
				if (created.length === before && checked.has(key)) ctx.ui?.notify?.(`auto-git: nothing to do in ${display(dir)}`, "info");
				return;
			}
			if (action === "forget") {
				checked.clear(), notified.clear(), keyCache.clear();
				ctx.ui?.notify?.("auto-git: cleared this session's checked directories", "info");
				return;
			}
			if (action !== "status") {
				ctx.ui?.notify?.("usage: /auto-git [status|on|off|init <directory>|allow <directory>|deny <directory>|forget|reload]", "warning");
				return;
			}
			refresh();
			const lines = statusLines(config, enabledOverride, checked, created, configPath());
			ctx.ui?.notify?.(lines.join("\n"), "info");
		},
	});
}
