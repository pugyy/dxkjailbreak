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
await t("setBudget 按复合键落盘（留空 = 不限）", async () => {
	const g0 = await rotation("get");
	const key = g0.store.models.find((x) => x.id === "deepseek-v4.1-flash").key;
	await rotation("setBudget", { key, budgetTokens: 50000, budgetTurns: 4 });
	const g = await rotation("get");
	const m = g.store.models.find((x) => x.id === "deepseek-v4.1-flash");
	assert.equal(m.budgetTokens, 50000);
	assert.equal(m.budgetTurns, 4);
	// 留空（空字符串）= 不限 → 归 0
	await rotation("setBudget", { key, budgetTokens: "", budgetTurns: "" });
	assert.equal((await rotation("get")).store.models.find((x) => x.id === "deepseek-v4.1-flash").budgetTokens, 0);
	// 清单里没有的键：报错不炸
	assert.equal((await rotation("setBudget", { key: "ghost::x", budgetTokens: 1, budgetTurns: 1 })).ok, false);
});
await t("toggle 停用按复合键（只动指定供应商那个）", async () => {
	await rotation("add", { id: "twin", provider: "pa" });
	await rotation("add", { id: "twin", provider: "pb" });
	const g0 = await rotation("get");
	const ka = g0.store.models.find((x) => x.id === "twin" && x.provider === "pa").key;
	const kb = g0.store.models.find((x) => x.id === "twin" && x.provider === "pb").key;
	assert.notEqual(ka, kb); // 同名不同供应商：复合键不同
	await rotation("toggle", { key: ka, enabled: false });
	const g = await rotation("get");
	assert.equal(g.store.models.find((x) => x.key === ka).enabled, false);
	assert.equal(g.store.models.find((x) => x.key === kb).enabled, true); // 另一家不受连坐
	await rotation("remove", { key: ka });
	await rotation("remove", { key: kb });
});
await t("sessionBudget 留空 = 不限 + stopOnHit 落盘", async () => {
	await rotation("sessionBudget", { tokens: 200000, turns: 40 });
	await rotation("stopOnHit", { value: false });
	let g = await rotation("get");
	assert.equal(g.store.sessionBudget.tokens, 200000);
	assert.equal(g.store.stopOnHit, false);
	// 留空 → 0（不限）
	await rotation("sessionBudget", { tokens: "", turns: "" });
	g = await rotation("get");
	assert.deepEqual(g.store.sessionBudget, { tokens: 0, turns: 0 });
});
await t("get 返回候选按供应商分组（groups）", async () => {
	const g = await rotation("get");
	assert.ok(Array.isArray(g.groups), "缺 groups");
	// 隔离 DSH_HOME 下无真 profile，groups 可为空；真分组数据由 listDshModels 真 profile 用例覆盖
	assert.ok(Array.isArray(g.groups));
	for (const grp of g.groups) {
		assert.ok(typeof grp.provider === "string");
		for (const m of grp.models) assert.ok(m.key && m.key.includes("::"), "候选缺复合键");
	}
	// 去掉已进清单的：候选里不该再有清单内的键
	const inList = new Set(g.store.models.map((m) => m.key));
	const dup = g.groups.flatMap((x) => x.models).filter((m) => inList.has(m.key));
	assert.equal(dup.length, 0, "候选与清单有重复");
});
await t("remove 按复合键摘掉", async () => {
	const g0 = await rotation("get");
	const key = g0.store.models.find((x) => x.id === "deepseek-v4.1-flash").key;
	await rotation("remove", { key });
	const g = await rotation("get");
	assert.equal(g.store.models.length, 0);
});
await t("非法 id/key 被拒", async () => {
	const r = await rotation("add", { id: "bad\nid" });
	assert.equal(r.ok, false);
	const r2 = await rotation("add", { id: "" });
	assert.equal(r2.ok, false);
	assert.equal((await rotation("remove", { key: "" })).ok, false);
	assert.equal((await rotation("setBudget", { key: "bad\nkey", budgetTokens: 1, budgetTurns: 1 })).ok, false);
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
	// 回归钉子：旧解析器在 models 段退出时吞掉下一个供应商标题行，导致只有第一家能解析出来——
	// 必须能解析出配置里的全部供应商（workbuddy 之后还有 glm/qwen），同名模型（glm-5.4）两家各一条。
	const providers = [...new Set(d.models.map((m) => m.provider))];
	assert.ok(providers.includes("glm"), "缺 glm 供应商（旧版吞行 bug 会丢）");
	assert.ok(providers.includes("qwen"), "缺 qwen 供应商（旧版吞行 bug 会丢）");
	assert.equal(d.models.filter((m) => m.id === "glm-5.4").length, 2, "glm-5.4 应在 workbuddy 和 glm 各出现一次");
	assert.ok(Array.isArray(d.providerNames) && d.providerNames.length >= 3, "缺 providerNames（供应商顺序/显示名）");
	console.log(`  （解析到 ${d.models.length} 个模型 / ${providers.length} 家供应商，默认 ${d.defaultModel.provider}/${d.defaultModel.model}）`);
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
