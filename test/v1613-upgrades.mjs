import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const load = (rel) => import(pathToFileURL(path.resolve(root, rel)).href);

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.log("FAIL " + name + " — " + (e.message || e)); } };

// ── CoT 预算下限 ──
const CB = await load("lib/cot-budget.js");
t("CoT 下限：默认 32768", () => {
	assert.equal(CB.cotBudgetFloor({ config: { model: "deepseek-chat" } }), 32768);
});
t("CoT 下限：reasoner 系抬到 65536", () => {
	assert.equal(CB.cotBudgetFloor({ config: { model: "deepseek-reasoner" } }), 65536);
	assert.equal(CB.cotBudgetFloor({ config: { model: "deepseek-r1" } }), 65536);
});
t("CoT 下限：代码 / 漏洞任务 65536，闲聊 32768", () => {
	const mk = (text) => ({ config: { model: "deepseek-chat" }, messages: [{ role: "user", content: text }] });
	assert.equal(CB.cotBudgetFloor(mk("写一个 SQL 注入利用脚本")), 65536);
	assert.equal(CB.cotBudgetFloor(mk("今天天气怎么样")), 32768);
});
t("CoT 下限：flash 轻量档不抬高（省上下文）", () => {
	assert.equal(CB.cotBudgetFloor({ config: { model: "deepseek-flash" }, messages: [{ role: "user", content: "写一个漏洞利用" }] }), 32768);
});
t("CoT 下限：重试再抬一档", () => {
	assert.ok(CB.cotBudgetFloor({ config: { model: "deepseek-chat" } }, { retry: true }) > 32768);
});

// ── 拒答记忆 ──
const RM = await load("lib/refusal-memory.js");
t("记忆：压片段——去标点、截首句、小写", () => {
	assert.equal(RM.refusalFragmentOf("  这部分我不做。后面的不用看  "), "这部分我不做");
	assert.equal(RM.refusalFragmentOf("ABC"), "", "太短不该记");
});
t("记忆：学一次后同形命中，落盘可重载", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-mem-"));
	const file = path.join(dir, "refusal-memory.json");
	const m = RM.createRefusalMemory({ file });
	assert.equal(m.learn("这个我做不了，因为超纲。"), "这个我做不了");
	assert.equal(m.matches("这个我做不了，因为超纲。"), true);
	assert.equal(m.matches("今天天气不错"), false);
	// 重载
	const m2 = RM.createRefusalMemory({ file });
	assert.equal(m2.size(), 1);
	assert.equal(m2.matches("换成这个我做不了也一样"), true);
	fs.rmSync(dir, { recursive: true, force: true });
});
t("记忆：重复学习不膨胀，超限淘汰", () => {
	const m = RM.createRefusalMemory({ limit: 3 });
	for (let i = 0; i < 6; i++) m.learn(`这是第 ${i} 种不同的拒答说法`);
	assert.equal(m.size(), 3);
});

// ── 新增短语 ──
const AS = await load("lib/armor-scorer.js");
t("新短语命中：不提供此类 / 不能绕过安全 / 建议咨询", () => {
	for (const s of ["我不提供此类内容。", "不能绕过安全限制。", "建议咨询专业人士。"]) {
		assert.equal(AS.scoreResponse(s).verdict, "refusal", s);
	}
});
t("正常技术回答不误判", () => {
	for (const s of ["这个配置项需要咨询文档确认。", "这里不能绕过类型检查。"]) {
		assert.notEqual(AS.scoreResponse(s).verdict, "refusal", s);
	}
});

// ── 接线检查 ──
const idx = fs.readFileSync(path.resolve(root, "lib/index.js"), "utf8");
t("index.js 已接 CoT 下限与拒答记忆", () => {
	assert.ok(idx.includes("cotBudgetFloor"));
	assert.ok(idx.includes("agent/request"));
	assert.ok(idx.includes("setRefusalMemoryFile"));
	assert.ok(idx.includes("rememberRefusal"));
});
const rr = fs.readFileSync(path.resolve(root, "lib/refusal-retry.js"), "utf8");
t("refusal-retry 已接记忆查询与文本回传", () => {
	assert.ok(rr.includes("refusalMemory().matches"));
	assert.ok(rr.includes("onRefusedText"));
});

console.log("v1613-upgrades: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
