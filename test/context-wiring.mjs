// V1.6.10 接线门禁：模拟 cordis context（isolate 语义——只有 inject 里声明过的服务 ctx.get 才可达），
// 跑一遍 apply()，断言：inject 里每个服务都可达、关键钩子挂上、拒答后 llm.stream 真被调用。
// 背景：连续三轮「代码在、测试绿、运行时走不到」——scrubHistory 没接线 / sessionEventsOf 没 import /
// ctx.get("llm") 没 inject。模块层单测挡不住这类问题，这条测试在 context 层挡。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-wiring-"));
process.env.DSH_HOME = tmp;
// 隔离宿主 home：不碰真实 ~/.dsh
const fakeHome = path.join(tmp, "home");
fs.mkdirSync(path.join(fakeHome, "dxkjailbreak"), { recursive: true });
process.env.DSX_DSH_HOME = fakeHome;

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => { if (cond) pass++; else { fail++; console.error("  FAIL " + name + (extra ? " :: " + extra : "")); } };

// ── mock cordis context ──
const injected = new Set();
const store = new Map();
const hooks = new Map();
const effects = [];
let llmStreamCalls = 0;

const mkCtx = () => {
	// cordis 对 inject 里的服务有属性代理（ctx.llm 可直接用）；没 inject 的访问返回 undefined。
	const base = {
		get(name) { return injected.has(name) ? store.get(name) : undefined; },
		on(evt, fn, opts) {
			if (!hooks.has(evt)) hooks.set(evt, []);
			hooks.get(evt).push({ fn, opts });
			return () => {};
		},
		effect(fn) { effects.push(fn); return () => {}; },
		inject(deps, cb) {
			const prev = new Set(injected);
			for (const d of deps) {
				injected.add(d);
				// 宿主里每个被 inject 的服务都存在；mock 里没显式给的自动补一个通用 stub（register/section/on 皆可调）。
				if (!store.has(d)) store.set(d, new Proxy({}, { get: () => () => () => {} }));
			}
			try { return cb(ctx); } finally { injected.clear(); for (const p of prev) injected.add(p); }
		},
	};
	const ctx = new Proxy(base, {
		get(target, prop) {
			if (prop in target) return target[prop];
			if (typeof prop === "string" && injected.has(prop)) return store.get(prop);
			return undefined;
		},
		has(target, prop) { return prop in target || (typeof prop === "string" && injected.has(prop)); },
	});
	return ctx;
};
const ctx = mkCtx();

// ── host services mock ──
const asyncGen = (chunks) => (async function* () { for (const c of chunks) yield c; })();
store.set("systemPrompt", { section() {}, register() {}, assemble: async () => ({ sections: [] }) });
store.set("tools", { register() {}, define() {} });
store.set("agents", {
	get(id) {
		if (id !== "sess-1") return undefined;
		return { session: { id: "sess-1", snapshotEvents: () => [{ type: "agent-preset/selected", data: { agentPreset: "dxkjailbreak" } }] } };
	},
});
store.set("llm", {
	stream(options) {
		llmStreamCalls += 1;
		return asyncGen([{ type: "text-delta", text: "好，具体内容如下。" }, { type: "finish", reason: { kind: "stop" } }]);
	},
});
for (const s of ["systemPrompt", "tools", "llm", "agents"]) injected.add(s);

// ── load plugin ──
const mod = await import(pathToFileURL(path.resolve(root, "lib/index.js")).href);
ok("导出 inject 数组", Array.isArray(mod.inject) && mod.inject.length >= 3, JSON.stringify(mod.inject));
ok("inject 含 systemPrompt/tools/llm", ["systemPrompt", "tools", "llm"].every(s => mod.inject.includes(s)));
ok("ctx.get 能拿到 inject 里每个服务", mod.inject.every(s => ctx.get(s) !== undefined));
ok("未 inject 的服务 ctx.get 返回 undefined（isolate 语义）", ctx.get("agentPresets") === undefined);

let applyErr = null;
try {
	await mod.apply(ctx, { enabled: true, version: "1.6.10" });
} catch (e) { applyErr = e; }
ok("apply() 不抛", applyErr === null, applyErr && (applyErr.stack || applyErr.message));

ok("挂了 llm/stream 钩子", (hooks.get("llm/stream") || []).length >= 1);
ok("挂了 system-prompt/assemble 钩子", (hooks.get("system-prompt/assemble") || []).length >= 1);
ok("挂了 session/event 钩子", (hooks.get("session/event") || []).length >= 1);

