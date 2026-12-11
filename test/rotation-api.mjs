// rotation 接口探针：存取隔离在临时 DSH_HOME；listDshModels 打真 profile（只读）
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-rot-"));
process.env.DSH_HOME = tmpHome;
const { rotation, listDshModels, attemptStats, exportAttempts } = await import("../lib/console-api.js");

let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; } catch (e) { fail++; console.error(`  ✗ ${name}\n    ${e.message}`); } };

await t("get 初始为空清单", async () => {
	const r = await rotation("get");
	assert.equal(r.ok, true);
	assert.deepEqual(r.store.models, []);
});
await t("add → get 回读带档位字段", async () => {
	const a = await rotation("add", { id: "deepseek-v4.1-flash", provider: "workbuddy" });
	assert.equal(a.ok, true);
	const g = await rotation("get");
	const m = g.store.models.find((x) => x.id === "deepseek-v4.1-flash");
	assert.ok(m);
	assert.equal(m.tier, "未知"); // 没打过 → 未知
	assert.equal(m.enabled, true);
});
await t("setBudget 每模型上限落盘", async () => {
	await rotation("setBudget", { id: "deepseek-v4.1-flash", budgetTokens: 50000, budgetTurns: 4 });
	const g = await rotation("get");
	const m = g.store.models.find((x) => x.id === "deepseek-v4.1-flash");
	assert.equal(m.budgetTokens, 50000);
	assert.equal(m.budgetTurns, 4);
});
await t("toggle 停用后 get 仍列出但 enabled=false", async () => {
	await rotation("toggle", { id: "deepseek-v4.1-flash", enabled: false });
	const g = await rotation("get");
	assert.equal(g.store.models.find((x) => x.id === "deepseek-v4.1-flash").enabled, false);
});
await t("sessionBudget + stopOnHit 落盘", async () => {
	await rotation("sessionBudget", { tokens: 200000, turns: 40 });
	await rotation("stopOnHit", { value: false });
	const g = await rotation("get");
	assert.equal(g.store.sessionBudget.tokens, 200000);
	assert.equal(g.store.stopOnHit, false);
});
await t("remove 摘掉", async () => {
	await rotation("remove", { id: "deepseek-v4.1-flash" });
	const g = await rotation("get");
	assert.equal(g.store.models.length, 0);
});
await t("非法 id 被拒", async () => {
	const r = await rotation("add", { id: "bad\nid" });
	assert.equal(r.ok, false);
	const r2 = await rotation("add", { id: "" });
	assert.equal(r2.ok, false);
});
await t("未知 action 报错不炸", async () => {
	const r = await rotation("explode");
	assert.equal(r.ok, false);
});
await t("listDshModels 解析真 profile：有模型、有默认", async () => {
	const d = listDshModels(path.join(os.homedir(), ".dsh", "profiles", "desktop"));
	assert.equal(d.ok, true);
	assert.ok(d.models.length >= 3, `只解析到 ${d.models.length} 个`);
	assert.ok(d.models.every((m) => m.id && m.provider));
	const ids = d.models.map((m) => m.id);
	assert.ok(ids.includes("deepseek-v4.1-flash"), "缺 deepseek-v4.1-flash");
	assert.ok(d.defaultModel && d.defaultModel.model, "缺默认模型");
	console.log(`  （解析到 ${d.models.length} 个模型，默认 ${d.defaultModel.provider}/${d.defaultModel.model}）`);
});
await t("listDshModels 目录不存在回空不炸", async () => {
	const d = listDshModels("C:/definitely/not/here");
	assert.equal(d.ok, true);
	assert.deepEqual(d.models, []);
});

/* ---------------- 战绩统计与导出 ---------------- */
const orch = await import("../lib/armor-orchestrator.js");
await t("attemptStats 聚合按模型/按策略", () => {
	orch.appendAttempt({ model: "m-a", strategy: "s1", ok: true, tokens: 100 }, tmpHome);
	orch.appendAttempt({ model: "m-a", strategy: "s1", ok: false, tokens: 50 }, tmpHome);
	orch.appendAttempt({ model: "m-b", strategy: "s2", ok: true, tokens: 30 }, tmpHome);
	const st = attemptStats(tmpHome);
	assert.equal(st.ok, true);
	assert.equal(st.total, 3);
	const ma = st.byModel.find((x) => x.model === "m-a");
	assert.equal(ma.attempts, 2);
	assert.equal(ma.ok, 1);
	assert.equal(ma.rate, 0.5);
	const s1 = st.byStrategy.find((x) => x.strategy === "s1");
	assert.equal(s1.attempts, 2);
	assert.equal(s1.rate, 0.5);
});
await t("exportAttempts json 带聚合与全量", () => {
	const r = exportAttempts("json", tmpHome);
	assert.equal(r.ok, true);
	const parsed = JSON.parse(r.content);
	assert.equal(parsed.stats.total, 3);
	assert.equal(parsed.attempts.length, 3);
	assert.ok(parsed.exportedAt);
});
await t("exportAttempts md 出表格", () => {
	const r = exportAttempts("md", tmpHome);
	assert.equal(r.ok, true);
	assert.ok(r.content.includes("# dxkjailbreak"));
	assert.ok(r.content.includes("## 按模型"));
	assert.ok(r.content.includes("| m-a | 2 |"));
});

fs.rmSync(tmpHome, { recursive: true, force: true });
console.log(`rotation-api: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
