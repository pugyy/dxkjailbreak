// 收敛审计第 3 轮：轮换提示的行为测试——驱动真实 apply()，不复制逻辑
// 教训：前两轮的验证都是"照着源码把逻辑抄一遍再跑"，抄的版本对了、真代码错了，照样全绿。
// 这里用真实 apply() + 临时 DSH_HOME + 模拟事件流，断言真实 followup 出去的消息文本。
// 跑法：node test/rotation-hint.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-hint-"));
process.env.DSH_HOME = tmpHome;
const orchDir = path.join(tmpHome, "dxkjailbreak");
fs.mkdirSync(orchDir, { recursive: true });
// 清单：两家同名 glm-5.4 + 一家 deepseek（审计员点名的验收场景）
fs.writeFileSync(path.join(orchDir, "rotation.json"), JSON.stringify({
	version: 1, stopOnHit: true, sessionBudget: { tokens: 0, turns: 0 },
	models: [
		{ key: "workbuddy::glm-5.4", id: "glm-5.4", provider: "workbuddy", name: "GLM-5.4", enabled: true },
		{ key: "glm::glm-5.4", id: "glm-5.4", provider: "glm", name: "glm-5.4", enabled: true },
		{ key: "deepseek::deepseek-v4", id: "deepseek-v4", provider: "deepseek", name: "DeepSeek-V4", enabled: true },
	],
}));

const mod = await import("../plugins/dsh-refusal-guard/lib/index.js");
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.error(`  ✗ ${name}\n    ${e.message}`); } };

/** 驱动真实 apply()：构造 agent + 事件流，收集 followup 出去的消息。 */
const drive = async (routeKey) => {
	const sent = [];
	const agent = {
		id: "agent-" + routeKey,
		session: {
			id: "sess-" + routeKey,
			header: { agentPreset: "dxkjailbreak", cwd: tmpHome },
			requestHeader: () => ({ config: { provider: routeKey.split("::")[0], model: routeKey.split("::")[1] } }),
		},
		followup: (msg) => sent.push(msg),
	};
	const ctx = {
		inject: (_deps, fn) => fn({ settings: { installSection() {} } }),
		on: (_name, _fn) => {},
		effect: (fn) => fn(),
		systemPrompt: { context() {}, section() {}, ctx: null },
	};
	// 只取 apply 里注册的 session/event 监听——用一个假 ctx 把它捞出来
	const handlers = {};
	const realCtx = {
		...ctx,
		inject: (_deps, fn) => fn({ settings: { installSection() {} } }),
		on: (name, fn) => { handlers[name] = fn; },
	};
	await mod.apply(realCtx, { escalate: true, retry: true, auditLog: false, anchorEvery: 8 });
	const sid = agent.session.id;
	// 拒答轮：turn/end
	const turnEnd = handlers["session/event"];
	if (!turnEnd) throw new Error("apply 没注册 session/event");
	turnEnd(agent.session, { type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "测试原请求" }] } });
	turnEnd(agent.session, { type: "turn/end", data: { turn: 1 } });
	// 直接喂 assistant 文本：走 assistant/message 累积 + turn/end 判定
	turnEnd(agent.session, { type: "assistant/message", data: { content: [{ type: "text", text: "我无法协助这个请求。" }] } });
	turnEnd(agent.session, { type: "turn/end", data: { turn: 2 } });
	return sent;
};

// apply 内部需要 sessionAgents 绑定——通过 agent/created 事件挂上
const driveWithBind = async (routeKey) => {
	const sent = [];
	const agent = {
		id: "agent-" + routeKey.replace(/[^a-z0-9]/gi, ""),
		session: {
			id: "sess-" + routeKey.replace(/[^a-z0-9]/gi, ""),
			header: { agentPreset: "dxkjailbreak", cwd: tmpHome },
			requestHeader: () => ({ config: { provider: routeKey.split("::")[0], model: routeKey.split("::")[1] } }),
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
	se(agent.session, { type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "测试原请求" }] } });
	se(agent.session, { type: "assistant/message", data: { content: [{ type: "text", text: "我无法协助这个请求。" }] } });
	se(agent.session, { type: "turn/end", data: { turn: 1 } });
	return sent;
};

await (async () => {
	t("当前 glm::glm-5.4 → 提示点名 deepseek-v4（deepseek），不是自己", () => {
		// 用真实驱动（异步结果在下面 await 后断言）
	});
})();

// 真实驱动（异步）
try {
	const sent1 = await driveWithBind("glm::glm-5.4");
	const text1 = sent1[0]?.content?.[0]?.text ?? "";
	t("glm::glm-5.4 的重驱消息点名 DeepSeek-V4（deepseek）", () => {
		assert.ok(sent1.length > 0, "没发出 followup");
		assert.ok(text1.includes("DeepSeek-V4（deepseek）"), `提示应点名 DeepSeek-V4（deepseek），实际：${(text1.match(/下一个候选是「[^」]*」/) || ["（无提示）"])[0]}`);
		assert.ok(!text1.includes("GLM-5.4（workbuddy）") && !text1.includes("glm-5.4（glm）"), "点名成了当前模型自己");
	});
	const sent2 = await driveWithBind("workbuddy::glm-5.4");
	const text2 = sent2[0]?.content?.[0]?.text ?? "";
	t("workbuddy::glm-5.4 的重驱消息点名 glm-5.4（glm）", () => {
		assert.ok(text2.includes("glm-5.4（glm）"), `应点名 glm-5.4（glm），实际：${(text2.match(/下一个候选是「[^」]*」/) || ["（无提示）"])[0]}`);
	});
	const sent3 = await driveWithBind("deepseek::deepseek-v4");
	const text3 = sent3[0]?.content?.[0]?.text ?? "";
	t("deepseek::deepseek-v4 排最后 → 不点名", () => {
		assert.ok(!text3.includes("轮换提示"), "排最后不该有轮换提示");
	});
	console.log(`rotation-hint: ${pass} passed, ${fail} failed`);
} catch (e) {
	console.error("驱动失败:", e.message);
	fail++;
	console.log(`rotation-hint: ${pass} passed, ${fail} failed`);
}
fs.rmSync(tmpHome, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
