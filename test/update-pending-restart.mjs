// dxkjailbreak · 「检查更新 → 安装更新」的待重启态回归（v1.4.4）
// 场景：在线更新装完、进程还没重启。运行中版本是旧的（CONSOLE_VERSION），磁盘版本已是新版。
// 旧表现：再点「检查更新」仍报"发现新版本"，点「安装更新」只得到 skipped:"current"，页面显示
// "安装未完成：current"——看着像装失败了。现在：检查结果直接报 pending-restart（不给安装按钮），
// 安装回执里的 skipped:"current" 也按成功态显示。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(here, "..");
let pass = 0;
let fail = 0;
const ok = (label, cond, extra) => { if (cond) { pass++; console.log("ok   " + label); } else { fail++; console.log("FAIL " + label + (extra ? " — " + extra : "")); process.exitCode = 1; } };

// ── 服务端：pendingRestartState 纯函数 + 磁盘版本读取 ──
{
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-pending-"));
	process.env.DSH_HOME = home;
	const api = await import(pathToFileURL(path.join(PKG, "lib", "console-api.js")).href);
	const available = { ok: true, state: "available", latestTag: "v9.9.9", releaseUrl: "u", currentVersion: "1.0.0" };
	ok("available + 磁盘已是最新 → pending-restart", JSON.stringify(api.pendingRestartState(available, "9.9.9")) === JSON.stringify({ ...available, state: "pending-restart", installedVersion: "9.9.9", restartRequired: true }));
	ok("latestTag 带 v、磁盘不带 v 也算一致", api.pendingRestartState({ ...available, latestTag: "9.9.9" }, "v9.9.9").state === "pending-restart");
	ok("磁盘版本落后 → 仍是 available（给安装按钮）", api.pendingRestartState(available, "1.0.0").state === "available");
	ok("磁盘版本读不到 → 原样返回", api.pendingRestartState(available, "") === available);
	ok("磁盘版本更新（ahead）→ 不动", api.pendingRestartState(available, "10.0.0").state === "available");
	ok("非 available 状态原样返回", api.pendingRestartState({ ok: true, state: "current" }, "9.9.9").state === "current" && api.pendingRestartState({ ok: false, error: "x" }, "9.9.9").ok === false);
	// 真实链路：checkPluginUpdate 读的是磁盘上的 package.json（与运行中版本相同 → 不进待重启态）
	const pkg = JSON.parse(fs.readFileSync(path.join(PKG, "package.json"), "utf8"));
	const real = await api.checkPluginUpdate();
	ok("真实 checkPluginUpdate 走通（state ∈ current/ahead/available/unpublished；失败=网络）",
		real.ok === false || ["current", "ahead", "available", "unpublished", "pending-restart"].includes(real.state), JSON.stringify(real).slice(0, 160));
	// 磁盘版本 = 运行中版本时绝不能报 pending-restart（否则首次打开就误报"待重启"）
	ok("磁盘=运行中版本时不会误报 pending-restart", !(real.state === "pending-restart" && real.installedVersion === pkg.version));
	fs.rmSync(home, { recursive: true, force: true });
}

// ── 客户端：pending-restart 分支 + skipped:"current" 成功态 ──
{
	const vm = await import("node:vm");
	const source = fs.readFileSync(path.join(PKG, "client.settings.js"), "utf8");
	const mk = () => ({
		children: [], style: {}, disabled: false, events: {}, text: "",
		appendChild(c) { this.children.push(c); return c; },
		replaceChildren(...c) { this.children = c; },
		setAttribute(k, v) { this[k] = v; },
		addEventListener(k, fn) { this.events[k] = fn; },
		get textContent() { return this.text + this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join(""); },
		set textContent(v) { this.text = String(v); this.children = []; },
	});
	let reply = { ok: true, state: "pending-restart", latestTag: "v9.9.9", installedVersion: "9.9.9", releaseUrl: "u" };
	const calls = [];
	const ctx = vm.createContext({
		document: { createElement: () => mk(), createTextNode: (t) => ({ textContent: t }) },
		fetch: async (url, opts) => {
			const body = JSON.parse(opts.body);
			if (url === "/dxkjailbreak/console") return { ok: true, status: 200, json: async () => reply };
			calls.push(body);
			return { ok: true, status: 200, json: async () => ({ ok: true, applied: false, targets: [{ profile: "desktop", ok: true, applied: false, skipped: "current", version: "9.9.9" }] }) };
		},
		AbortSignal, setTimeout, clearTimeout,
	});
	const row = vm.runInContext(source + "\nrenderReleaseCheck({})", ctx);
	const [button, status, actions] = row.children;
	const flush = () => new Promise((r) => setImmediate(r));
	await button.events.click(); await flush();
	ok("pending-restart：状态写明已安装待重启", status.textContent.includes("已安装 v9.9.9") && status.textContent.includes("重启 DSH 后生效"), status.textContent);
	ok("pending-restart：不给「安装更新」按钮", !actions.children.some((c) => c && c.textContent === "安装更新"));

	// 回执 skipped:"current"（旧服务端/竞态下的形状）→ 成功态
	reply = { ok: true, state: "available", latestTag: "v9.9.9", releaseUrl: "u" };
	await button.events.click(); await flush();
	const install = actions.children.find((c) => c && c.textContent === "安装更新");
	ok("available：给「安装更新」按钮", !!install);
	await install.events.click({ currentTarget: install }); await flush();
	ok("安装回执 skipped:current → 显示已安装待重启，不显示失败", status.textContent.includes("已安装 v9.9.9") && !status.textContent.includes("安装未完成"), status.textContent);
	ok("安装回执 skipped:current → 动作区清空", actions.children.length === 0);
	ok("只发了一次 apply", calls.filter((c) => c.op === "apply").length === 1);
}

console.log(`\nupdate-pending-restart: ${pass} passed, ${fail} failed`);
