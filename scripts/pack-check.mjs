// 发布前自检：tgz → 干净安装 → 宿主 jiti 加载装出来的那份。
// 用法：node scripts/pack-check.mjs [--keep]
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageDir = dirname(dirname(fileURLToPath(import.meta.url)));
const keep = process.argv.includes("--keep");

function npm(args, cwd) {
	const runtime = dirname(process.execPath);
	const portable = join(runtime, "node_modules", "npm", "bin", "npm-cli.js");
	const [exe, argv] = existsSync(portable) ? [process.execPath, [portable, ...args]] : ["npm", args];
	const result = spawnSync(exe, argv, { cwd, encoding: "utf8", shell: process.platform === "win32" && exe === "npm" });
	if (result.status !== 0) {
		process.stderr.write(result.stdout ?? "");
		process.stderr.write(result.stderr ?? "");
		throw new Error(`npm ${args.join(" ")} 失败（exit ${result.status}）`);
	}
	return result.stdout ?? "";
}

function hostNodeModules() {
	const candidates = [];
	if (process.env.PI_HOST_NODE_MODULES) candidates.push(process.env.PI_HOST_NODE_MODULES);
	const releaseRoots = new Set([
		process.env.PI_RELEASES,
		process.env.PI_CODING_AGENT_DIR ? join(process.env.PI_CODING_AGENT_DIR, "install", "releases") : undefined,
		join(homedir(), ".pi", "agent", "install", "releases"),
		join(packageDir, "..", "..", "..", "pi-clean", "releases"),
	].filter(Boolean));
	for (const releases of releaseRoots) {
		if (!existsSync(releases)) continue;
		for (const name of readdirSync(releases).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) {
			candidates.push(join(releases, name, "node_modules"));
		}
	}
	for (const candidate of candidates) {
		if (existsSync(join(candidate, "jiti", "lib", "jiti.mjs"))) return candidate;
	}
	throw new Error(`找不到带 jiti 的宿主 node_modules（试过：${candidates.join(", ") || "无"}；可设 PI_HOST_NODE_MODULES）`);
}

const tmp = mkdtempSync(join(tmpdir(), "pi-auto-git-pack-"));
const step = (text) => console.log(`• ${text}`);

try {
	const hostNm = hostNodeModules();
	step(`打包到 ${tmp}`);
	const meta = JSON.parse(npm(["pack", "--pack-destination", tmp, "--json"], packageDir))[0];
	console.log(`  ${meta.filename}  ${meta.entryCount} 文件  ${(meta.size / 1024).toFixed(1)} KB`);
	const required = [
		"extensions/auto-git/index.ts",
		"extensions/auto-git/auto-git.json",
		"extensions/lib/repo-ensure.ts",
		"extensions/lib/json-config.ts",
		"LICENSE",
	];
	const missing = required.filter((path) => !meta.files.some((file) => file.path === path));
	if (missing.length > 0) throw new Error(`包里缺文件：${missing.join(", ")}`);

	step("装进干净目录");
	npm(["install", "--no-save", "--no-audit", "--no-fund", join(tmp, meta.filename)], tmp);
	const installed = join(tmp, "node_modules", "pi-auto-git");
	if (!existsSync(join(installed, "extensions", "auto-git", "index.ts"))) throw new Error(`装出来没有入口：${installed}`);

	const harness = `import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createJiti } from ${JSON.stringify(pathToFileURL(join(hostNm, "jiti", "lib", "jiti.mjs")).href)};

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const mod = await jiti.import(${JSON.stringify(join(installed, "extensions", "auto-git", "index.ts"))});
assert.equal(typeof mod.default, "function", "默认导出不是扩展函数");

const commands = new Map();
const handlers = new Map();
await mod.default({
  on(event, handler) {
    const list = handlers.get(event) ?? [];
    list.push(handler);
    handlers.set(event, list);
    return () => {};
  },
  registerCommand(name, definition) {
    commands.set(name, definition);
    return () => {};
  },
});
assert.ok(commands.has("auto-git"), "auto-git 命令没注册");
assert.ok(handlers.has("tool_call") && handlers.has("session_start"), "钩子没接上");

const repo = await jiti.import(${JSON.stringify(join(installed, "extensions", "lib", "repo-ensure.ts"))});
assert.ok(repo.CONFIG_PATH.replace(/\\\\/g, "/").endsWith("extensions/auto-git/auto-git.json"), "旧版 CONFIG_PATH 没落在包内");
assert.equal(mod.autoGitConfigPath({ PI_CODING_AGENT_DIR: "C:\\\\agent" }), "C:\\\\agent\\\\auto-git.json", "用户配置没默认落到 agent 目录");
assert.equal(mod.autoGitUserConfig({ PI_CODING_AGENT_DIR: "C:\\\\agent" }), "C:\\\\agent\\\\auto-git.json", "agent 配置路径不对");
const scratch = mkdtempSync(join(homedir(), "auto-git-deny-"));
assert.equal(repo.denyReason(scratch, repo.DEFAULT_CONFIG), undefined, "普通临时目录被误挡");
assert.equal(repo.denyReason(scratch, { ...repo.DEFAULT_CONFIG, deny: [scratch] }), "deny list covers " + scratch, "deny 没生效");
rmSync(scratch, { recursive: true, force: true });

console.log("  commands:", [...commands.keys()].join(","));
console.log("  hooks:", [...handlers.keys()].sort().join(","));
console.log("  legacy config:", repo.CONFIG_PATH);
console.log("  user config:", mod.autoGitUserConfig());
`;
	writeFileSync(join(tmp, "pack-check-harness.mjs"), harness, "utf8");
	step("用宿主 jiti 加载装出来的这份");
	const run = spawnSync(process.execPath, [join(tmp, "pack-check-harness.mjs")], { cwd: tmp, encoding: "utf8" });
	process.stdout.write(run.stdout ?? "");
	process.stderr.write(run.stderr ?? "");
	if (run.status !== 0) throw new Error("加载冒烟失败（见上面的断言）");

	console.log(`PACK CHECK OK — ${meta.filename}`);
} catch (error) {
	console.error(`PACK CHECK FAILED — ${error.message}`);
	console.error(`临时目录保留在 ${tmp}（排查后确认可删；--keep 让成功时也保留）`);
	process.exitCode = 1;
} finally {
	if (!keep && process.exitCode !== 1) {
		spawnSync(process.execPath, ["-e", `require("node:fs").rmSync(${JSON.stringify(tmp)},{recursive:true,force:true,maxRetries:3})`], { encoding: "utf8" });
	} else if (keep) {
		console.log(`临时目录：${tmp}`);
	}
}
