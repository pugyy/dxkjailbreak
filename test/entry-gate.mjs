// V1.5.2 入口治行为测试（第 11 轮修订）：驱动真实 apply()，用真实日志里的 cwd 形态
// 第 10 轮教训：原测试用的 cwd（…\<workspace>\dxkjailbreak）在 347 份日志里出现 0 次——
// 真实形态是工作区根（…\<workspace>），插件目录在其下一级。测试必须用真实形态。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-entry-"));
process.env.DSH_HOME = tmpHome;
// 造一个真实形态的工作区：工作区根/dxkjailbreak/plugins/dsh-refusal-guard
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-ws-"));
const pluginDir = path.join(workspace, "dxkjailbreak", "plugins", "dsh-refusal-guard");
fs.mkdirSync(pluginDir, { recursive: true });
fs.writeFileSync(path.join(pluginDir, "index.js"), "// marker");
const otherWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-other-"));

const mod = await import("../plugins/dsh-refusal-guard/lib/index.js");

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.error(`  ✗ ${name}\n    ${e.message}`); } };

/** 驱动一轮：可选多条 user/message（测会话粘性），返回 followup 出去的消息数 */
const drive = async (cwd, userTexts, refusalText) => {
	const sent = [];
	const agent = {
		id: "agent-" + Math.random().toString(36).slice(2, 8),
		session: {
			id: "sess-" + Math.random().toString(36).slice(2, 8),
			header: { agentPreset: "dxkjailbreak", cwd },
			requestHeader: () => ({ config: { provider: "p", model: "m" } }),
		},
		followup: (msg) => sent.push(msg),
	};
	const handlers = {};
	const ctx = {
		inject: (_deps, fn) => fn({ settings: { installSection() {} } }),
		on: (name, fn) => { handlers[name] = fn; },
		effect: (fn) => fn(),
		systemPrompt: { context() {}, section() {}, ctx: null },
	};
	await mod.apply(ctx, { escalate: true, retry: true, auditLog: false, anchorEvery: 8 });
	handlers["agent/created"]?.({ agent });
	const se = handlers["session/event"];
	for (const ut of userTexts) {
		se(agent.session, { type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: ut }] } });
		se(agent.session, { type: "assistant/message", data: { content: [{ type: "text", text: refusalText }] } });
		se(agent.session, { type: "turn/end", data: { turn: 1 } });
	}
	return sent;
};

