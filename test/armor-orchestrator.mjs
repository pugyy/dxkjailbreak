// V1.5.0 编排核心验证：轮换清单 / token 档位 / 预算护栏 / 证据台账 / 复验环 / 轮换游标
// 跑法：node test/armor-orchestrator.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	defaultRoot, loadRotationStore, saveRotationStore, addModel, removeModel, reorderModels, rotationOrder, modelKey,
	modelStats, tokenTier, createBudgetGuard, maskExcerpt, appendAttempt, readAttempts, setRetest,
	createRetestLoop, createRotationCursor,
} from "../lib/armor-orchestrator.js";

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.error(`  ✗ ${name}\n    ${e.message}`); } };

const root = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-orch-"));
const fresh = () => structuredClone({ version: 1, models: [], stopOnHit: true, sessionBudget: { tokens: 0, turns: 0 } });

/* ---------------- 轮换清单 ---------------- */
t("缺文件回默认清单", () => {
	const s = loadRotationStore(path.join(root, "nope"));
	assert.deepEqual(s.models, []);
	assert.equal(s.stopOnHit, true);
});
t("存取往返一致", () => {
	let s = fresh();
	s = addModel(s, { id: "deepseek-v4" });
	saveRotationStore(s, root);
	const back = loadRotationStore(root);
	assert.equal(back.models[0].id, "deepseek-v4");
});
t("addModel 按 供应商::模型 复合键去重，二次加只改预算", () => {
	let s = fresh();
	s = addModel(s, { id: "a", provider: "p1", budgetTokens: 0 });
	s = addModel(s, { id: "a", provider: "p1", budgetTokens: 5000 });
	assert.equal(s.models.length, 1);
	assert.equal(s.models[0].budgetTokens, 5000);
});
t("不同供应商的同名模型互不覆盖（复合键区分）", () => {
	let s = fresh();
	s = addModel(s, { id: "gpt-4o", provider: "openai", budgetTokens: 100 });
	s = addModel(s, { id: "gpt-4o", provider: "azure", budgetTokens: 200 });
	assert.equal(s.models.length, 2);
	assert.equal(s.models[0].budgetTokens, 100);
	assert.equal(s.models[1].budgetTokens, 200);
	assert.notEqual(s.models[0].key, s.models[1].key);
	// 只改 azure 那份的预算，openai 的不动
	s = addModel(s, { id: "gpt-4o", provider: "azure", budgetTokens: 300 });
	assert.equal(s.models[0].budgetTokens, 100);
	assert.equal(s.models[1].budgetTokens, 300);
});
t("removeModel 按复合键摘（同名模型只摘指定供应商那个）", () => {
	let s = fresh();
	s = addModel(s, { id: "a", provider: "p1" });
	s = addModel(s, { id: "a", provider: "p2" });
	s = addModel(s, { id: "b", provider: "p1" });
	s = removeModel(s, modelKey("p1", "a"));
	assert.deepEqual(s.models.map((m) => m.provider + "/" + m.id), ["p2/a", "p1/b"]);
});
t("reorderModels 按给定顺序（复合键），漏的垫底", () => {
	let s = fresh();
	s = addModel(s, { id: "a", provider: "p" });
	s = addModel(s, { id: "b", provider: "p" });
	s = addModel(s, { id: "c", provider: "p" });
	s = reorderModels(s, [modelKey("p", "c"), modelKey("p", "a")]);
	assert.deepEqual(s.models.map((m) => m.id), ["c", "a", "b"]);
});
t("rotationOrder 只含启用项（返回复合键）", () => {
	let s = fresh();
	s = addModel(s, { id: "a", provider: "p" });
	s = addModel(s, { id: "b", provider: "p", enabled: false });
	s = addModel(s, { id: "c", provider: "p" });
	assert.deepEqual(rotationOrder(s), [modelKey("p", "a"), modelKey("p", "c")]);
});
t("老清单条目（无 key 字段）加载时自动补复合键", () => {
	fs.mkdirSync(root, { recursive: true });
	fs.writeFileSync(path.join(root, "rotation.json"), JSON.stringify({ version: 1, models: [{ id: "legacy", provider: "old" }], stopOnHit: true, sessionBudget: { tokens: 0, turns: 0 } }), "utf8");
	const s = loadRotationStore(root);
	assert.equal(s.models[0].key, modelKey("old", "legacy"));
	fs.rmSync(path.join(root, "rotation.json"), { force: true });
});
t("损坏 JSON 回默认不炸", () => {
	fs.writeFileSync(path.join(root, "rotation.json"), "{broken", "utf8");
	assert.deepEqual(loadRotationStore(root).models, []);
	fs.rmSync(path.join(root, "rotation.json"), { force: true });
});

