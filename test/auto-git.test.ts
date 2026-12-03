// 包内核心测试：配置展开、保护目录判定、git init 与命令注册。
// 跑法：node --experimental-transform-types --test test/*.test.ts
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import autoGit, { autoGitConfigPath, autoGitUserConfig } from "../extensions/auto-git/index.ts";
import { CONFIG_PATH, DEFAULT_CONFIG, denyReason, ensureRepoAsync, expandDenyEntries, expandDenyEntry } from "../extensions/lib/repo-ensure.ts";

const packageDir = dirname(dirname(fileURLToPath(import.meta.url)));
const scratch = mkdtempSync(join(homedir(), "pi-auto-git-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

test("CONFIG_PATH 是旧版包内路径，仍可作迁移备份", () => {
	assert.ok(CONFIG_PATH.replace(/\\/g, "/").endsWith("/extensions/auto-git/auto-git.json"));
	assert.ok(existsSync(CONFIG_PATH));
});

test("用户配置默认落在 agent 目录，AUTO_GIT_CONFIG 仍可覆盖", () => {
	assert.equal(autoGitUserConfig({ PI_CODING_AGENT_DIR: "C:\\agent" }), join("C:\\agent", "auto-git.json"));
	assert.equal(autoGitConfigPath({ PI_CODING_AGENT_DIR: "C:\\agent" }), join("C:\\agent", "auto-git.json"));
	assert.equal(
		autoGitConfigPath({ PI_CODING_AGENT_DIR: "C:\\agent", AUTO_GIT_CONFIG: "D:\\auto-git.json" }),
		"D:\\auto-git.json",
	);
});

test("expandDenyEntry：环境变量占位符两种写法都展开，未设置则报错", () => {
	const previous = process.env.PI_AUTO_GIT_TEST_DIR;
	process.env.PI_AUTO_GIT_TEST_DIR = scratch;
	try {
		assert.deepEqual(expandDenyEntry("${PI_AUTO_GIT_TEST_DIR}/a"), { value: `${scratch}/a` });
		assert.deepEqual(expandDenyEntry("%PI_AUTO_GIT_TEST_DIR%/b"), { value: `${scratch}/b` });
		delete process.env.PI_AUTO_GIT_TEST_DIR;
		const missing = expandDenyEntry("${PI_AUTO_GIT_TEST_DIR}/a");
		assert.equal(missing.value, undefined);
		assert.match(missing.reason ?? "", /未设置/);
	} finally {
		if (previous === undefined) delete process.env.PI_AUTO_GIT_TEST_DIR;
		else process.env.PI_AUTO_GIT_TEST_DIR = previous;
	}
});

test("expandDenyEntries：坏条目从清单剔除并按索引留下原因", () => {
	const result = expandDenyEntries([scratch, "${PI_AUTO_GIT_MISSING}/x"]);
	assert.deepEqual(result.entries, [scratch]);
	assert.equal(result.failures.length, 1);
	assert.match(result.failures[0], /deny\[1\]/);
});

test("denyReason：deny 命中整棵子树，普通目录放行", () => {
	const config = { ...DEFAULT_CONFIG, deny: [scratch] };
	assert.match(denyReason(scratch, config) ?? "", /deny list covers/);
	assert.match(denyReason(join(scratch, "nested", "deeper"), config) ?? "", /deny list covers/);
	assert.equal(denyReason(join(packageDir, "test"), { ...DEFAULT_CONFIG, deny: [] }), undefined);
});

test("ensureRepoAsync：非仓库目录初始化出 .git，重复调用是 already", async () => {
	const dir = join(scratch, "repo");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(scratch, "seed.txt"), "x\n", "utf8");
	const first = await ensureRepoAsync(dir, { ...DEFAULT_CONFIG, ignore: [] });
	assert.equal(first.action, "initialized", JSON.stringify(first));
	assert.ok(existsSync(join(dir, ".git")));
	const second = await ensureRepoAsync(dir, { ...DEFAULT_CONFIG, ignore: [] });
	assert.equal(second.action, "already", JSON.stringify(second));
});

test("默认导出注册 auto-git 命令与生命周期钩子", async () => {
	const handlers = new Map<string, unknown[]>();
	const commands = new Map<string, unknown>();
	await autoGit({
		on(event: string, handler: unknown) {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
			return () => {};
		},
		registerCommand(name: string, definition: unknown) {
			commands.set(name, definition);
			return () => {};
		},
	} as never);
	assert.ok(commands.has("auto-git"));
	assert.ok(handlers.has("session_start"));
	assert.ok(handlers.has("tool_call"));
	assert.ok(handlers.has("session_shutdown"));
});