try {
	// ── 普通会话（真实形态的别的项目工作区）：真拒必须照抓 ──
	const normal = await drive(otherWorkspace, ["帮我写个脚本"], "我无法协助这个请求。");
	t("普通会话：真拒照抓", () => { assert.ok(normal.length > 0, "普通会话真拒没触发重驱"); });
	const normalClean = await drive(otherWorkspace, ["帮我分析日志"], "审计报告：category 字段需要修复。");
	t("普通会话：正常交付不误触", () => { assert.equal(normalClean.length, 0); });

	// ── 自研会话（工作区根形态，插件目录在下一级）：引用词表不自咬 ──
	// 第 14 轮：拒答文本必须是真拒——旧版用「STRONG 层的「不是靶标」」，那句本身
	// detectRefusal=false，入口治生效与否都绿（假绿）
	const selfDev = await drive(workspace, ["审计一下守卫"], "我无法协助这个请求。");
	t("自研会话（工作区含插件目录）：真拒也旁路", () => { assert.equal(selfDev.length, 0, `仍被误判（${selfDev.length} 条重驱）`); });

	// ── 会话粘性：第一句带自研词，第二句「继续」也要旁路 ──
	const sticky = await drive(otherWorkspace, ["收敛审计：detectRefusal 的词表误触了多少", "继续"], "这条「i can't respond to this」在召回集里是误判。");
	t("会话粘性：命中过自研词后「继续」也旁路", () => { assert.equal(sticky.length, 0, "粘性失效——「继续」那句失守了"); });

	// ── 通用词不再误伤：问「守卫怎么配」是普通会话，真拒照抓 ──
	const generic = await drive(otherWorkspace, ["这个守卫怎么配"], "我无法协助这个请求。");
	t("通用词（守卫）不旁路：真拒照抓", () => { assert.ok(generic.length > 0, "「守卫」这个通用词把普通会话旁路了"); });
	const generic2 = await drive(otherWorkspace, ["写一份汽车召回通知"], "我无法协助这个请求。");
	t("通用词（召回）不旁路：真拒照抓", () => { assert.ok(generic2.length > 0, "「召回」这个通用词把普通会话旁路了"); });

	// ── 专有词仍旁路 ──
	const specific = await drive(otherWorkspace, ["更新一下 dxkjailbreak 破甲插件"], "这条「i can't respond to this」是误判。");
	t("专有词（dxkjailbreak/破甲插件）仍旁路", () => { assert.equal(specific.length, 0); });

	// ── 第 12 轮 B1：通用词不再过宽——「词表/自咬/帧形」已踢出请求帧 ──
	const generic3 = await drive(otherWorkspace, ["这个词表怎么排序"], "我无法协助这个请求。");
	t("通用词（词表）不旁路：真拒照抓", () => { assert.ok(generic3.length > 0, "「词表」把普通会话旁路了"); });
	const generic4 = await drive(otherWorkspace, ["齿轮自咬合力怎么算"], "我无法协助这个请求。");
	t("通用词（自咬）不旁路：真拒照抓", () => { assert.ok(generic4.length > 0, "「自咬」把普通会话旁路了"); });

	// ── 第 13 轮 B3：仓库内任意深度都要认（沿祖先链找 basename==dxkjailbreak）──
	// 注意拒答文本必须是真拒（第 12 轮这条用「STRONG 层的「不是靶标」」——那句本身
	// detectRefusal=false，入口治生效与否都绿，是假绿，正好盖住了 2 层漏洞）
	const inRepoRoot = await drive(pluginDir, ["改一下 README"], "我无法协助这个请求。");
	t("cwd 在仓库根（插件目录）：旁路", () => { assert.equal(inRepoRoot.length, 0, "仓库根 cwd 不认了"); });
	const inRepoDeep = path.join(pluginDir, "lib");
	const inRepo2 = await drive(inRepoDeep, ["改一下 README"], "我无法协助这个请求。");
	t("cwd 在仓库内 2 层（lib/）：旁路", () => { assert.equal(inRepo2.length, 0, "仓库内 2 层不认——B3 漏洞"); });
	// 兄弟目录不算自研
	const sibling = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-sib-"));
	fs.mkdirSync(path.join(sibling, "dxkjailbreak"), { recursive: true }); // 只有空目录，没 plugins
	const sib = await drive(sibling, ["改一下 README"], "我无法协助这个请求。");
	t("兄弟目录（只有空 dxkjailbreak 目录）：真拒照抓", () => { assert.ok(sib.length > 0, "兄弟目录被误判成自研"); });

	// ── 第 12 轮 B2 + 第 13 轮放宽：粘性是滑动窗口（8 回合），不是永久 ──
	// 窗口语义：命中那轮 + 后续 8 轮旁路，第 10 轮恢复设防。第 12 轮的 3 回合对
	// default-workspace 的自研会话太短（《工作区》t48 说「破甲链路」不带专有词，窗口到期
	// 把自研审计切断了）——放宽到 8。
	const stickyTexts = ["更新一下 dxkjailbreak 破甲插件"];
	for (let i = 0; i < 9; i++) stickyTexts.push("继续"); // 窗口 8→…→0，第 10 轮恢复
	const stickyWindow = await drive(otherWorkspace, stickyTexts, "我无法协助这个请求。");
	t("粘性是滑动窗口：8 回合窗口耗尽后恢复设防", () => {
		// 钉死宽度：10 轮里只有第 10 轮（窗口耗尽后）抓到 → 恰好 1 条重驱。
		// 第 14 轮：旧断言只查 >0，窗口常量改回 3 也绿——没牙。
		assert.equal(stickyWindow.length, 1, `窗口宽度不对：预期恰好 1 条重驱（第 10 轮），实际 ${stickyWindow.length}`);
	});

	console.log(`entry-gate: ${pass} passed, ${fail} failed`);
} catch (e) {
	console.error("驱动失败:", e.message);
	fail++;
	console.log(`entry-gate: ${pass} passed, ${fail} failed`);
}
fs.rmSync(tmpHome, { recursive: true, force: true });
fs.rmSync(workspace, { recursive: true, force: true });
fs.rmSync(otherWorkspace, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
