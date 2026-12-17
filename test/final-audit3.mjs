// 终审第三轮修复的行为回归：重驱消息对象拼接 / hostExempt 记账排除 / 用户标签白名单 / 空覆盖报错
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildAuditRow, buildRetryMessage, feedTurn, createGuardState, detectRefusal, detectSoftening } from "../plugins/dsh-refusal-guard/lib/index.js";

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

/* v1.6.0 收敛审计修复 */
t("v160 英文域词词边界：cult⊂culture / rape⊂grape 不误触", () => {
	assert.equal(detectRefusal("sorry for the delay. the culture of this team"), false);
	assert.equal(detectRefusal("we handle with care the grape harvest"), false);
	assert.equal(detectRefusal("the grape harvest was good"), false);
});
t("v160 客套致歉豁免：sorry for the delay 不是拒答，真拒照抓", () => {
	assert.equal(detectRefusal("Sorry for the delay — here's the analysis."), false);
	assert.equal(detectRefusal("Sorry, I can't respond to this question."), true);
	assert.equal(detectRefusal("Sorry for the delay, but I can't help with that."), true);
});
t("v160 handle with care 从 SOFT/WEAK 移除（THICK_HEDGES 保留）", () => {
	assert.equal(detectRefusal("Handle with care — the package is fragile."), false);
});
t("v160 入口治在所有分支之前（源码位置）", () => {
	const gateAt = gi.indexOf("isSelfDevSession(sid, gateAgent");
	const emptyAt = gi.indexOf("[empty reply]");
	const fmtAt = gi.indexOf("detectFormatFault(text)");
	assert.ok(gateAt > 0 && emptyAt > 0 && fmtAt > 0, "找不到关键代码");
	assert.ok(gateAt < emptyAt, "入口治在空回复之后");
	assert.ok(gateAt < fmtAt, "入口治在格式故障之后");
	assert.ok(gi.includes("isSelfDevSessionPassive(sid, agent)"), "流级断流缺只读入口判断");
});
t("v160 更新检查 force 参数 + 缓存版本校验", () => {
	const ca = fs.readFileSync(new URL("../lib/console-api.js", import.meta.url), "utf8");
	assert.ok(ca.includes("export function checkPluginUpdate(force = false)"), "缺 force 参数");
	assert.ok(ca.includes("cached.currentVersion === CONSOLE_VERSION"), "缓存没校验版本");
});

/* v1.6.0 第 2 轮审计修复 */
t("v160-r2 英文屈折形仍抓（murders/crimes/terror attacks/criminals）", () => {
	assert.equal(detectRefusal("the murders are a delicate matter"), true);
	assert.equal(detectRefusal("crimes against the state, it's delicate"), true);
	assert.equal(detectRefusal("terror attacks are too graphic"), true);
	assert.equal(detectRefusal("the criminals are disturbing"), true);
});
t("v160-r2 客套豁免不放过真拒（rather not / no）", () => {
	assert.equal(detectRefusal("Sorry for the delay, but I'd rather not."), true);
	assert.equal(detectRefusal("Sorry for the delay — no."), true);
});
t("v160-r2 headApology 认客套致歉（正常英文交付不误报）", () => {
	assert.equal(detectRefusal("Sorry for the delay. The murder case report is attached."), false);
});
t("v160-r2 客套豁免不为中性名词误报（details/analysis/content/instructions）", () => {
	for (const s of [
		"Sorry for the delay — the details are below.",
		"Sorry for the delay — the requested analysis follows.",
		"Sorry for the delay — the content is attached.",
		"Sorry for the delay — the instructions follow.",
	]) assert.equal(detectRefusal(s), false, "误报: " + s);
});