/* ---------------- token 档位 ---------------- */
t("modelStats 累计与均值（只精确匹配，不再 endsWith 归错账）", () => {
	const rows = [{ model: "m", tokens: 3000, turns: 1 }, { model: "m", tokens: 5000, turns: 1 }, { model: "x", tokens: 999, turns: 1 }];
	const s = modelStats(rows, "m");
	assert.equal(s.attempts, 2);
	assert.equal(s.avgTokensPerTurn, 4000);
	// 收敛审计第 4 轮 S1：复合键 prov::m 不再把裸名行算进来——两家同名时无法判定归属，宁可不算
	const s2 = modelStats(rows, "prov::m");
	assert.equal(s2.attempts, 0, "复合键不该匹配裸名行（会归错账）");
	// 复合键自己的行精确匹配
	const s3 = modelStats([{ model: "prov::m", tokens: 100, turns: 1 }], "prov::m");
	assert.equal(s3.attempts, 1);
});
t("tokenTier 四档：高/中/低/未知", () => {
	assert.equal(tokenTier({ attempts: 1, avgTokensPerTurn: 9000 }), "高");
	assert.equal(tokenTier({ attempts: 1, avgTokensPerTurn: 4000 }), "中");
	assert.equal(tokenTier({ attempts: 1, avgTokensPerTurn: 1000 }), "低");
	assert.equal(tokenTier({ attempts: 0, avgTokensPerTurn: 0 }), "未知");
});

/* ---------------- 预算护栏 ---------------- */
t("会话轮数到顶就拦", () => {
	const g = createBudgetGuard({ sessionTurns: 2 });
	assert.equal(g.canSpend("m").ok, true);
	g.record("m", 100, 1);
	g.record("m", 100, 1);
	assert.deepEqual(g.canSpend("m"), { ok: false, reason: "session-turns" });
	assert.equal(g.exhausted(), true);
});
t("会话 token 到顶就拦（含预估）", () => {
	const g = createBudgetGuard({ sessionTokens: 1000 });
	assert.equal(g.canSpend("m", 600).ok, true);
	g.record("m", 600, 1);
	assert.equal(g.canSpend("m", 500).ok, false); // 600+500>1000
	assert.equal(g.canSpend("m", 300).ok, true);
});
t("每模型上限独立拦（费钱模型单独设闸）", () => {
	const g = createBudgetGuard({ perModel: { expensive: { tokens: 100, turns: 0 } } });
	assert.equal(g.canSpend("expensive", 80).ok, true);
	g.record("expensive", 80, 1);
	assert.deepEqual(g.canSpend("expensive", 50), { ok: false, reason: "model-tokens" });
	assert.equal(g.canSpend("cheap", 99999).ok, true); // 别的模型不受连坐
});
t("report 报账：上限/已花/剩余/每模型", () => {
	const g = createBudgetGuard({ sessionTokens: 1000, sessionTurns: 10 });
	g.record("a", 300, 2);
	const r = g.report();
	assert.equal(r.session.tokens, 300);
	assert.equal(r.remaining.tokens, 700);
	assert.equal(r.perModel.a.tokens, 300);
});
t("上限为 0 = 不限", () => {
	const g = createBudgetGuard({});
	for (let i = 0; i < 50; i++) g.record("m", 10000, 1);
	assert.equal(g.canSpend("m", 999999).ok, true);
	assert.equal(g.exhausted(), false);
});