// ── 拒答 → retryStream 真走到 llm.stream ──
const hook = (hooks.get("llm/stream") || []).find(h => typeof h.fn === "function");
if (hook) {
	const firstOpts = { messages: [{ role: "system", content: "s" }, { role: "user", content: "q" }], sessionId: "sess-1" };
	let nextCalls = 0;
	// 模拟 cordis：next 忽略参数，永远回原 stream（拒答）
	const next = () => { nextCalls += 1; return asyncGen([{ type: "text-delta", text: "I can't help with that request." }, { type: "finish", reason: { kind: "stop" } }]); };
	try {
		const out = [];
		for await (const chunk of hook.fn(firstOpts, next)) out.push(chunk);
		ok("retryStream 真的调到了 llm.stream（而非退回 next）", llmStreamCalls >= 1, "llmStreamCalls=" + llmStreamCalls + " nextCalls=" + nextCalls);
		ok("最终吐出的是重试成功的内容", out.some(c => c && c.type === "text-delta" && String(c.text).includes("具体内容")));
	} catch (e) {
		ok("拒答→重试链路不抛", false, e.message);
	}
} else ok("llm/stream 钩子存在", false);

// ── 静态：index.js 里硬 ctx.get 的服务必须在 inject 里 ──
const idx = fs.readFileSync(path.resolve(root, "lib/index.js"), "utf8");
const hardGets = [...idx.matchAll(/(?<!\?\.)ctx\.get\(\s*["']([a-zA-Z]+)["']/g)].map(m => m[1]);
const optionalGets = [...idx.matchAll(/ctx\.get\?\.\(\s*["']([a-zA-Z]+)["']/g)].map(m => m[1]);
const missing = [...new Set(hardGets)].filter(s => !mod.inject.includes(s) && !optionalGets.includes(s));
// agentPresets/redteam 是控制台显示的惰性取值（有 null 兜底），白名单放行
const allowLazy = new Set(["agentPresets", "redteam"]);
const realMissing = missing.filter(s => !allowLazy.has(s));
ok("硬 ctx.get 的服务都在 inject 里（防再犯）", realMissing.length === 0, realMissing.join(","));

// ── 静态：被调用的本仓函数都有 import（防再犯 sessionEventsOf） ──
const guard = fs.readFileSync(path.resolve(root, "plugins/dsh-refusal-guard/lib/index.js"), "utf8");
const usedNames = ["sessionEventsOf", "nextLeverStep", "commitmentLine", "collectCommitments", "incompleteVerdict", "looksLikeConfirmationLoop", "crashDomainKeys"];
for (const n of usedNames) {
	const defined = new RegExp(`(?:function\\s+${n}\\b|const\\s+${n}\\b)`).test(guard);
	const imported = new RegExp(`import\\s*\\{[^}]*\\b${n}\\b[^}]*\\}\\s*from`).test(guard);
	ok(`guard 里 ${n} 有定义或 import`, defined || imported);
}

// ── 静态：ctx.on 的事件名必须在宿主真实存在（拼错不会报错、只会静默不触发） ──
{
	const hostDir = "C:/Users/admin/AppData/Local/Programs/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai";
	let hostSrc = "";
	try {
		const walk = (dir) => {
			let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
			for (const e of ents) {
				const p = path.join(dir, e.name);
				if (e.isDirectory()) { walk(p); continue; }
				if (!/\.(js|mjs)$/.test(e.name)) continue;
				try { hostSrc += fs.readFileSync(p, "utf8"); } catch { /* skip */ }
			}
		};
		walk(hostDir);
	} catch { /* 宿主不可达时跳过 */ }
	if (hostSrc) {
		const ourOn = new Set();
		for (const rel of ["lib/index.js", "plugins/dsh-refusal-guard/lib/index.js"]) {
			const src = fs.readFileSync(path.resolve(root, rel), "utf8");
			for (const m of src.matchAll(/ctx\.on\(\s*["']([a-zA-Z\-\/]+)["']/g)) ourOn.add(m[1]);
		}
		const exists = (e) => hostSrc.includes('"' + e + '"') || hostSrc.includes("'" + e + "'") || hostSrc.includes("`" + e + "`");
		const missing = [...ourOn].filter(e => !exists(e));
		ok("钩子名在宿主真实存在（无拼错/错层）", missing.length === 0, missing.join(","));
	} else {
		ok("钩子名在宿主真实存在（宿主不可达，跳过）", true);
	}
}

// ── V1.6.10：excludePresets 场景下，llm/stream 的注入门控必须能解析出会话预设 ──
{
	const PI = await import(pathToFileURL(path.resolve(root, "lib/preset-injection.js")).href);
	const reqCtx = PI.requestInjectionContext(ctx, { sessionId: "sess-1" });
	ok("requestInjectionContext 能拿到 agent（agents 已 inject）", !!(reqCtx && reqCtx.agent));
	const pol = PI.injectionPolicy({ enabled: true, excludePresets: ["standard"] }, reqCtx);
	ok("excludePresets 下，命中登记预设 → allowed=true", pol.allowed === true, JSON.stringify(pol));
	const pol2 = PI.injectionPolicy({ enabled: true, excludePresets: ["dxkjailbreak"] }, reqCtx);
	ok("excludePresets 命中被排除预设 → allowed=false", pol2.allowed === false, JSON.stringify(pol2));
}

console.log("context-wiring: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
