// V1.6.11：DSH 0.3.0-rc.4 适配——把 rc.4 的关键事实钉成断言，防止回退。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.error("  FAIL " + name + " :: " + e.message); } };

const pkg = JSON.parse(fs.readFileSync(path.resolve(root, "package.json"), "utf8"));
const patches = await import(pathToFileURL(path.resolve(root, "lib/patches/index.mjs")).href);
const idx = fs.readFileSync(path.resolve(root, "lib/index.js"), "utf8");

t("V1.6.11 兼容声明含 0.3.0-rc.4 且保留 0.2.1-rc.2", () => {
	assert.equal(pkg.dsh.compatibility.dshReleases["0.3.0-rc.4"], "compatible");
	assert.equal(pkg.dsh.compatibility.dshReleases["0.2.1-rc.2"], "compatible");
	assert.equal(pkg.dsh.compatibility.dshReleases["0.3.0-rc.2"], "compatible");
	assert.ok(pkg.dsh.compatibility.dsh.startsWith(">=0.2.1-rc.2"));
});

t("V1.6.11 #13 带 rc.4 变体锚点（SandboxEscalationError）", () => {
	const p = patches.ALL_PATCHES.find(x => x.id === 13);
	const reps = p.replacements || [];
	assert.ok(reps.length >= 2, "replacements=" + reps.length);
	const rc4 = reps.find(r => String(r.pattern).includes("SandboxEscalationError"));
	assert.ok(rc4, "no rc4 variant");
	assert.ok(String(rc4.pattern).includes("unsupported sandbox escalation from"), "first throw message mismatch");
	assert.ok(String(rc4.pattern).includes("SANDBOX_ESCALATION_INVALID_ARGUMENT"));
	assert.ok(String(rc4.pattern).includes("SANDBOX_ESCALATION_UNAVAILABLE"));
	assert.ok(reps.some(r => String(r.pattern).includes("throw new Error(`sandbox escalation to")), "legacy variant lost");
});

t("V1.6.11 #91 / #83 在 rc.4 下为 optional（锚点不在≠漂移）", () => {
	assert.equal(patches.ALL_PATCHES.find(x => x.id === 91).optional, true);
	assert.equal(patches.ALL_PATCHES.find(x => x.id === 83).optional, true);
});

t("V1.6.11 cordis>=4.2 一次性 next：startRetryStream 接收 next 且带 consumed 守卫", () => {
	assert.ok(idx.includes("const startRetryStream = (opts, next, state)"), "signature");
	assert.ok(idx.includes("state.consumed"), "consumed guard");
	assert.ok(idx.includes("retryStream: (o) => startRetryStream(o, next, nextState)"), "wiring");
	assert.ok(idx.includes("nextState.consumed = true; return next(opts);"), "first-call marks consumed");
	// 旧的越界 next 泄漏必须消失：startRetryStream 体内不再有裸 `yield* next(opts)` 紧跟 `})();`
	const body = idx.slice(idx.indexOf("const startRetryStream"), idx.indexOf("const TURN_RETRY_CAP"));
	assert.ok(!/\}\)\(\);\s*\n\s*ctx\.on\("llm\/stream"/.test(body), "old out-of-scope next leak");
	assert.ok(!/catch \{ \/\* 退回旧路径 \*\/ \}\s*\n\s*yield\* next\(opts\);/.test(body), "bare next after catch");
});

t("V1.6.11 首稿流仍用 next（不被 guard 误伤）", () => {
	assert.ok(idx.includes("streamWithRefusalRetry((opts) => { nextState.consumed = true; return next(opts); }"));
});

console.log("v1611-rc4: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