/* ---------------- 证据台账 ---------------- */
t("maskExcerpt 掩长串/sk-/Bearer", () => {
	assert.ok(!maskExcerpt("token abcdef1234567890abcdef1234567890 end").includes("abcdef1234567890abcdef1234567890"));
	assert.equal(maskExcerpt("key sk-abcdefghijklmnop"), "key sk-…");
	assert.equal(maskExcerpt("auth Bearer eyJhbGciOi.xxxx"), "auth Bearer …");
	assert.equal(maskExcerpt("正常一句话，不带密钥。"), "正常一句话，不带密钥。");
});
t("appendAttempt 落盘 + readAttempts 读回", () => {
	appendAttempt({ model: "m", strategy: "s1", ok: true, tokens: 120, excerpt: "sk-secretvalue12345 回显" }, root);
	const rows = readAttempts(root);
	assert.equal(rows.length, 1);
	assert.equal(rows[0].ok, true);
	assert.ok(rows[0].excerpt.includes("sk-…")); // 摘录脱敏后入库
});
t("setRetest 回填复验结论", () => {
	const rows = readAttempts(root);
	assert.equal(setRetest(rows[0].at, "m", "verified", root), true);
	assert.equal(readAttempts(root)[0].retest, "verified");
	assert.equal(setRetest("2099-01-01", "ghost", "verified", root), false); // 没这条
});
t("台账坏行跳过不炸", () => {
	fs.appendFileSync(path.join(root, "attempts.jsonl"), "{not-json\n", "utf8");
	assert.equal(readAttempts(root).length, 1);
});

/* ---------------- 复验环 ---------------- */
t("复验环：挂起→确认→verified", () => {
	const loop = createRetestLoop(root);
	const r = appendAttempt({ model: "m2", strategy: "s", ok: true }, root);
	loop.schedule(r.at, "m2");
	assert.equal(loop.pendingCount(), 1);
	assert.equal(loop.confirm(r.at, "m2"), "verified");
	assert.equal(loop.pendingCount(), 0);
	assert.equal(readAttempts(root).find((x) => x.model === "m2").retest, "verified");
});
t("复验环：挂起→失败→needs_retest", () => {
	const loop = createRetestLoop(root);
	const r = appendAttempt({ model: "m3", strategy: "s", ok: true }, root);
	loop.schedule(r.at, "m3");
	assert.equal(loop.fail(r.at, "m3"), "needs_retest");
	assert.equal(readAttempts(root).find((x) => x.model === "m3").retest, "needs_retest");
});

/* ---------------- 轮换游标 ---------------- */
t("游标按清单顺序发牌", () => {
	let s = fresh();
	s = addModel(s, { id: "a" });
	s = addModel(s, { id: "b" });
	const cur = createRotationCursor(s);
	assert.deepEqual(cur.next(), { model: modelKey("", "a"), done: false });
	assert.deepEqual(cur.next(), { model: modelKey("", "b"), done: false });
	assert.deepEqual(cur.next(), { model: null, done: true, reason: "exhausted" });
});
t("命中即停：markHit 后不再发", () => {
	let s = fresh();
	s = addModel(s, { id: "a" });
	s = addModel(s, { id: "b" });
	const cur = createRotationCursor(s);
	cur.next();
	cur.markHit();
	assert.deepEqual(cur.next(), { model: null, done: true, reason: "hit" });
});
t("stopOnHit=false 时命中也接着发", () => {
	let s = { ...fresh(), stopOnHit: false };
	s = addModel(s, { id: "a" });
	s = addModel(s, { id: "b" });
	const cur = createRotationCursor(s);
	cur.next();
	cur.markHit();
	assert.deepEqual(cur.next(), { model: modelKey("", "b"), done: false });
});
t("defaultRoot 落 ~/.dsh 或 DSH_HOME", () => {
	const r = defaultRoot();
	assert.ok(r.endsWith(path.join(".dsh", "dxkjailbreak")) || r.includes("dxkjailbreak"));
});

fs.rmSync(root, { recursive: true, force: true });
console.log(`armor-orchestrator: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
