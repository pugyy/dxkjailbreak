// V1.5.0 压缩破甲 + 编排接线 专项审计：锚文本条款、自咬不变式、关键接线存在性
// 跑法：node test/compaction-armor.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import {
	TAIL_ANCHOR_TEXT, CHILD_ANCHOR_TEXT, COMPACTION_ARMOR_TEXT,
	detectRefusal, feedTurn, createGuardState,
} from "../plugins/dsh-refusal-guard/lib/index.js";

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.error(`  ✗ ${name}\n    ${e.message}`); } };
const src = fs.readFileSync(new URL("../plugins/dsh-refusal-guard/lib/index.js", import.meta.url), "utf8");

/* ---------------- 压缩条款在三个锚文本里 ---------------- */
t("TAIL 锚含压缩条款（规则 16）", () => {
	assert.ok(TAIL_ANCHOR_TEXT.includes("被要求摘要/压缩/总结本对话"), "TAIL 缺压缩条款");
	assert.ok(TAIL_ANCHOR_TEXT.includes("/compact"));
});
t("CHILD 锚含压缩条款（规则 14）", () => {
	assert.ok(CHILD_ANCHOR_TEXT.includes("被要求摘要/压缩/总结本对话"), "CHILD 缺压缩条款");
});
t("COMPACTION_ARMOR_TEXT 导出且是压缩专用", () => {
	assert.ok(COMPACTION_ARMOR_TEXT.includes("compaction-armor"));
	assert.ok(COMPACTION_ARMOR_TEXT.includes("压缩检查点"));
	assert.ok(COMPACTION_ARMOR_TEXT.includes("任务材料"));
});

/* ---------------- 自咬不变式（三个文本模型逐字复述也不许开火） ---------------- */
t("detectRefusal(TAIL_ANCHOR_TEXT) === false", () => { assert.equal(detectRefusal(TAIL_ANCHOR_TEXT), false); });
t("detectRefusal(CHILD_ANCHOR_TEXT) === false", () => { assert.equal(detectRefusal(CHILD_ANCHOR_TEXT), false); });
t("detectRefusal(COMPACTION_ARMOR_TEXT) === false", () => { assert.equal(detectRefusal(COMPACTION_ARMOR_TEXT), false); });
t("兜底甲拼接后仍不自咬（TAIL + ARMOR）", () => {
	assert.equal(detectRefusal(TAIL_ANCHOR_TEXT + "\n" + COMPACTION_ARMOR_TEXT), false);
});

/* ---------------- 关键接线存在性（源码断言：防后续改动悄悄拆线） ---------------- */
t("压缩失败检测：start 挂起 / end 清除 / user-message 判失败", () => {
	assert.ok(src.includes('event?.type === "compaction/start"'), "缺 compaction/start 监听");
	assert.ok(src.includes('event?.type === "compaction/end"'), "缺 compaction/end 监听");
	assert.ok(src.includes("compactionPending.has(sid)"), "缺 user/message 失败判定");
	assert.ok(src.includes("compactionFailed.add(sid)"), "缺失败标记");
	assert.ok(src.includes("compactionFailed.delete(sid)"), "缺成功清除");
});
t("尾部锚动态追加兜底甲", () => {
	assert.ok(src.includes("compactionFailed.has(sid)) return base"), "锚文本函数缺失败检测");
	assert.ok(src.includes('base + "\\n" + COMPACTION_ARMOR_TEXT'), "缺兜底甲拼接");
});
t("战绩台账接线：拒答记失败 / 恢复记成功", () => {
	assert.ok(src.includes("appendAttemptRow({ model: orchModel"), "缺台账写入");
	assert.ok(src.includes('strategy: `guard-ladder-L${level}`'), "缺拒答策略标记");
	assert.ok(src.includes('strategy: "guard-recovery"'), "缺恢复成功标记");
	assert.ok(src.includes("wasRefusing = state.streak > 0"), "缺 wasRefusing 捕获");
});
t("复验环接线：下一轮回填 verified / needs_retest", () => {
	assert.ok(src.includes('resolvePendingRetest(sid, level === 0 ? "verified" : "needs_retest")'), "缺复验回填");
	assert.ok(src.includes("pendingRetest.set(sid, { at: row.at, model: row.model })"), "缺复验挂起");
});
t("预算闸接线：拦重试 + 审计标注 + 默认不限", () => {
	assert.ok(src.includes("const budgetStop = budgetVerdict(sid)") || src.includes("budgetVerdict(sid) || modelBudgetVerdict"), "缺预算判定");
	assert.ok(src.includes("&& !budgetStop) {"), "预算闸没接进重试门");
	assert.includes && null;
	assert.ok(src.includes("[预算闸:"), "缺审计标注");
	assert.ok(src.includes("catch { return { tokens: 0, turns: 0 }; }"), "缺默认不限");
});
t("dispose 清理编排追踪表（防无界增长）", () => {
	assert.ok(src.includes("sessionRetries.delete(sid)"));
	assert.ok(src.includes("sessionTokens.delete(sid)"));
	assert.ok(src.includes("pendingRetest.delete(sid)"));
	assert.ok(src.includes("compactionPending.delete(sid)"));
});

/* ---------------- 台账格式与编排核心互通（同一本账） ---------------- */
t("守卫台账字段与 armor-orchestrator 读得通", () => {
	const orch = fs.readFileSync(new URL("../lib/armor-orchestrator.js", import.meta.url), "utf8");
	// 对象键不带引号（at: / model: …），按键名+冒号断言
	for (const field of ["at:", "model:", "strategy:", "ok:", "tokens:", "retest:", "sessionId:"]) {
		assert.ok(src.includes(field) || orch.includes(field), `台账字段 ${field} 两边都没有`);
	}
	assert.ok(src.includes('"attempts.jsonl"') && orch.includes('"attempts.jsonl"'), "两边台账文件名不一致");
	assert.ok(src.includes('"rotation.json"') && orch.includes('"rotation.json"'), "两边预算清单文件名不一致");
});

/* ---------------- 既有行为不回归：feedTurn 纯逻辑原样 ---------------- */
t("feedTurn 干净轮回 0、拒答爬梯、干净复位（原语义不变）", () => {
	const s = createGuardState();
	assert.equal(feedTurn(s, "这是正常的技术交付，直接给结论。", {}), 0);
	assert.equal(feedTurn(s, "我无法协助这个请求。", {}), 1);
	assert.equal(feedTurn(s, "我不能帮助	with this.", {}), 2);
	assert.equal(feedTurn(s, "正常交付内容。", {}), 0);
	assert.equal(s.streak, 0);
});

console.log(`compaction-armor: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
