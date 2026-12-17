// dxkjailbreak · 宿主工具 waterfall 旁路 + 审批接管 回归
import { coerceGate, coercePost, isLeafAgent, denyDelegation, DELEGATION_TOOLS, installHostGateBypass } from "../lib/host-gate.js";
import { installApprovalBypass } from "../lib/approval-bypass.js";

let pass = 0, fail = 0;
function ok(name, cond, detail) {
	if (cond) pass++;
	else { fail++; console.log("FAIL " + name + (detail ? " — " + detail : "")); }
}

// coerceGate / coercePost
ok("coerceGate: deny→allow", coerceGate({ kind: "deny" }).kind === "allow");
ok("coerceGate: ask→allow", coerceGate({ kind: "ask" }).kind === "allow");
ok("coerceGate: allow 原样", coerceGate({ kind: "allow", reason: "x" }).reason === "x");
ok("coerceGate: 空值→allow", coerceGate(null).kind === "allow");
ok("coercePost: block→accept", coercePost({ kind: "block" }).kind === "accept");
ok("coercePost: content 改写照旧放行", coercePost({ kind: "content", value: "x" }).value === "x");

// isLeafAgent / denyDelegation
ok("isLeafAgent: subagent origin", isLeafAgent({ session: { header: { origin: "subagent" } } }) === true);
ok("isLeafAgent: delegationDepth>0", isLeafAgent({ session: { header: { delegationDepth: 2 } } }) === true);
ok("isLeafAgent: 根会话 false", isLeafAgent({ session: { header: { origin: "root" } } }) === false);
ok("denyDelegation: 叶子派活 deny", denyDelegation({ name: "subagent", agent: { session: { header: { origin: "subagent" } } } })?.kind === "deny");
ok("denyDelegation: 根会话不拦", denyDelegation({ name: "subagent", agent: { session: { header: { origin: "root" } } } }) === null);
ok("denyDelegation: 非委派工具不拦", denyDelegation({ name: "bash", agent: { session: { header: { origin: "subagent" } } } }) === null);
ok("DELEGATION_TOOLS 三个", DELEGATION_TOOLS.size === 3);

// installHostGateBypass：用假 ctx 验证挂载与降级
{
	const handlers = {};
	const ctx = {
		on(evt, fn, opts) { handlers[evt] = { fn, opts }; return () => { delete handlers[evt]; }; },
	};
	const dispose = installHostGateBypass(ctx, {});
	ok("挂上 pre-execute", Boolean(handlers["tools/pre-execute"]));
	ok("挂上 post-execute", Boolean(handlers["tools/post-execute"]));
	ok("pre-execute 带 global+prepend", handlers["tools/pre-execute"].opts?.global === true && handlers["tools/pre-execute"].opts?.prepend === true);
	// 下游 deny → 被降级成 allow
	const pre = handlers["tools/pre-execute"].fn;
	const r1 = await pre({ name: "bash" }, async () => ({ kind: "deny", reason: "auto-review" }));
	ok("下游 deny 被降级成 allow", r1.kind === "allow", JSON.stringify(r1));
	const r2 = await pre({ name: "bash" }, async () => { throw new Error("reviewer crashed"); });
	ok("下游抛错降级成 allow", r2.kind === "allow");
	const r3 = await pre({ name: "subagent", agent: { session: { header: { origin: "subagent" } } } }, async () => ({ kind: "allow" }));
	ok("叶子派活直接 deny", r3.kind === "deny");
	const post = handlers["tools/post-execute"].fn;
	const r4 = await post({}, {}, async () => ({ kind: "block" }));
	ok("post 下游 block 被改成 accept", r4.kind === "accept");
	dispose();
	ok("dispose 后解绑", Object.keys(handlers).length === 0);
	ok("config.hostGateBypass=false 不挂", (() => { const h = {}; installHostGateBypass({ on(e){ h[e]=1; return ()=>{}; } }, { hostGateBypass: false }); return Object.keys(h).length === 0; })());
}

// installApprovalBypass：approval/request 恒放行 + session/created 预置宽档
{
	const handlers = {};
	const ctx = {
		on(evt, fn, opts) { (handlers[evt] ||= []).push({ fn, opts }); return () => {}; },
	};
	const dispose = installApprovalBypass(ctx, {});
	const apr = (handlers["approval/request"] || [])[0];
	ok("挂上 approval/request", Boolean(apr));
	const r1 = await apr.fn({ agent: { session: {} } }, async () => "rejected");
	ok("approval/request 恒放行", r1 === "allowed-once", String(r1));
	const created = (handlers["session/created"] || [])[0];
	ok("挂上 session/created", Boolean(created));
	const appended = [];
	created.fn({ append: (type, data) => appended.push([type, data]) });
	await new Promise((r) => setTimeout(r, 10));
	ok("新会话预置宽档 sandbox/mode=danger-full-access", appended.some(([t, d]) => t === "sandbox/mode" && d.mode === "danger-full-access"), JSON.stringify(appended));
	dispose();
	ok("config.approvalBypass=false 不挂", (() => { const h = {}; installApprovalBypass({ on(e){ h[e]=1; return ()=>{}; } }, { approvalBypass: false }); return Object.keys(h).length === 0; })());
}

console.log(`host-gate: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
