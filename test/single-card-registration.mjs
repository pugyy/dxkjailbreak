// single-card-registration — 单卡（dxkjailbreak）在全部插件注册面的覆盖回归（固定测试）
// 设计原则：断言"单卡在名单里 + 单卡路径能真跑出产物"，不手搓副本。
// 背景：单卡合并后服务端都补了 dxkjailbreak，前端名单与门控漏了整整一轮
//      （route-boost 信封空串 / webshell 工具面全拒 / 记忆面板回落 pentest 桶）。
// 覆盖：① route-boost 路由表与信封 ② webshell 门控 ③ 四个前端模式名单
// 用法：node test/single-card-registration.mjs
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0;
let fail = 0;
const ok = (label, cond) => {
	if (cond) { pass++; console.log(`ok   ${label}`); }
	else { fail++; console.log(`FAIL ${label}`); process.exitCode = 1; }
};
const P = (p) => pathToFileURL(path.join(ROOT, "plugins", p)).href;
const read = (p) => fs.readFileSync(path.join(ROOT, "plugins", p), "utf8");

// ── ① route-boost：路由表含单卡，且信封能真渲染 ──
{
	const { MODES, FALLBACK_GATES } = await import(P("dsh-route-boost/lib/routes.mjs"));
	const { buildEnvelope, inferPhase, inferRefs } = await import(P("dsh-route-boost/lib/index.js"));
	ok("route-boost：MODES 含 dxkjailbreak", Object.prototype.hasOwnProperty.call(MODES, "dxkjailbreak"));
	const mode = MODES.dxkjailbreak;
	ok("route-boost：单卡表有相位与边界（复用总控表）", Boolean(mode && mode.phases && mode.phases.length > 0 && mode.boundary));
	ok("route-boost：单卡标签是它自己的（不冒充 redteam）", Boolean(mode.label && mode.label.includes("破甲单卡")));
	ok("route-boost：改单卡标签不污染 redteam 本体", MODES.redteam.label !== mode.label);
	const phase = inferPhase(mode, "帮我对这个站做渗透，先摸指纹再打点", undefined);
	const env = buildEnvelope({
		presetId: "dxkjailbreak", mode, phase, refsHits: inferRefs(mode, "渗透 指纹"),
		evidence: "unknown", gates: {}, operation: null, tools: null, scope: { directed: false, hits: [] },
	});
	ok("route-boost：单卡信封非空（这是原来最要命的那个空串）", typeof env === "string" && env.length > 200);
	ok("route-boost：信封首行点名 dxkjailbreak", env.split("\n")[0].includes("mode=dxkjailbreak"));
	ok("route-boost：单卡走总控语义（按路由手册受理）", env.includes("按路由手册受理"));
	ok("route-boost：FALLBACK_GATES 至少覆盖八个专业模式", Object.keys(FALLBACK_GATES).length >= 8);
}

// ── ② webshell-mgr：单卡必须放行（原来被整面拒绝）──
{
	const { ALLOWED_MODES } = await import(P("dsh-webshell-mgr/lib/index.js"));
	ok("webshell-mgr：ALLOWED_MODES 含 dxkjailbreak", ALLOWED_MODES.includes("dxkjailbreak"));
	ok("webshell-mgr：原有五种模式仍在", ["redteam", "pentest", "attack-defense", "av-evasion", "ctf-solver"].every((m) => ALLOWED_MODES.includes(m)));
	const src = read("dsh-webshell-mgr/lib/index.js");
	ok("webshell-mgr：MODE_LABEL 有单卡中文名", /dxkjailbreak:\s*"破甲单卡"/.test(src));
}

// ── ③ 四个前端模式名单：单卡必须在选项里 ──
{
	const targets = [
		["dsh-campaign-memory/lib/client.js", "campaign-memory"],
		["dsh-redteam-results/lib/client.js", "redteam-results"],
		["dsh-attack-atlas/lib/client.js", "attack-atlas"],
		["dsh-session-pulse/lib/client.js", "session-pulse"],
		["dsh-session-pulse/lib/pulse.js", "session-pulse(pulse)"],
	];
	for (const [file, name] of targets) {
		const src = read(file);
		ok(`${name}：前端名单含 dxkjailbreak`, /id:\s*"dxkjailbreak"|dxkjailbreak:\s*"破甲单卡"|"dxkjailbreak"/.test(src));
	}
}

// ── ④ 服务端权威名单（回归护栏：这些早就该有）──
{
	const cm = await import(P("dsh-campaign-memory/lib/index.js"));
	ok("campaign-memory：MODE_IDS 含单卡且总数为 11", cm.MODE_IDS.length === 11 && cm.MODE_IDS.includes("dxkjailbreak"));
	const rb = await import(P("dsh-route-boost/lib/index.js"));
	ok("route-boost：GLOBAL_AGENTS_MODES 含单卡（AGENTS.security.md 才能注入）", rb.GLOBAL_AGENTS_MODES.has("dxkjailbreak"));
	const ids = read("dsh-route-boost/lib/index.js");
	ok("route-boost：单卡按总控语义判定（isController）", /isController\s*=\s*presetId === "redteam" \|\| presetId === "dxkjailbreak"/.test(ids));
}

console.log(`\n单卡注册：${pass} 通过 / ${fail} 失败`);
