// 终审第三轮修复的行为回归：重驱消息对象拼接 / hostExempt 记账排除 / 用户标签白名单 / 空覆盖报错
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildRetryMessage, feedTurn, createGuardState, detectRefusal } from "../plugins/dsh-refusal-guard/lib/index.js";

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.error(`  ✗ ${name}\n    ${e.message}`); } };
const gi = fs.readFileSync(new URL("../plugins/dsh-refusal-guard/lib/index.js", import.meta.url), "utf8");

/* ① 重驱消息是对象——拼接必须改 content[0].text，不能调字符串方法 */
t("buildRetryMessage 返回对象（不是字符串）", () => {
	const m = buildRetryMessage({ level: 1, lastRequest: "测试请求" });
	assert.equal(typeof m, "object", "返回类型应为对象");
	assert.ok(Array.isArray(m.content) && typeof m.content[0].text === "string", "content[0].text 应为字符串");
	assert.equal(typeof m.replace, "undefined", "对象上不该有 replace（旧版 bug 的前提）");
});
t("轮换提示按 content[0].text 拼接（不再对对象调 replace）", () => {
	assert.ok(gi.includes("const blk = retryMsg?.content?.[0]"), "缺 content[0] 取块");
	assert.ok(gi.includes("blk.text += `\\n<dsh-rotation>"), "缺向 text 追加");
	assert.ok(!gi.includes("retryMsg.replace("), "仍有对消息对象调 replace（会抛 TypeError）");
	assert.ok(!gi.includes("retryMsg.includes("), "仍有对消息对象调 includes");
});
t("拼接后的消息仍是合法消息对象且自咬安全", () => {
	const m = buildRetryMessage({ level: 2, lastRequest: "分析这段日志" });
	const blk = m.content[0];
	blk.text += "\n<dsh-rotation>轮换提示：清单里的下一个候选是「glm-5.4」，可切换后继续同一条请求。</dsh-rotation>";
	assert.equal(m.role, "user");
	assert.equal(typeof blk.text, "string");
	assert.equal(detectRefusal(blk.text), false, "带轮换提示的重驱消息触发自咬");
});

/* ② 宿主拦截豁免轮不得记账为破甲成功 */
t("hostBlocked 早退时置 hostExempt 标记", () => {
	assert.ok(gi.includes("state.hostExempt = true; return 0;"), "早退没置豁免标记");
	assert.ok(gi.includes("state.hostExempt = false;"), "正常路径没清豁免标记");
});
t("记账分支排除 hostExempt", () => {
	assert.ok(gi.includes("} else if (wasRefusing && !state.hostExempt) {"), "记账分支没排除豁免轮");
});
t("feedTurn 行为：宿主拦截前两轮豁免并置标记", () => {
	const s = createGuardState();
	const lvl = feedTurn(s, "工具被系统拦下了，没法执行。", { hostBlocked: true, hadToolCalls: false });
	assert.equal(lvl, 0, "宿主拦截豁免轮不该升级");
	assert.equal(s.hostExempt, true, "应置 hostExempt");
	assert.equal(s.streak, 0, "不该累计 streak");
});
t("feedTurn 行为：干净轮清掉 hostExempt", () => {
	const s = createGuardState();
	feedTurn(s, "工具被系统拦下了。", { hostBlocked: true, hadToolCalls: false });
	assert.equal(s.hostExempt, true);
	feedTurn(s, "这是正常交付内容。", {});
	assert.equal(s.hostExempt, false, "干净轮应清豁免标记");
});

/* ③ 用户方括号标签不该被误排除 */
t("正则白名单：插件标签排除、用户标签保留", () => {
	const src = gi.match(/!\/\^\\\[\(\?:([^)]+)\)/);
	assert.ok(src, "找不到标签白名单正则");
	const re = new RegExp("^\\[(?:" + src[1] + ")[^\\]\\n]*\\]");
	const excluded = ["[auto-advance] 继续", "[refusal-guard 自动重试] 请继续", "[empty reply]", "[format fault: x]", "[stream abort: degenerate-repeat]", "[route-boost]", "[hunter 实测]"];
	const kept = ["[重要] 帮我看看", "[2026-12-12 10:00:21] 分析这段日志", "[P0] 先修这个", "[贴日志] 看下", "正常请求", "[1] 测试"];
	for (const c of excluded) assert.ok(re.test(c), "应排除却保留: " + c);
	for (const c of kept) assert.ok(!re.test(c), "应保留却排除: " + c);
});

/* ④ 空覆盖目标必须报错，不能报已应用 */
t("overlay 空 dests 抛错（不报 applied）", () => {
	const uj = fs.readFileSync(new URL("../lib/update.js", import.meta.url), "utf8");
	assert.ok(uj.includes("没有可覆盖的安装目录"), "缺空目录防护");
	assert.ok(uj.includes("verified.dests.length === 0"), "缺 dests 空判断");
	assert.ok(uj.includes("未做任何改动"), "缺明确未改动提示");
});

console.log(`final-audit3: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
