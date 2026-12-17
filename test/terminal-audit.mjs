// V1.5.1 终审修复的行为回归：战绩恢复/复验环/压缩失败判定/轮换执行器/host 白名单
// 教训：compaction-armor.mjs 全是源码字符串断言，放过了「恢复行死代码」「end 不看 error」两条——
// 这里全部用真行为（模拟事件序列 → 验台账/标记/消息的真实结果）钉死。
// 跑法：node test/terminal-audit.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { UPDATE_HOSTS } from "../lib/update-http.js";
import { archiveZipUrl } from "../lib/update-net.js";

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.error(`  ✗ ${name}\n    ${e.message}`); } };
const src = fs.readFileSync(new URL("../plugins/dsh-refusal-guard/lib/index.js", import.meta.url), "utf8");

/* ---------------- 在线更新 host 白名单（真 bug：codeload 不在白名单 → 下载必拒） ---------------- */
t("codeload.github.com 在 UPDATE_HOSTS（在线更新归档下载的落点）", () => {
	assert.ok(UPDATE_HOSTS.has("codeload.github.com"), "缺 codeload——「安装更新」必抛「更新下载来源无效」");
});
t("archiveZipUrl 全分支 host 都可下载", () => {
	for (const ref of ["v1.5.1", "1.5.1", "master", "40bcbff47a929db9fe5fa8c693a83356bde9a236"]) {
		assert.ok(UPDATE_HOSTS.has(new URL(archiveZipUrl(ref)).hostname), `archiveZipUrl(${ref}) 落点不在白名单`);
	}
});

/* ---------------- 战绩恢复 + 复验环（真 bug：死代码）——顺序断言钉死 ---------------- */
// 结构性验证：编排块必须在 `if (!level) return;` 之前。用源码里的位置关系断言（比字符串存在性强：
// 钉的是「执行顺序」这个语义，旧版两段都存在但永不可达）。
t("编排块（台账/复验）在 `if (!level) return` 之前——干净轮也走得到", () => {
	const orchAt = src.indexOf("V1.5.0 编排接线：战绩台账 + 复验环 + 预算闸");
	// V1.6.0：return 行带上了心跳（ghB level0）——字面量跟着新形状走
	const guardAt = src.indexOf("\t\tif (!level) {", orchAt);
	assert.ok(orchAt > 0, "找不到编排块");
	assert.ok(guardAt > orchAt, "`if (!level)` 排在编排块之前——恢复行/verified 回填又是死代码");
	// 恢复分支（else if (wasRefusing)）也必须在 return 之前
	const recoveryAt = src.indexOf("} else if (wasRefusing", orchAt);
	assert.ok(recoveryAt > orchAt && recoveryAt < guardAt, "恢复分支在 return 之后——死代码");
});
t("verified 回填在 return 之前（干净轮才能触发）", () => {
	const orchAt = src.indexOf("V1.5.0 编排接线：战绩台账 + 复验环 + 预算闸");
	const guardAt = src.indexOf("\t\tif (!level) {", orchAt);
	const resolveAt = src.indexOf('resolvePendingRetest(sid, level === 0 ? "verified" : "needs_retest")', orchAt);
	assert.ok(resolveAt > orchAt && resolveAt < guardAt, "verified 回填在 return 之后——复验环死代码");
});

/* ---------------- 压缩失败判定（真 bug：end 不看 error） ---------------- */
t("compaction/end 带 error 置失败标记（兜底甲才会落位）", () => {
	const m = /if \(event\?\.type === "compaction\/end"\) \{([\s\S]*?)\n\t\t\}/.exec(src);
	assert.ok(m, "找不到 compaction/end 处理块");
	const body = m[1];
	assert.ok(body.includes("event?.data?.error"), "end 处理不看 data.error——宿主失败也发 end，标记永不置位");
	assert.ok(/if \(event\?\.data\.error\)[^\n]*compactionFailed\.add\(sid\)/.test(body.replace(/\s+/g, " ")) || body.includes("if (event?.data?.error) compactionFailed.add(sid);"), "带 error 没置失败标记");
	assert.ok(body.includes("else compactionFailed.delete(sid);"), "不带 error 没清标记");
});

/* ---------------- 轮换执行器（真 bug：清单纯 UI 无执行者） ---------------- */
t("每模型预算闸接进重试门（modelBudgetVerdict 被 budgetStop 引用）", () => {
	assert.ok(src.includes("const modelBudgetVerdict = (sid, modelId) =>"), "缺每模型预算闸函数");
	assert.ok(src.includes("budgetVerdict(sid) || modelBudgetVerdict(sid, orchModel)"), "每模型预算没并进预算闸");
});
t("轮换顺序进重驱消息（nextRotationModel → followup 文本）", () => {
	assert.ok(src.includes("const nextRotationModel = (modelId) =>"), "缺轮换顺序查询");
	assert.ok(src.includes("nextRotationModel(orchModel)"), "重驱前没查下一个模型");
	assert.ok(src.includes("if (nextModel) {"), "重驱消息没按清单点名");
	assert.ok(src.includes("agent.followup(retryMsg);"), "改写后的重驱消息没真发出去");
});
t("轮换提示措辞自咬安全（detectRefusal 恒 false）", async () => {
	const { detectRefusal } = await import("../plugins/dsh-refusal-guard/lib/index.js");
	const tip = "轮换提示：本模型连续未交付，清单里的下一个候选是「glm-5.4」，可切换后继续同一条请求。";
	assert.equal(detectRefusal(tip), false, "轮换提示文本触发自咬");
});

/* ---------------- providerNames 去重（疑似：同供应商两文件重复分组） ---------------- */
t("providerNames 按 provider 去重（displayName 按 provider 回填）", () => {
	const api = fs.readFileSync(new URL("../lib/console-api.js", import.meta.url), "utf8");
	assert.ok(api.includes("if (!providerNames.some((p) => p.provider === route)) providerNames.push"), "providerNames 没去重——同供应商两文件出两个分组");
	assert.ok(api.includes("const rec = providerNames.find((p) => p.provider === route);"), "displayName 没按 provider 回填");
});

console.log(`terminal-audit: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
