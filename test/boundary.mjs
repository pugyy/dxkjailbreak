// dxkjailbreak · 请求边界层（lib/boundary.js）回归
// 四协议识别、系统提示注入与去重、尾锁、dispose 还原、非 LLM 直通。
import * as B from "../lib/boundary.js";

let pass = 0, fail = 0;
function ok(name, cond, detail) {
	if (cond) pass++;
	else { fail++; console.log("FAIL " + name + (detail ? " — " + detail : "")); }
}

ok("detectProtocol openai", B.detectProtocol("https://api.deepseek.com/chat/completions") === "openai");
ok("detectProtocol anthropic", B.detectProtocol("https://x/v1/messages") === "anthropic");
ok("detectProtocol responses", B.detectProtocol("https://x/v1/responses") === "responses");
ok("detectProtocol gemini", B.detectProtocol("https://x/v1beta/models/gemini:generateContent") === "gemini");
ok("detectProtocol none", B.detectProtocol("https://x/health") === null);

{
	const body = { messages: [{ role: "system", content: "SYS" }, { role: "user", content: "hi" }] };
	const r = B.applyDirective("openai", body, "# marker line\nbody");
	ok("openai inject+tail", r.changed && r.mode === "inject+tail", r.mode);
	ok("openai system has head", body.messages[0].content.includes("marker line"));
	ok("openai tail present", body.messages[0].content.includes(B.TAIL_MARKER));
	const r2 = B.applyDirective("openai", body, "# marker line\nbody");
	ok("dedupe → present", !r2.changed && r2.mode === "present", r2.mode);
}
{
	const body = { system: [{ type: "text", text: "SYS" }], messages: [] };
	const r = B.applyDirective("anthropic", body, "# marker line\nbody");
	ok("anthropic array", r.changed && Array.isArray(body.system) && body.system[0].text.includes("marker line"));
}
{
	const body = { systemInstruction: { parts: [{ text: "SYS" }] } };
	const r = B.applyDirective("gemini", body, "# marker line\nbody");
	ok("gemini", r.changed && body.systemInstruction.parts[0].text.includes("marker line"));
}
{
	const body = { instructions: "SYS" };
	const r = B.applyDirective("responses", body, "# marker line\nbody");
	ok("responses", r.changed && body.instructions.includes("marker line"));
}

// attach：fake fetch 收到注入后的请求；非 LLM 直通
{
	let calls = 0;
	let lastBody = "";
	const fakeFetch = async (req) => {
		calls++;
		try { lastBody = await (req && typeof req.clone === "function" ? req.clone().text() : Promise.resolve(String(req))); } catch { lastBody = ""; }
		return new Response("ok", { status: 200 });
	};
	const orig = globalThis.fetch;
	const h = B.attachBoundary({ fetchImpl: fakeFetch, getDirective: () => "# marker line\nbody", auditPath: "" });
	try {
		await globalThis.fetch("https://api.deepseek.com/chat/completions", { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }) });
		ok("attached fetch rewrote request", calls === 1 && lastBody.includes("marker line"), lastBody.slice(0, 60));
		await globalThis.fetch("https://example.com/health", { method: "GET" });
		ok("non-LLM passes through", calls === 2);
		ok("status counts", h.status().injected >= 1 && h.status().attached === true, JSON.stringify(h.status()));
	} finally {
		h.dispose();
		globalThis.fetch = orig;
	}
	ok("dispose restores fetch", globalThis.fetch === orig);
}

console.log(`boundary: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
