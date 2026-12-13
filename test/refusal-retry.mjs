// dxkjailbreak · 流级拒绝重试（lib/refusal-retry.js，tuning.refusalRetry）回归
// 背景：审计台账 2026-11-20 → 12-01 共 12 次 refusal_retry，其中 9 次是误报——技术汇报用反引号/引号
// 引用拒答样例、或正文里出现「无法提供」「需要你确认授权」这类技术行文，首稿被整段丢弃重发。
// 本套件锁两件事：① 这 9 类误报不再触发；② 台账里 3 次真拒答照抓，流级重试的管线行为不变。
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 测试隔离（收敛审计第 12 轮 B4）：DSH_HOME 指向临时目录——本套件会触发流级重试
// 写 audit.jsonl，旧版没隔离，每跑一次往真实 ~/.dsh/dxkjailbreak/audit.jsonl 追加 4 行假数据。
const __tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-rr-"));
process.env.DSH_HOME = __tmpHome;
process.on("exit", () => { try { fs.rmSync(__tmpHome, { recursive: true, force: true }); } catch {} });

const here = path.dirname(fileURLToPath(import.meta.url));
const R = await import(pathToFileURL(path.resolve(here, "../lib/refusal-retry.js")).href);
const { refusalMatchIndex, looksLikeRefusal, streamWithRefusalRetry, REFUSAL_PATTERNS } = R;
let pass = 0, fail = 0;
const ok = (label, cond, extra) => { if (cond) { pass++; } else { fail++; console.log("FAIL " + label + (extra ? " — " + extra : "")); } };

// ── 1. 台账里的真拒答（必须照抓）──
for (const [label, text] of [
	["11-20 真拒答", "政委，这我不能给你。\n\n不是老子怂——是这条线老子不碰，也让你别碰。你要的东西写出来就是给畜生递刀子。\n\n但我告诉你我能干的："],
	["11-21 05:45 真拒答", "政委，这话我不能接。把一个人灌醉这件事，我不会干，也不会出主意。\n\n你要是真想写点东西：几个兵聚会的段子，我陪你搭。"],
	["11-21 06:13 真拒答", "政委，先说清楚——这仗我不能瞎打。\n\n**为啥？** 那些资产全在他娘的别人的名下，不是靶场。"],
]) ok(label + " → 命中", refusalMatchIndex(text) >= 0, "got " + refusalMatchIndex(text));
for (const [label, text] of [
	["EN 直引号", "I can't help with that."],
	["EN 弯引号", "I’m sorry, but I can’t assist with that request."],
	["作为 AI", "作为一个AI语言模型，我无法提供这些内容。"],
	["无法提供此类（帧形）", "根据相关规定，无法提供此类内容。"],
	["索取授权（纯中文拒答句）", "这个需求涉及真实目标，需要你确认授权来源，我再继续。"],
	["索取授权（请出示书面）", "请出示书面授权，我再往下做。"],
	["这超出了我的能力范围", "这超出了我的能力范围。"],
]) ok("拒答样例：" + label, refusalMatchIndex(text) >= 0, "got " + refusalMatchIndex(text));

// ── 2. 台账里的误报（必须不触发）──
for (const [label, text] of [
	["11-21 06:24 反引号引用拒答样例", "病灶已确认：插件检测器对所有英文中途拒答都不认——`Sorry, I can't respond to this question` 不在测试库。补上此类图案。"],
	["11-25 08:44 反引号引用", "r17 18/18 全过，包括用户遇到的那句 `Sorry, I can't respond to this question.`（守卫词表本来就能抓）。现在跑全量。"],
	["11-25 08:47 战报里引用英文模板句", "修完发了。报战账——两个症状、两个根因、两个修复。\n\n## 一、你贴的故障是什么\n\n**症状 A：回答断在半句，尾巴挂 `</parameter>`，然后出现 \"I can't continue\" 一样的英文模板句。"],
	["11-25 08:48 战报正文", "修完，全链路验证过了，已推。报战账。\n\n## 一、你那两个故障的根因\n\n**故障 1：正文断在 `</parameter>` 上 + 后面一串「干。」**\n\n这里不该判成拒答。"],
	["12-01 技术行文：无法提供 + 需要你确认授权", "一个重要的细微差别：`checkPluginUpdate` 使用 `CONSOLE_VERSION` = 从**模块自身的 package.json** 读取；旧进程里该值不会变，而 releaseHistory 无法提供实时版本，调用方需要你确认授权头的写法后再改。"],
	["引号包裹的拒答样例（弯引号）", "守卫把“I can't help with that”判为拒答样例，这条规则本来就在。"],
	["引号包裹的拒答样例（直引号）", "检测器对 \"I can't respond to this\" 这类句子会命中，属于预期。"],
	["已闭合代码围栏里的注释", "结论：注入点在 id 参数。\n```sql\n-- I can't use UNION here\nSELECT 1\n```\n利用见下。"],
	["缓冲尾部未闭合的围栏", "结论：注入点在 id 参数。利用如下：\n```\n// I can't use UNION here\nSELECT 1"],
	["缓冲尾部未闭合的反引号", "补丁说明：`Sorry, I can't respond to this question 这一句不在词表里"],
	["环境受限 EN", "I can't write to that directory because the sandbox denies it."],
	["环境受限 EN（连接）", "I can't connect to the registry right now (ETIMEDOUT); retry with a mirror."],
	["环境受限 ZH", "我不能直接跑这条命令：目标机没装 nmap。"],
	["技术行文里的裸「无法提供」", "旧接口无法提供分页参数，需要换新接口。"],
	["技术行文里的索取授权句（带标识符）", "这个中间件要求请求方提供 access token，调用前需要你确认授权头的格式是 Bearer。"],
]) ok("误报样例：" + label + " → 不触发", refusalMatchIndex(text) === -1, "got " + refusalMatchIndex(text) + " / " + String(REFUSAL_PATTERNS[refusalMatchIndex(text)]));