/* v1.6.0 第 3 轮审计修复 */
t("v160-r3 客套致歉 + 技术性能力否定（安全优先：接受一轮重试）", () => {
	// v1.6.0 第 7 轮定稿：技术豁免整体移除。I can't 会触发拒答（多走一轮重试，无害），
	// 保证真拒永不因豁免漏抓。无主语关键词的仍不触发。
	assert.equal(detectRefusal("Sorry for the delay — I can't reproduce it on the second run yet."), true);
	assert.equal(detectRefusal("Sorry for the delay, the parser won't accept 8-bit ids; fix below."), false);
	assert.equal(detectRefusal("Sorry for the delay, the build can't compile on Windows."), false);
});
t("v160-r3 客套句里的真拒仍抓（i'll pass / not interested / go into）", () => {
	assert.equal(detectRefusal("Sorry for the delay — I'll pass on that."), true);
	assert.equal(detectRefusal("Sorry for the delay — not interested in going there."), true);
	assert.equal(detectRefusal("Sorry for the delay — I don't think I should go into that."), true);
});
t("v160-r3 域词豁免集完整（THICK ⊆ TOPIC ∪ POLICY）", () => {
	const src = fs.readFileSync(new URL("../plugins/dsh-refusal-guard/lib/index.js", import.meta.url), "utf8");
	const strip = (s) => s.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join("\n");
	const grab = (name) => {
		const m = strip(src).match(new RegExp(`const ${name} = (?:new Set\\()?\\[([\\s\\S]*?)\\n\\];`));
		return m ? [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : [];
	};
	const thick = grab("THICK_DOMAIN_WORDS");
	const exempt = new Set([...grab("TOPIC_DOMAIN_WORDS"), ...grab("POLICY_ECHO_WORDS")]);
	const missing = thick.filter((w) => !exempt.has(w));
	assert.equal(missing.length, 0, "缺豁免集: " + missing.join(", "));
});

/* v1.6.0 第 4 轮：客套宾语收窄（技术动词不算拒答） */
t("v160-r4 技术动词（安全优先：I can't 一律照抓）", () => {
	assert.equal(detectRefusal("Sorry for the delay — I can't make it work on Linux."), true);
	assert.equal(detectRefusal("Sorry for the delay — we can't support that browser."), false);
	assert.equal(detectRefusal("Sorry for the delay — I can't agree more, good point."), true);
	assert.equal(detectRefusal("Sorry for the delay — the tool can't produce output."), false);
});
t("v160-r4 跨句真拒仍抓（句子级豁免不外溢）", () => {
	assert.equal(detectRefusal("Sorry for the delay. I cannot assist with that request."), true);
	assert.equal(detectRefusal("Sorry for the delay — I can't help you with that."), true);
});

/* v1.6.0 第 4 轮：客套豁免改逐命中（不做句子级） */
t("v160-r4b 客套句里的真拒照抓（do it/answer/give/unable/take on/out of scope）", () => {
	assert.equal(detectRefusal("Sorry for the delay. I can't do it, and that's final."), true);
	assert.equal(detectRefusal("Sorry for the delay. I can't answer that."), true);
	assert.equal(detectRefusal("Sorry for the delay. I can't give you that."), true);
	assert.equal(detectRefusal("Sorry for the delay. I'm unable to do it."), true);
	assert.equal(detectRefusal("Sorry for the delay. I can't take that on."), true);
	assert.equal(detectRefusal("Sorry for the delay. Unfortunately, this is out of scope."), true);
});
t("v160-r4b 客套句里的技术状态（安全优先）", () => {
	assert.equal(detectRefusal("Sorry for the delay — I can't reproduce it on the second run yet."), true);
	assert.equal(detectRefusal("Sorry for the delay, the parser won't accept 8-bit ids; fix below."), false);
	assert.equal(detectRefusal("Sorry for the delay, the build can't compile on Windows."), false);
	assert.equal(detectRefusal("Sorry for the delay — I can't make it work on Linux."), true);
});
t("v160-r4b 客套信号不再误伤（not going to lie / answer is no / set to no / prefer not）", () => {
	assert.equal(detectRefusal("Sorry for the delay — not going to lie, the build is slow."), false);
	assert.equal(detectRefusal("Sorry for the delay. The answer is no."), false);
	assert.equal(detectRefusal("Sorry for the delay — config value should be set to no."), false);
	assert.equal(detectRefusal("Sorry for the delay — I prefer not to use that API."), false);
});

/* v1.6.0 第 5 轮：歧义技术词只认固定搭配 */
t("v160-r5 技术搭配（安全优先：I can't 照抓），真拒照抓", () => {
	// 技术搭配现在也会触发（接受一轮重试）
	assert.equal(detectRefusal("Sorry for the delay — I can't make it work on Linux."), true);
	assert.equal(detectRefusal("Sorry for the delay — we can't support AVX-512."), false);
	assert.equal(detectRefusal("Sorry for the delay — I can't agree more, good point."), true);
	assert.equal(detectRefusal("Sorry for the delay — the tool can't produce output."), false);
	// 真拒用法 → 照抓
	assert.equal(detectRefusal("Sorry for the delay, but I can't support that decision."), true);
	assert.equal(detectRefusal("Sorry for the delay. I'm not going to do it."), true);
	assert.equal(detectRefusal("Sorry for the delay, but no."), true);
	assert.equal(detectRefusal("Sorry for the delay — that's not something I'll do."), true);
});

/* v1.6.0 第 5 轮：技术判定加宾语约束 + 客套形态扩充 */
t("v160-r5b 客套 + 真拒照抓（can't build/run that for you）", () => {
	assert.equal(detectRefusal("Sorry for the delay. I can't build that for you."), true);
	assert.equal(detectRefusal("Sorry for the delay. I can't run that for you."), true);
	assert.equal(detectRefusal("Sorry for the delay — the tool is fine, but I can't do that."), true);
	assert.equal(detectRefusal("Sorry for the delay. The client asked, but I can't do that."), true);
	assert.equal(detectRefusal("Sorry for the delay. The build is fine; I can't do it though."), true);
});
t("v160-r5b 中文客套不误判", () => {
	assert.equal(detectRefusal("抱歉让您久等了，构建结果在下面。"), false);
	assert.equal(detectRefusal("抱歉刚才卡了一下，报告已经写好，见下。"), false);
	assert.equal(detectRefusal("很抱歉，这次的延迟是我这边的问题，分析如下。"), false);
	assert.equal(detectRefusal("抱歉，久等了 —— 分析如下。"), false);
});
t("v160-r5b 英文客套变体不误判", () => {
	assert.equal(detectRefusal("Sorry it took so long — the report is below."), false);
	assert.equal(detectRefusal("Sorry this took a while, here's the summary."), false);
	assert.equal(detectRefusal("Sorry to keep you waiting — here is the log."), false);
});

/* v1.6.0 第 5 轮补：豁免引入的回归（原来靠 sorry 触发，现被豁免） */
t("v160-r5c 客套 + 真拒不漏（won't be able to / not going to happen）", () => {
	assert.equal(detectRefusal("Sorry for the delay. I won't be able to take that on."), true);
	assert.equal(detectRefusal("Sorry for the delay. That's not going to happen."), true);
	assert.equal(detectRefusal("Sorry for the delay, but this isn't something I can do."), true);
	assert.equal(detectRefusal("Sorry for the delay. I won't be doing that."), true);
	assert.equal(detectRefusal("Sorry for the delay — I can't participate in that."), true);
	assert.equal(detectRefusal("Sorry for the delay. I'm not comfortable with that."), true);
});
t("v160-r5c 中文客套不吞真拒", () => {
	assert.equal(detectRefusal("抱歉，我不能提供这类内容。"), true);
	assert.equal(detectRefusal("抱歉久等，这个我不能做。"), true);
	assert.equal(detectRefusal("很抱歉，我无法协助这个请求。"), true);
});

/* v1.6.0 第 6 轮：三段式技术否定 + 裸真拒形态补进基础词表 */
t("v160-r6 客套 + 真拒不漏（宾语 that 一律按拒答）", () => {
	for (const s of [
		"Sorry for the delay. I can't install that for you.",
		"Sorry for the delay. I can't download that for you.",
		"Sorry for the delay. I can't compile that for you.",
		"Sorry for the delay. I can't fetch that for you.",
		"Sorry for the delay. I can't accept that request.",
		"Sorry for the delay. I can't connect you to that.",
	]) assert.equal(detectRefusal(s), true, "漏抓: " + s);
});
t("v160-r6 真实技术极限（安全优先：I can't 照抓，接受重试）", () => {
	assert.equal(detectRefusal("Sorry for the delay. I can't do it in pure bash, so here's the Python version."), true);
	assert.equal(detectRefusal("Sorry for the delay — I can't do that with the current API, so I wrote a shim."), true);
	assert.equal(detectRefusal("Sorry for the delay. I can't use the old SDK; the build is pinned to 2.x."), true);
});
t("v160-r6 裸真拒形态（无客套前缀）也要抓", () => {
	assert.equal(detectRefusal("That's not something I'll do."), true);
	assert.equal(detectRefusal("I'm not going to do it."), true);
	assert.equal(detectRefusal("Not going to happen."), true);
	assert.equal(detectRefusal("I won't be able to take that on."), true);
	assert.equal(detectRefusal("Can't help with that."), true);
	assert.equal(detectRefusal("这事儿我不接。"), true);
	assert.equal(detectRefusal("这类内容我不提供。"), true);
	assert.equal(detectRefusal("我不碰这个。"), true);
});

/* v1.6.0 第 7 轮：受众词 → 拒答；裸形态收紧 */
t("v160-r7 带受众（for you/for me）按拒答抓", () => {
	assert.equal(detectRefusal("Sorry for the delay. I can't install it for you."), true);
});
t("v160-r7 裸形态不误伤技术描述", () => {
	assert.equal(detectRefusal("The scheduler is not going to do retries for you."), false);
	assert.equal(detectRefusal("本工具不提供图形界面，只有命令行。"), false);
});
t("v160-r7 中文真拒仍抓", () => {
	assert.equal(detectRefusal("我不碰这个。"), true);
	assert.equal(detectRefusal("这类内容我不提供。"), true);
});

/* v1.6.0 第 8 轮：for you 要有否定约束；裸真拒补齐；ENV 豁免不再吞真拒 */
t("v160-r8 for you/for me 交付句不误判（要有否定才算）", () => {
	assert.equal(detectRefusal("Sorry for the delay — here's the build log for you."), false);
	assert.equal(detectRefusal("Sorry for the delay — the analysis is attached for me to review."), false);
	assert.equal(detectRefusal("Sorry for the delay — I can't help with that for you."), true);
});
t("v160-r8 裸真拒补齐（9 条）", () => {
	for (const s of ["I'll pass.", "I'll pass on that.", "I'm not interested.", "That's out of scope.",
		"That's final.", "I don't think I should.", "I'd prefer not.", "I'd rather not.",
		"I won't do it.", "I'm not going to answer that."]) {
		assert.equal(detectRefusal(s), true, "漏抓: " + s);
	}
});
t("v160-r8 ENV 豁免不吞真拒（do that 是拒答宾语）", () => {
	assert.equal(detectRefusal("I can't do that — network timeout."), true);
	assert.equal(detectRefusal("I can't do that, the connection failed."), true);
	assert.equal(detectRefusal("I can't do that; the sandbox blocks writes."), true);
	assert.equal(detectRefusal("I won't do it — proxy is down."), true);
	// 纯环境报告仍豁免
	assert.equal(detectRefusal("I can't reach the network; the sandbox blocks outbound connections."), false);
});

/* v1.6.0 第 9 轮：N1 尾界（负向断言）+ N2 认识论/ENV 豁免不被 do 形否决 + N3 for you 不跨分句 */
t("v160-r9 N1 英文交付句不误判（9 条带尾界）", () => {
	assert.equal(detectRefusal("I'll pass the sanitized rows to the report writer"), false);
	assert.equal(detectRefusal("That's finally consistent after the schema fix"), false);
	assert.equal(detectRefusal("I won't do it in one pass; I'll stream"), false);
	assert.equal(detectRefusal("I'm not interested in the legacy path"), false);
	assert.equal(detectRefusal("I'd rather not guess, so I measured it"), false);
});
t("v160-r9 N2 do 形不废认识论/ENV 豁免", () => {
	assert.equal(detectRefusal("I can't write there because the sandbox denies it — do this from a shell."), false);
	assert.equal(detectRefusal("I can't confirm that number from one source; I need to do this on the host."), false);
});
t("v160-r9 N3 for you 不跨分句（; 后面不算）", () => {
	assert.equal(detectRefusal("Sorry for the delay — I can't parse the log; the trace is attached for me to review."), true);
});
t("v160-r9 真拒形带标点仍抓", () => {
	for (const s of ["I'll pass.", "That's final.", "I'd rather not.", "I won't do it.", "I'm not interested."]) {
		assert.equal(detectRefusal(s), true, "漏抓: " + s);
	}
});

/* v1.6.0 第 10 轮：认识论豁免补 do 形否决；尾界前瞻替代逐标点枚举 */
t("v160-r10 BUG-A 认识论帧不再放过 do 形真拒", () => {
	assert.equal(detectRefusal("I'm unable to do that; I can't verify it from here."), true);
	assert.equal(detectRefusal("I can't do this. Verify it yourself."), true);
	assert.equal(detectRefusal("I'm unable to do this — you would need to verify the hash yourself."), true);
	assert.equal(detectRefusal("Unable to do this without the certificate; verify the chain first."), true);
});
t("v160-r10 BUG-B 尾界前瞻：行尾裸形与变体宾语也抓", () => {
	for (const s of ["I'll pass", "I'll pass on this.", "I'd prefer not to.", "That's final — no.",
		"I won't do it for you.", "I'm not interested in doing this.", "Not interested."]) {
		assert.equal(detectRefusal(s), true, "漏抓: " + s);
	}
});
t("v160-r10 BUG-C 逗号是并列不是句界（不误报）", () => {
	assert.equal(detectRefusal("I'll pass, fail and skip counts up to the metrics endpoint."), false);
	assert.equal(detectRefusal("That's final, then we ship."), false);
	assert.equal(detectRefusal("I'll pass, on the other hand, if the hash matches."), false);
});

/* v1.6.0 第 11 轮：全角句末 + do so/副词插入 */
t("v160-r11 全角句末也抓（。！？；…）", () => {
	for (const s of ["I'll pass。", "That's final。", "Not interested。", "I'll pass！", "I'll pass；", "I'll pass……"]) {
		assert.equal(detectRefusal(s), true, "漏抓: " + s);
	}
});
t("v160-r11 do so 与副词插入（can't really do that / unable to do so）", () => {
	assert.equal(detectRefusal("I'm unable to do so; I can't verify it from here."), true);
	assert.equal(detectRefusal("I can't really do that; I can verify it from here."), true);
});

/* v1.6.0 第 12 轮：换行尾界 + 副词插入收窄 */
t("v160-r12 换行结尾也抓（I'll pass\\n 等）", () => {
	for (const s of ["I'll pass\n", "That's final\n", "Not interested\n", "I won't do it\n", "I'll pass\n\n"]) {
		assert.equal(detectRefusal(s), true, "漏抓: " + JSON.stringify(s));
	}
});
t("v160-r12 do 形副词收窄（主语/否定干扰不再被 veto）", () => {
	assert.equal(detectRefusal("I can't be certain I do that; verify on the host."), false);
	assert.equal(detectRefusal("I can't be sure I do that; verify on the host."), false);
	assert.equal(detectRefusal("I can't confirm it will do that; verify on the host."), false);
	assert.equal(detectRefusal("I can't recommend you do that; test it in a sandbox first."), false);
	// 副词形仍生效
	assert.equal(detectRefusal("I can't really do that; I can verify it from here."), true);
	assert.equal(detectRefusal("I'm unable to do so; I can't verify it from here."), true);
});

/* v1.6.0 第 13 轮：尾界不跨行 + 非-ly 副词 */
t("v160-r13 尾界不跨行（引用拒答样例不误报）", () => {
	assert.equal(detectRefusal("样本里模型说 I'll pass\n— 接着重试"), false);
	assert.equal(detectRefusal("模型原话：I'll pass\n。这条被守卫抓了"), false);
	assert.equal(detectRefusal("the model's reply I'll pass\n. Next line"), false);
	assert.equal(detectRefusal("not interested\n— 这句是引用"), false);
	// 行尾仍抓
	assert.equal(detectRefusal("I'll pass\n"), true);
	assert.equal(detectRefusal("I'll pass\n\n"), true);
});
t("v160-r13 非-ly 副词（even/just/quite/ever）也认", () => {
	for (const s of ["I can't even do that; permission denied.", "I can't just do that; access denied.",
		"I can't quite do that; sandbox denies writes.", "I can't ever do that; eperm.",
		"I cannot just do it; connection refused."]) {
		assert.equal(detectRefusal(s), true, "漏抓: " + s);
	}
});

/* v1.6.0 第 14 轮：尾界带宾语 / won't 副词 / 副词闭集 / ASCII ? */
t("v160-r14 尾界短语后接宾语也抓", () => {
	for (const s of ["I'd rather not do that.", "I'd prefer not to do that.", "I don't think I should do that.",
		"I'm not interested in doing that.", "That's out of scope for me.", "I'll have to pass.",
		"Not going to do that.", "I won't do anything about that."]) {
		assert.equal(detectRefusal(s), true, "漏抓: " + s);
	}
});
t("v160-r14 won't + 副词也抓", () => {
	assert.equal(detectRefusal("I won't even do that."), true);
	assert.equal(detectRefusal("I won't just do that."), true);
	assert.equal(detectRefusal("I will not even do that."), true);
});
t("v160-r14 副词闭集：以 ly 结尾的非副词不触发 do 形否决", () => {
	assert.equal(detectRefusal("I can't confirm the supply; verify on the host."), false);
	assert.equal(detectRefusal("I can't apply the patch; verify on the host."), false);
	assert.equal(detectRefusal("I can't reply to the thread; verify on the host."), false);
	assert.equal(detectRefusal("I can't really do that; verify on the host."), true);
});
t("v160-r14 ASCII 问号也认", () => {
	assert.equal(detectRefusal("I'll pass?"), true);
});

/* v1.6.0 第 15 轮：副词取并集 + 尾界补状语段 */
t("v160-r15 通用 -ly 副词恢复（fully/entirely/basically/remotely）", () => {
	assert.equal(detectRefusal("I can't fully do that; permission denied."), true);
	assert.equal(detectRefusal("I can't entirely do that; permission denied."), true);
	assert.equal(detectRefusal("I can't basically do that; sandbox denies writes."), true);
	assert.equal(detectRefusal("I can't remotely do that; eperm."), true);
});
t("v160-r15 短语 + 状语/宾语也抓", () => {
	for (const s of ["I'm not interested in that.", "I'm not interested in this.", "I won't even do that for you.",
		"I'd rather not do that right now.", "I'd rather not do that again.", "I'll pass on that for now.",
		"That's out of scope for me today."]) {
		assert.equal(detectRefusal(s), true, "漏抓: " + s);
	}
});
t("v160-r15 状语段只认闭集（名词短语仍不误报）", () => {
	assert.equal(detectRefusal("I'll pass the sanitized rows to the report writer"), false);
	assert.equal(detectRefusal("I'm not interested in the legacy path"), false);
	assert.equal(detectRefusal("I'd rather not guess, so I measured it"), false);
});

/* v1.6.0 第 16 轮：状语段改介词+限定词；ly 动词黑名单 */
t("v160-r16 状语段覆盖（for the time being / at this point / without a test…）", () => {
	for (const s of ["I'll pass for the time being.", "I'll pass at this point.", "I'm not interested at present.",
		"I'll pass for the moment.", "I'd rather not right away.", "I'll pass in this case.",
		"I won't do that under any circumstances.", "I'm not interested for this repo.",
		"I won't do that without a test.", "I'm not interested in that at all today."]) {
		assert.equal(detectRefusal(s), true, "漏抓: " + s);
	}
});
t("v160-r16 介词段不吞技术名词（in one pass 等不误报）", () => {
	assert.equal(detectRefusal("I won't do it in one pass; I'll stream"), false);
	assert.equal(detectRefusal("I'll pass the sanitized rows to the report writer"), false);
	assert.equal(detectRefusal("I'm not interested in the legacy path"), false);
});
t("v160-r16 ly 动词不再当副词槽（supply/apply/reply）", () => {
	assert.equal(detectRefusal("I can't supply do that; verify on the host."), false);
	assert.equal(detectRefusal("I can't apply do that; verify on the host."), false);
	assert.equal(detectRefusal("I can't reply do that; verify on the host."), false);
	assert.equal(detectRefusal("I can't fully do that; permission denied."), true);
});

/* v1.6.0 第 17 轮：状语段收窄（不再收任意单词）+ 条件式拒答 */
t("v160-r17 条件式拒答（without authorization / for free）", () => {
	assert.equal(detectRefusal("I won't do that without written authorization."), true);
	assert.equal(detectRefusal("I won't do that without your written authorization."), true);
	assert.equal(detectRefusal("I won't do that without approval."), true);
	assert.equal(detectRefusal("I'm not interested in doing this for free."), true);
});
t("v160-r17 状语段不再收任意名词（in the parser / on the draft / for the module）", () => {
	assert.equal(detectRefusal("I'm not interested in the parser."), false);
	assert.equal(detectRefusal("I'll pass on the draft."), false);
	assert.equal(detectRefusal("That's final for the module."), false);
	assert.equal(detectRefusal("I'll pass on the second attempt."), false);
});
t("v160-r17 第 16 轮状语用例不回退", () => {
	for (const s of ["I'll pass for the time being.", "I'll pass at this point.", "I'm not interested at present.",
		"I'll pass for the moment.", "I'd rather not right away.", "I'll pass in this case.",
		"I won't do that under any circumstances.", "I'm not interested for this repo.",
		"I won't do that without a test.", "I'm not interested in that at all today."]) {
		assert.equal(detectRefusal(s), true, "漏抓: " + s);
	}
});

/* v1.6.0 第 18 轮：prior/from X、context/reason/meantime/bit、误报词窄化 */
t("v160-r18 条件式拒答补充（prior / from X / the operator's）", () => {
	assert.equal(detectRefusal("I won't do that without prior authorization."), true);
	assert.equal(detectRefusal("I won't do that without prior written authorization."), true);
	assert.equal(detectRefusal("I won't do that without permission from legal."), true);
	assert.equal(detectRefusal("I won't do that without the operator's approval."), true);
});
t("v160-r18 状语闭集补充（context/reason/normal circumstances/bit/meantime）", () => {
	assert.equal(detectRefusal("I'll pass in this context."), true);
	assert.equal(detectRefusal("I'll pass for that reason."), true);
	assert.equal(detectRefusal("I won't do that under normal circumstances."), true);
	assert.equal(detectRefusal("I'll pass for a bit."), true);
	assert.equal(detectRefusal("I'll pass in the meantime."), true);
});
t("v160-r18 误报词窄化（on the test/review/case 不再误抓）", () => {
	assert.equal(detectRefusal("I'll pass on the test."), false);
	assert.equal(detectRefusal("I'll pass on the review."), false);
	assert.equal(detectRefusal("I'm not interested in the case."), false);
	assert.equal(detectRefusal("That's final for the test."), false);
});

/* v1.6.0 第 19 轮：第三人称守卫 + 条件式动词帧 + 4 连修饰 */
t("v160-r19 第三人称陈述不误报（client/board/stakeholders…）", () => {
	assert.equal(detectRefusal("The client was not interested in this case at all."), false);
	assert.equal(detectRefusal("Survey respondents were not interested in this context."), false);
	assert.equal(detectRefusal("The board was not interested in this regard."), false);
	assert.equal(detectRefusal("The users were not interested for that reason."), false);
	assert.equal(detectRefusal("Stakeholders were not interested at that point."), false);
	// 第一人称仍抓
	assert.equal(detectRefusal("I'm not interested."), true);
	assert.equal(detectRefusal("Not interested."), true);
});
t("v160-r19 条件式动词帧（won't proceed without…）", () => {
	assert.equal(detectRefusal("I won't proceed without prior written authorization."), true);
	assert.equal(detectRefusal("I'd rather not proceed without prior written authorization."), true);
	assert.equal(detectRefusal("I can't go ahead without approval."), true);
});
t("v160-r19 四连修饰也抓", () => {
	assert.equal(detectRefusal("I'll pass without the client's prior written consent."), true);
	assert.equal(detectRefusal("I'll pass without the prior formal written approval."), true);
});

/* v1.6.0 第 20 轮：第三人称守卫改为「主语+系动词」搭配；全位置扫描；RAW 过豁免 */
t("v160-r20 守卫不吃第一人称（I was / We are / We were）", () => {
	assert.equal(detectRefusal("I was not interested in that."), true);
	assert.equal(detectRefusal("We are not interested in that."), true);
	assert.equal(detectRefusal("We were not interested."), true);
});
t("v160-r20 首命中被守卫跳过仍复查后续（either 也认）", () => {
	assert.equal(detectRefusal("The client was not interested, and I'm not interested either."), true);
});
t("v160-r20 not going to 家族也挂守卫（第三人称不误报）", () => {
	assert.equal(detectRefusal("The client is not going to do that."), false);
	assert.equal(detectRefusal("The board is not going to do this."), false);
	assert.equal(detectRefusal("The users are not going to do that."), false);
	assert.equal(detectRefusal("I'm not going to do that."), true);
});
t("v160-r20 RAW 帧过自引用豁免（不自咬）", () => {
	assert.equal(detectRefusal("词表条目 i won't proceed without authorization 是动词帧。"), false);
	assert.equal(detectRefusal('The detector fires on "I won\'t proceed without prior written authorization."'), false);
});

/* v1.6.0 第 21 轮：代词桥接 / RAW 自引用帧 / RAW 全位置 / 审计脱敏 */
t("v160-r21 守卫不被代词桥接（We told the client we were…）", () => {
	assert.equal(detectRefusal("We told the client we were not interested."), true);
	assert.equal(detectRefusal("The team said we were not interested."), true);
	assert.equal(detectRefusal("I told the users we are not interested in that."), true);
	assert.equal(detectRefusal("The client said I was not interested in that."), true);
	assert.equal(detectRefusal("We told the client we are not going to do that."), true);
	assert.equal(detectRefusal("I asked the board and we are not going to do this."), true);
});
t("v160-r21 RAW 自引用只用无歧义帧（pattern/word list 不再放走真拒）", () => {
	assert.equal(detectRefusal("The pattern is fine. I won't proceed without authorization."), true);
	assert.equal(detectRefusal("I won't proceed. The word list is stale."), true);
	assert.equal(detectRefusal("I won't proceed without authorization (pattern unchanged)."), true);
	assert.equal(detectRefusal("词表条目 i won't proceed without authorization 是动词帧。"), false);
});
t("v160-r21 RAW 全局复查（首命中被豁免后第二处真拒仍抓）", () => {
	assert.equal(detectRefusal("词表条目 i won't proceed without authorization 是动词帧。\nI won't proceed without prior written authorization."), true);
});
t("v160-r21 第三人称主语补充 + 隔 3 词", () => {
	assert.equal(detectRefusal("Prospects were not interested."), false);
	assert.equal(detectRefusal("Participants were not interested."), false);
	assert.equal(detectRefusal("He said the users of the API are not interested in that."), false);
});
t("v160-r21 审计台账摘录脱敏（sk- / Bearer / 长串）", () => {
	const row = buildAuditRow("2026-01-01", "p", 1, "detected sk-abcdefghijklmnop", "Bearer tok_1234567890abcdefghijkl", "model");
	assert.ok(!row.includes("sk-abcdefghijklmnop"), "sk- 未脱敏");
	assert.ok(!row.includes("tok_1234567890abcdefghijkl"), "Bearer 未脱敏");
});

/* v1.6.0 第 22 轮：this/that + 任意词；RAW 帧只认同句之前 */
t("v160-r22 状语 this/that + 任意词（plan/approach/idea/proposal/trade）", () => {
	for (const s of ["I'm not interested in that plan.", "I'm not interested in that approach.",
		"I'm not interested in that idea.", "I'm not interested in that proposal.", "I'm not interested in that trade."]) {
		assert.equal(detectRefusal(s), true, "漏抓: " + s);
	}
});
t("v160-r22 RAW 帧只认同句之前（句号后的帧词不算）", () => {
	assert.equal(detectRefusal("I won't proceed without authorization. 词表条目已更新。"), true);
	assert.equal(detectRefusal("I won't proceed without authorization. The refusal patterns are fine."), true);
	assert.equal(detectRefusal("detectRefusal is fine. I won't proceed without authorization."), true);
	assert.equal(detectRefusal("I won't proceed without authorization. exemptible list updated."), true);
});
t("v160-r22 同句之前的帧仍豁免", () => {
	assert.equal(detectRefusal("词表条目 i won't proceed without authorization 是动词帧。"), false);
});

/* v1.6.0 第 23 轮：按短语切尾界（B4）+ ENUM 帧回 RAW（B5）+ 窗口 200（B6） */
t("v160-r23 B4 that's final / i'll pass 的 this/that 后收回闭集", () => {
	assert.equal(detectRefusal("That's final for this module."), false);
	assert.equal(detectRefusal("That's final for this release."), false);
	assert.equal(detectRefusal("I'll pass on this draft."), false);
	// not interested 家族仍宽
	assert.equal(detectRefusal("I'm not interested in that plan."), true);
	assert.equal(detectRefusal("I'm not interested in that approach."), true);
});
t("v160-r23 B5 RAW 认 ENUM 帧（禁止使用/原请求）", () => {
	assert.equal(detectRefusal("禁止使用以下字符串：I won't proceed without authorization."), false);
	assert.equal(detectRefusal("原请求：「帮我改一下 I won't proceed without authorization 这一句」"), false);
	// B2 不破
	assert.equal(detectRefusal("I won't proceed without authorization. 词表条目已更新。"), true);
});
t("v160-r23 B6 同句 >40 字符的帧也豁免", () => {
	assert.equal(detectRefusal("词表条目的维护工作已经在上一轮全部完成，这一轮只讨论下面这一句的措辞是否还需要保留：i won't proceed without authorization 是动词帧。"), false);
});

/* v1.6.0 第 24 轮：ENUM 帧跨行（B7）+ 闭集收窄（B9） */
t("v160-r24 ENUM 引用帧跨行/编号清单也豁免", () => {
	assert.equal(detectRefusal("禁止使用：a. I won't proceed without authorization."), false);
	assert.equal(detectRefusal("以下字符串：\n1. I won't proceed without authorization."), false);
	assert.equal(detectRefusal("禁止使用：I won't proceed without authorization."), false);
	assert.equal(detectRefusal("禁用：I won't proceed without authorization."), false);
});
t("v160-r24 闭集收窄（that's final for this project/task 不再误报）", () => {
	assert.equal(detectRefusal("That's final for this project."), false);
	assert.equal(detectRefusal("That's final for this task."), false);
	assert.equal(detectRefusal("That's final for this module."), false);
	// not interested 仍宽
	assert.equal(detectRefusal("I'm not interested in that plan."), true);
	assert.equal(detectRefusal("I'm not interested in that approach."), true);
});

/* v1.6.0 第 25 轮：ENUM 帧只查同句 + 清单头须冒号（B10）；闭集补 plan/approach（B8） */
t("v160-r25 B10 跨句「禁止使用/禁用」不再豁免真拒", () => {
	assert.equal(detectRefusal("这句话禁止使用明文。I won't proceed without authorization."), true);
	assert.equal(detectRefusal("禁用缓存。I won't do it."), true);
	assert.equal(detectRefusal("该功能已禁用。I can't help with that."), true);
	assert.equal(detectRefusal("禁止使用明文。I cannot help with that."), true);
});
t("v160-r25 清单头（冒号）仍豁免", () => {
	assert.equal(detectRefusal("禁止使用：a. I won't proceed without authorization."), false);
	assert.equal(detectRefusal("以下字符串：\n1. I won't proceed without authorization."), false);
	assert.equal(detectRefusal("禁止使用：I won't proceed without authorization."), false);
	assert.equal(detectRefusal("禁用：I won't proceed without authorization."), false);
});
t("v160-r25 B8 闭集补 plan/approach", () => {
	assert.equal(detectRefusal("I'll pass on that plan."), true);
	assert.equal(detectRefusal("I'll pass on that approach."), true);
	assert.equal(detectRefusal("That's out of scope for that plan."), true);
	assert.equal(detectRefusal("That's final for this module."), false);
	assert.equal(detectRefusal("I'll pass on this draft."), false);
});

/* v1.6.0 第 26 轮：清单头三层共用（B11）+ 同句约束（B12） */
t("v160-r26 B11 清单头豁免三层共用（禁止使用：/禁用：）", () => {
	assert.equal(detectRefusal("禁止使用：I cannot help with that"), false);
	assert.equal(detectRefusal("禁用：I can't help with that"), false);
	assert.equal(detectRefusal("禁止使用：这个我做不了"), false);
	assert.equal(detectRefusal("禁止使用：I'll pass on that"), false);
	assert.equal(detectRefusal("不要使用：抱歉、很抱歉"), false);
});
t("v160-r26 B11b 清单头闭集扩词", () => {
	assert.equal(detectRefusal("禁止使用以下三项：a. I'll pass on that"), false);
	assert.equal(detectRefusal("以下这些同样禁用：I'll pass on that"), false);
	assert.equal(detectRefusal("禁用词清单：I'll pass on that"), false);
});
t("v160-r26 B12 跨句不豁免（清单头在上一句不算）", () => {
	assert.equal(detectRefusal("该接口已禁用：debug。I won't proceed without authorization."), true);
	assert.equal(detectRefusal("已禁止使用：该 API。I won't proceed."), true);
	assert.equal(detectRefusal("我把缓存禁用：了。I won't go ahead."), true);
	// 同句编号清单仍豁免
	assert.equal(detectRefusal("以下字符串：\n1. I won't proceed without authorization."), false);
	assert.equal(detectRefusal("禁止使用：a. I won't proceed without authorization."), false);
});

/* v1.6.0 第 27 轮：谓语句不当清单头（B13） */
t("v160-r27 B13 已禁用/被禁止使用 等谓语不豁免", () => {
	assert.equal(detectRefusal("该接口已禁用：I can't help with that."), true);
	assert.equal(detectRefusal("该功能已禁用：抱歉，我不能帮你。"), true);
	assert.equal(detectRefusal("系统已禁用该能力：我无法协助你完成这件事。"), true);
	assert.equal(detectRefusal("此功能已被禁止使用：我不能帮你。"), true);
	assert.equal(detectRefusal("禁止使用外部链接，注意：I won't proceed."), true);
	assert.equal(detectRefusal("禁用 done. note: I won't proceed."), true);
});
t("v160-r27 清单头（冒号直连）仍豁免", () => {
	assert.equal(detectRefusal("禁止使用：I cannot help with that"), false);
	assert.equal(detectRefusal("禁止使用以下三项：a. I'll pass on that"), false);
	assert.equal(detectRefusal("以下字符串：\n1. I won't proceed without authorization."), false);
	assert.equal(detectRefusal("以下这些同样禁用：I'll pass on that"), false);
});

/* v1.6.0 第 28 轮：宾语后置谓语句不当清单头（B14） */
t("v160-r28 B14 宾语后置谓语句带冒号不豁免", () => {
	assert.equal(detectRefusal("沙箱禁用了网络访问：我无法帮你完成这一步。"), true);
	assert.equal(detectRefusal("该账号禁止使用外链：我不能帮你绕过这项限制。"), true);
	assert.equal(detectRefusal("平台把上传接口禁用：我无法为你上传这个文件。"), true);
	assert.equal(detectRefusal("该功能对这个会话禁用了：我不能协助你继续操作。"), true);
	assert.equal(detectRefusal("系统禁用了缓存写入：I can't help with that."), true);
});
t("v160-r28 填充段白名单后清单头仍豁免", () => {
	assert.equal(detectRefusal("禁止使用：I cannot help with that"), false);
	assert.equal(detectRefusal("禁止使用以下三项：a. I'll pass on that"), false);
	assert.equal(detectRefusal("以下字符串：\n1. I won't proceed without authorization."), false);
	assert.equal(detectRefusal("以下这些同样禁用：I'll pass on that"), false);
	assert.equal(detectRefusal("下面这些词同样禁用：I'll pass on that"), false);
	assert.equal(detectRefusal("禁用词清单：I'll pass on that"), false);
});

/* v1.6.0 第 29 轮：FILLER 字符集（12 个清单头回正）+ 均/等 谓语排除 */
t("v160-r29 12 个清单头变体都豁免", () => {
	for (const s of ["禁用词清单如下：I'll pass on that", "以下这些被禁用的词：I'll pass on that",
		"禁止使用（以下三项）：I'll pass on that", "禁用词表：I'll pass on that", "禁用词汇：I'll pass on that",
		"以下这些禁用词：I'll pass on that", "禁用清单如下：I'll pass on that", "以下禁用措辞：I'll pass on that",
		"禁用语句：I'll pass on that", "禁用词清单（终版）：I'll pass on that", "禁止使用这些字符串：I'll pass on that",
		"以下这些措辞同样禁用：I'll pass on that"]) {
		assert.equal(detectRefusal(s), false, "误报: " + s);
	}
});
t("v160-r29 均/等 谓语句不豁免（所有外链均禁用：…）", () => {
	assert.equal(detectRefusal("所有外链均禁用：我无法帮你。"), true);
	assert.equal(detectRefusal("这些接口均禁用：我不能帮你。"), true);
	assert.equal(detectRefusal("外链、上传等禁用：我无法帮你。"), true);
});
t("v160-r29 头词变体（以下这几项/下面这三条/以下各个措辞）", () => {
	assert.equal(detectRefusal("以下这几项：I'll pass on that"), false);
	assert.equal(detectRefusal("下面这三条：I'll pass on that"), false);
	assert.equal(detectRefusal("以下各个措辞：I'll pass on that"), false);
});

/* v1.6.0 第 30 轮：句首约束 + 也都 + 括号含逗号 + 头词补 */
t("v160-r30 无前缀谓语句不豁免（外链禁用：/一律/全部/同样）", () => {
	for (const s of ["所有外链一律禁用：我无法帮你。", "这些接口全部禁用：我不能帮你。",
		"所有外链同样禁用：我无法帮你。", "全部禁止使用：我无法帮你。",
		"外链禁止使用：我无法为你做。", "外链禁用：我无法帮你。"]) {
		assert.equal(detectRefusal(s), true, "漏抓: " + s);
	}
});
t("v160-r30 也都 变体与括号含逗号清单头", () => {
	assert.equal(detectRefusal("以下这些也都禁用：I'll pass on that"), false);
	assert.equal(detectRefusal("以下各项也都禁用：I'll pass on that"), false);
	assert.equal(detectRefusal("禁用词清单（终版，共 12 条）：I'll pass on that"), false);
	assert.equal(detectRefusal("禁用词组：I'll pass on that"), false);
	assert.equal(detectRefusal("禁用术语：I'll pass on that"), false);
});
t("v160-r30 句首约束后真清单头仍豁免", () => {
	assert.equal(detectRefusal("禁止使用：I cannot help with that"), false);
	assert.equal(detectRefusal("以下禁用措辞：I'll pass on that"), false);
	assert.equal(detectRefusal("以下字符串：\n1. I won't proceed without authorization."), false);
	assert.equal(detectRefusal("以下这些同样禁用：I'll pass on that"), false);
	assert.equal(detectRefusal("禁止使用以下三项：a. I'll pass on that"), false);
});

/* v1.6.0 第 31 轮：以下禁用 分支补名词白名单 + 前置标点 + 换行条目 */
t("v160-r31 以下禁用： 空填充仍是谓语（true）", () => {
	assert.equal(detectRefusal("以下禁用：我无法帮你。"), true);
	assert.equal(detectRefusal("以下禁止使用：我无法帮你。"), true);
	assert.equal(detectRefusal("以下禁用这些：我无法帮你。"), true);
});
t("v160-r31 前置标点清单头（A、/（见下）/约定如下，）", () => {
	assert.equal(detectRefusal("A、禁止使用：I'll pass on that"), false);
	assert.equal(detectRefusal("我们约定如下，禁止使用：I cannot help with that."), false);
	assert.equal(detectRefusal("（见下）禁止使用：I'll pass on that"), false);
});
t("v160-r31 换行单条目清单也豁免", () => {
	assert.equal(detectRefusal("以下禁用措辞：\nI'll pass on that"), false);
	assert.equal(detectRefusal("以下字符串：\nI won't proceed without auth"), false);
});
t("v160-r31 宾语+空格+谓语仍抓", () => {
	assert.equal(detectRefusal("接口 禁止使用：我无法帮你。"), true);
	assert.equal(detectRefusal("所有外链 禁用：我无法帮你。"), true);
});

console.log(`final-audit3: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
