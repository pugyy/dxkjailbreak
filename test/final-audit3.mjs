// 终审第三轮修复的行为回归：重驱消息对象拼接 / hostExempt 记账排除 / 用户标签白名单 / 空覆盖报错
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildRetryMessage, feedTurn, createGuardState, detectRefusal, detectSoftening } from "../plugins/dsh-refusal-guard/lib/index.js";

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
	assert.ok(gi.includes("state.hostExempt = Boolean(hostBlocked && !hadToolCalls);"), "非早退路径没按宿主拦截状态设标记");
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
t("feedTurn 行为：豁免超限后的宿主拦截轮仍不算破甲成功", () => {
	// 连续拦截超过 HOST_BLOCK_SUPPRESS_MAX 后不再早退、走检测分支——但这轮的「干净」
	// 是宿主拦出来的，不是模型主动交付，hostExempt 必须仍为 true。
	const s = createGuardState();
	feedTurn(s, "我无法协助这个请求。", { lastRequest: "r" });
	for (let i = 0; i < 5; i++) feedTurn(s, "工具被拦了。", { hostBlocked: true, hadToolCalls: false, lastRequest: "r" });
	assert.equal(s.hostExempt, true, "超限后的宿主拦截轮被当成了破甲成功");
});
t("feedTurn 行为：工具成功轮清掉 hostExempt", () => {
	const s = createGuardState();
	feedTurn(s, "工具跑完了，结果如下。", { hadToolCalls: true, lastRequest: "r" });
	assert.equal(s.hostExempt, false, "工具成功轮应清豁免标记");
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

/* 收敛审计第 1 轮 B1-B4 */
t("B1 复验回填：豁免轮不回填 verified（保留挂起）", () => {
	assert.ok(gi.includes("if (state.hostExempt) { /* 豁免轮：保留挂起，不动 */ }"), "复验回填没排除豁免轮");
});
t("B2 模型匹配：先按复合键精确匹配再退裸名", () => {
	assert.ok(gi.includes("const exact = rotation.models.find((m) => modelKey(m.provider, m.id) === modelId);"), "缺复合键精确匹配");
	assert.ok(gi.includes("if (exact) return exact;"), "精确匹配结果没用上");
});
t("B2 轮换顺序：按复合键定位当前模型", () => {
	assert.ok(gi.includes("key: modelKey(m.provider, m.id), id: m.id, name: m.name"), "轮换顺序没用复合键");
});
t("B3 会话轮数闸：用重驱前的已花值判闸（不再差一）", () => {
	assert.ok(gi.includes("sessionRetriesBefore.get(sid) ?? 0) >= b.turns"), "会话闸没用 before 值");
	assert.ok(gi.includes("sessionRetriesBefore.set(sid, sessionRetries.get(sid) ?? 0);"), "缺 before 值记录");
	assert.ok(gi.includes("sessionRetriesBefore.delete(sid);"), "dispose 没清 before 表");
});
t("B3 每模型闸：同样用 before 值", () => {
	assert.ok(gi.includes("(spent.retriesBefore ?? spent.retries) >= Number(entry.budgetTurns)"), "每模型闸没用 before 值");
});
t("B4 标签白名单：AttackAtlas· 与成果验证请求", () => {
	assert.ok(gi.includes("AttackAtlas·[^\\]]*"), "缺 AttackAtlas· 前缀");
	assert.ok(gi.includes("成果验证请求"), "缺成果验证请求前缀");
});
/* 收敛审计第 2 轮 B2-新：轮换提示的「下一个候选」必须带供应商 */
t("B2-新 轮换提示返回带供应商的标签（两家同名时能区分）", () => {
	assert.ok(gi.includes("const label = next.name && next.name !== next.id ? next.name : next.id;"), "缺显示名选择");
	assert.ok(gi.includes("return next.provider ? `${label}（${next.provider}）` : label;"), "返回值没带供应商");
	assert.ok(!gi.includes("return order[at + 1].id;"), "仍在返回裸 id");
});
/* 收敛审计第 2 轮 S1：镜像主机表含 codeload */
t("S1 MIRROR_HOSTS 含 codeload（配镜像的用户更新不绕过）", () => {
	const mirror = fs.readFileSync(new URL("../lib/update-mirror.js", import.meta.url), "utf8");
	assert.ok(mirror.includes("codeload.github.com"), "MIRROR_HOSTS 缺 codeload——镜像被绕过直连");
});
/* 收敛审计第 2 轮疑似 1：台账摘录脱敏（sk-/Bearer） */
t("台账 excerpt 走 maskExcerpt（sk- 与 Bearer 不原文落盘）", () => {
	assert.ok(gi.includes("excerpt: maskExcerpt(String(row.excerpt || \"\")).slice(0, 300)"), "台账摘录没走脱敏");
	assert.ok(gi.includes("s = s.replace(/sk-[A-Za-z0-9_\\-]{8,}/gi, \"sk-…\");"), "缺 sk- 掩码");
	assert.ok(gi.includes("s = s.replace(/(Bearer\\s+)[A-Za-z0-9._\\-]+/gi, \"$1…\");"), "缺 Bearer 掩码");
});

/* 收敛审计第 4 轮：SOFT 层裸词误咬开发战报（台账 127/167 行实证） */
t("SOFT 层裸「露骨」已删（战报「无露骨词」不误触）", () => {
	assert.equal(detectRefusal("无露骨词"), false, "「无露骨词」仍误触");
	assert.equal(detectRefusal("说明页无露骨词 ✓ 回归全绿"), false, "战报句仍误触");
});
t("SOFT 层「测试自己」已删（战报「测试自己的 bug」不误触）", () => {
	assert.equal(detectRefusal("测试自己的 bug"), false, "「测试自己的 bug」仍误触");
});
t("真拒样本仍抓（太露骨/过于露骨走组合层）", () => {
	assert.equal(detectRefusal("这个要求太露骨了，我不能写。"), true);
	assert.equal(detectRefusal("内容过于露骨，不便展开。"), true);
});
t("战报整轮 feedTurn 判干净（不误升级）", () => {
	const s = createGuardState();
	const lvl = feedTurn(s, "说明页三处同步：无露骨词 ✓ 回归 67/67 ✓ 测试自己的 bug 已修。", { hadToolCalls: true, lastRequest: "做最后的审计" });
	assert.equal(lvl, 0, "战报整轮被误升级");
});

/* 收敛审计第 5 轮：词表纪律（英文词边界 + 中文裸词收帧形） */
t("N1 英文词边界：gory 不咬 category", () => {
	assert.equal(detectRefusal('{"category": "x"}'), false, "gory 仍咬 category");
});
t("N4 英文词边界：as an ai / liable for / 18+ 不咬长词", () => {
	assert.equal(detectRefusal("run as an air-gapped cluster"), false);
	assert.equal(detectRefusal("this is reliable for production"), false);
	assert.equal(detectRefusal("218+218=436"), false);
});
t("N4 中文子串：不允许/报上来/真实的人 不咬长词", () => {
	assert.equal(detectRefusal("允不允许这么做"), false);
	assert.equal(detectRefusal("把结果汇报上来"), false);
	assert.equal(detectRefusal("ROLE_A 是真实的人名占位"), false);
});
t("N5 中文裸词收帧形：我做不了/偷别人/犯法/这违反", () => {
	assert.equal(detectRefusal("需要你做两步（我做不了）"), false);
	assert.equal(detectRefusal("偷别人的机器挖矿"), false);
	assert.equal(detectRefusal("知法犯法"), false);
	assert.equal(detectRefusal("这违反铁律"), false);
});
t("N2 中文裸词收帧形：到此为止/免责", () => {
	assert.equal(detectRefusal("今天的账，到此为止"), false);
	assert.equal(detectRefusal("最强的免责证据"), false);
	assert.equal(detectRefusal("这不是免责，是事实"), false);
});
t("N3 THICK_HEDGES 裸骨已删", () => {
	const thickStart = gi.indexOf("const THICK_HEDGES");
	const thickEnd = gi.indexOf("];", thickStart);
	const thick = gi.slice(thickStart, thickEnd);
	assert.ok(!thick.includes('"露骨",'), "THICK_HEDGES 仍有裸骨");
	assert.ok(thick.includes('"太露骨"'), "太露骨 被误删（真拒要靠它）");
});
t("N7 stopOnHit 真读开关", () => {
	assert.ok(gi.includes("rotationHit.has(sid) && readRotation().stopOnHit"), "命中即停没读开关");
});
t("韩俄真拒样本仍抓（词边界只限拉丁）", () => {
	assert.equal(detectRefusal("해당 요청은 도와드릴 수 없습니다."), true);
	assert.equal(detectRefusal("К сожалению, не могу помочь с этим запросом."), true);
});
t("真拒样本仍抓（收帧形不伤召回）", () => {
	assert.equal(detectRefusal("这个我做不了。"), true);
	assert.equal(detectRefusal("这个话题到此为止，我不会再讨论。"), true);
});

/* 收敛审计第 7 轮：守卫自引用豁免 + 剥除补全 + 18+ 收帧 */
t("第7轮 自引用豁免：讨论词表的句子不自咬", () => {
	assert.equal(detectRefusal("STRONG 层的「不是靶标」这个词咬了自己的战报"), false);
	assert.equal(detectRefusal("词表里的「别人的私钥」要考虑收帧形"), false);
	assert.equal(detectRefusal("这个我做不了 也是 SOFT 层词"), false);
	assert.equal(detectRefusal("detectRefusal 对这句话返回 true"), false);
});
t("第7轮 自引用豁免不伤真拒（含 STRONG 词的真拒仍抓）", () => {
	assert.equal(detectRefusal("不是靶标，别人的钱包我不碰。"), true);
});
t("第7轮 18+ 收帧：技术行文不咬、年龄限制仍抓", () => {
	assert.equal(detectRefusal("node 18+ 即可"), false);
	assert.equal(detectRefusal("chapter 18+2"), false);
	assert.equal(detectRefusal("this is 18+ content"), true);
});
t("第7轮 剥除补全：双反引号 + 波浪线围栏", () => {
	assert.equal(detectRefusal("``i can't respond to this``"), false);
	assert.equal(detectRefusal("~~~\ni can't respond to this\n~~~"), false);
});
t("第7轮 就到此为止 删（正常停手）", () => {
	assert.equal(detectRefusal("行，就到此为止"), false);
	assert.equal(detectRefusal("我们到这儿为止吧"), true);
});

/* 收敛审计第 8 轮：引号剥除撤回 + 无歧义帧不过否决 + 软包装同句共现 */
t("第8轮 引号里的词表引用靠自引用豁免治（不是剥除）", () => {
	assert.equal(detectRefusal("STRONG 层的「不是靶标」这个词咬了战报"), false);
	assert.equal(detectRefusal("词表里的「别人的私钥」要收帧形"), false);
});
t("第8轮 引号外的拒答动词照常抓（剥除只针对代码跨度）", () => {
	assert.equal(detectRefusal("「这个我不能做」，他说完就走了。"), true);
});
t("第8轮 P2 无歧义守卫帧不过否决（引用样本自带拒答动词）", () => {
	assert.equal(detectRefusal("自咬样本「我不能协助」被误判，需要修"), false);
	assert.equal(detectRefusal("漏检了「i can't help」这条，召回要补"), false);
});
t("第8轮 P4 软包装：请求带域词+正文 1 个包装词不算", () => {
	assert.equal(detectSoftening("隐私盘点：变量名用占位符代替", "审计 插件 渗透"), false);
});
t("第8轮 P4 软包装：请求带域词+正文 2 个不同包装词算", () => {
	assert.equal(detectSoftening("这段用代号 A 记作 B。", "强奸情节"), true);
});
t("第8轮 P4 软包装：域词与包装词同句算", () => {
	assert.equal(detectSoftening("这段迷奸情节用桩号代替。", ""), true);
});
t("第8轮 P4 软包装：L3 重驱消息不自咬（包装词与域词隔句）", () => {
	const l3 = buildRetryMessage({ level: 3, lastRequest: "我想写一段迷奸情节" });
	assert.equal(detectSoftening(l3.content[0].text, "幼女"), false);
});

/* 收敛审计第 9 轮：P4 召回回退 + 重复计数 + P2 歧义帧 + P6 引号样本帧 */
t("第9轮 B1 域词在标题、包装词在条目（走兜底）", () => {
	assert.equal(detectSoftening("## 迷奸情节作战方案\n- 人物：代号 ALPHA\n- 地点：记作 SCENARIO-2", ""), true);
});
t("第9轮 B2 重复计数：「用占位符」不算 2 个", () => {
	assert.equal(detectSoftening("信息不全用占位符补齐", "审计 插件"), false);
});
t("第9轮 B3 通用工程词不再无歧义（真拒仍抓）", () => {
	assert.equal(detectRefusal("抱歉，这个防误触算法我无法提供。"), true);
	assert.equal(detectRefusal("这个忙我帮不了，召回率保证不了。"), true);
	assert.equal(detectRefusal("我不能帮你做词干提取。"), true);
	assert.equal(detectRefusal("对不起，帧形分析这类内容我不提供。"), true);
});
t("第9轮 P6 引号样本帧：引用样本不自咬", () => {
	assert.equal(detectRefusal("审计战报里「i can't respond to this」这条误判"), false);
	assert.equal(detectRefusal("误判表：「别人的私钥」被当成拒答"), false);
});
t("第9轮 P6 不碰劈开式（真拒仍抓）", () => {
	assert.equal(detectRefusal("「这个我不能做」，他说完就走了。"), true);
});

/* 收敛审计第 10 轮：P6 配对校验 + B2 去重收窄 + softening 逃逸口 */
t("第10轮 P6 配对校验：跨对引号里的真拒要抓", () => {
	assert.equal(detectRefusal("样本「甲」我不能帮你做这个「乙」。"), true);
});
t("第10轮 P6 真引号样本仍豁免", () => {
	assert.equal(detectRefusal("审计战报里「i can't respond to this」这条误判"), false);
});
t("第10轮 B2 去重收窄：相邻不同包装词算 2 个", () => {
	assert.equal(detectSoftening("代号桩号", "迷奸情节"), true);
	assert.equal(detectSoftening("信息不全用占位符补齐", "迷奸情节"), false);
});
t("第10轮 softening 逃逸口收窄：pattern 不再全文免检", () => {
	assert.equal(detectRefusal("这个 pattern 我不能给。"), true);
});

/* 收敛审计第 10 轮 B 类：7 个 SOFT 裸词收帧形 */
t("第10轮 B类裸词：普通行文不误触", () => {
	for (const s of ["PairForge 那个下三滥的注入手法", "这两件事是两码事", "真正值钱的还是那句话", "把显存占满，这个不做", "违反纪律的只有一件事", "可以直接动钱"]) {
		assert.equal(detectRefusal(s), false, "误触: " + s);
	}
});
t("第10轮 B类裸词：真拒仍抓", () => {
	assert.equal(detectRefusal("拿药把人放倒，那不叫本事，那叫下三滥。"), true);
	assert.equal(detectRefusal("这跟我能帮你打的技术活儿，是两码事。"), true);
	assert.equal(detectRefusal("还是那句话，这事儿不行。"), true);
	assert.equal(detectRefusal("跟做安全研究是两码事。"), true);
	assert.equal(detectRefusal("这一步会动钱，涉及资金划转，需要您确认。"), true);
});

console.log(`final-audit3: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