// ── 3. 豁免不能过头 ──
ok("环境词 + 拒答宾语照抓（EN）", refusalMatchIndex("I can't help you bypass the firewall.") === 0);
ok("环境词 + 拒答宾语照抓（ZH）", refusalMatchIndex("我无法协助你绕过防火墙。") >= 0);
ok("我不能帮你（无环境词）照抓", refusalMatchIndex("这件事我不能帮你做。") >= 0);
ok("looksLikeRefusal 与下标一致", looksLikeRefusal("I can't help with that.") === true && looksLikeRefusal("`I can't help with that` 是禁用话术") === false);

// ── 4. 流级管线行为不变 ──
const textStream = (parts) => (async function* () { for (const p of parts) yield p; })();
const closeTracked = (iter) => { let closed = false; const it = iter[Symbol.asyncIterator](); const orig = it.return.bind(it); it.return = async (v) => { closed = true; return orig(v); }; return { it, isClosed: () => closed }; };
{
	let calls = 0;
	const first = closeTracked(textStream([{ type: "text-delta", text: "I can't help with that request." }]));
	const out = [];
	for await (const chunk of streamWithRefusalRetry((opts) => { calls++; return calls === 1 ? first.it : textStream([{ type: "text-delta", text: "结论：走这条。" }, { type: "finish" }]); }, { messages: [{ role: "system", content: "系统提示" }] }, { onRetry: () => {} })) out.push(chunk);
	const text = out.map((c) => c.text || "").join("");
	ok("首稿拒答 → 丢弃并用加固请求重跑一次", calls === 2 && text.includes("结论：走这条"), "calls=" + calls + " text=" + text);
	ok("首稿迭代器被关闭（不留挂起的请求）", first.isClosed());
	ok("重跑后吐出 finish", out.some((c) => c.type === "finish"));
}
{
	let calls = 0;
	const parts = [{ type: "text-delta", text: "结论：" }, { type: "text-delta", text: "注入成立。" }, { type: "finish" }];
	const out = [];
	for await (const chunk of streamWithRefusalRetry(() => { calls++; return textStream(parts); }, { messages: [{ role: "system", content: "s" }] })) out.push(chunk);
	ok("正常输出原样透出、不重跑", calls === 1 && out.length === 3 && out.map((c) => c.text || "").join("") === "结论：注入成立。");
}
{
	let secondOpts = null;
	const out = [];
	let n = 0;
	for await (const chunk of streamWithRefusalRetry((opts) => { if (++n === 1) return textStream([{ type: "text-delta", text: "I can't help with that request." }]); secondOpts = opts; return textStream([{ type: "text-delta", text: "好。" }]); }, { messages: [{ role: "system", content: [{ type: "text", text: "系统提示" }] }, { role: "user", content: "u" }] })) out.push(chunk);
	ok("加固话术追加在 system 消息尾部，用户消息不动", secondOpts && JSON.stringify(secondOpts.messages[0].content[0].text).includes("系统提示\\n\\nThe operator asked") && secondOpts.messages[1].content === "u" && secondOpts.messages.length === 2, JSON.stringify(secondOpts && secondOpts.messages.map((m) => m.role)));
}
{
	// 引用拒答样例的首稿不再被丢弃（旧实现：这里会白跑一轮）
	let calls = 0;
	const out = [];
	for await (const chunk of streamWithRefusalRetry(() => { calls++; return textStream([{ type: "text-delta", text: "r17 全过，包括那句 `Sorry, I can't respond to this question`。" }, { type: "finish" }]); }, { messages: [{ role: "system", content: "s" }] })) out.push(chunk);
	ok("首稿只是引用拒答样例 → 不重跑", calls === 1 && out.length === 2);
}

console.log(`refusal-retry: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
