// 真集成测试：子进程跑 preset("list")，DSH_HOME 指向没有 .agent-presets 的临时目录
// 目的：① 验自愈在真实调用链上生效 ② 确认 preset("list") 不会崩进程
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// v1.6.0 第 16 轮：路径从本文件位置推——旧版硬编码作者本机绝对路径，
// 换机/装到别处必炸，还会把开发者用户名与本地目录结构带进发布包。
const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.error(`  ✗ ${name}\n    ${e.message}`); } };

/** 在子进程里跑一段 import + 调用，返回 { code, stdout, stderr } */
const run = (home, code) => {
	const script = `import(${JSON.stringify("file:///" + PLUGIN.replace(/\\/g, "/") + "/lib/console-api.js")}).then(async (m) => { ${code} }).catch((e) => { console.log("ERR:" + e.message); process.exit(9); });`;
	try {
		const stdout = execFileSync(process.execPath, ["-e", script], {
			env: { ...process.env, DSH_HOME: home },
			encoding: "utf8",
			timeout: 60000,
			stdio: ["ignore", "pipe", "pipe"],
		});
		return { code: 0, stdout, stderr: "" };
	} catch (e) {
		return { code: e.status ?? -1, stdout: e.stdout?.toString() || "", stderr: e.stderr?.toString() || "" };
	}
};

// ── 场景 1：.agent-presets 不存在 → preset("list") 自愈 ──
const home1 = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-int1-"));
const r1 = run(home1, `const r = await m.preset("list"); console.log(JSON.stringify({ok:r.ok, n:(r.presets||[]).length, ids:(r.presets||[]).map(p=>p.id), err:r.error||""}));`);
t("子进程 preset(list)：目录不存在 → 不崩且自愈", () => {
	if (r1.code !== 0) throw new Error(`退出码 ${r1.code}${r1.stderr ? " · " + r1.stderr.split("\n")[0] : ""}`);
	const out = JSON.parse(r1.stdout.trim().split("\n").pop());
	if (!out.ok) throw new Error(`list 失败: ${out.err}`);
	if (!out.ids.includes("dxkjailbreak")) throw new Error(`自愈后没有 dxkjailbreak，实际: ${out.ids}`);
});
t("自愈真的落盘", () => {
	if (!fs.existsSync(path.join(home1, ".agent-presets", "dxkjailbreak", "agent.cordis.yml"))) throw new Error("目录没落盘");
});
t("自愈复制完整（不是部分复制）", () => {
	// 源 modes/dxkjailbreak 有 99 个文件（含 lab/ 与 skills/ 子目录），目标应同样完整
	const count = (d) => { let n = 0; const w = (x) => { for (const e of fs.readdirSync(x, { withFileTypes: true })) e.isDirectory() ? w(path.join(x, e.name)) : n++; }; w(d); return n; };
	const srcN = count(PLUGIN + "/modes/dxkjailbreak");
	const dstN = count(path.join(home1, ".agent-presets", "dxkjailbreak"));
	if (srcN !== dstN) throw new Error(`文件数不符：源 ${srcN}，目标 ${dstN}（部分复制！）`);
	if (dstN < 50) throw new Error(`目标文件过少：${dstN}`);
});
t("子目录也复制了（lab/skills 存在）", () => {
	for (const sub of ["lab", "skills"]) {
		if (!fs.existsSync(path.join(home1, ".agent-presets", "dxkjailbreak", sub))) throw new Error(`缺子目录 ${sub}`);
	}
});
fs.rmSync(home1, { recursive: true, force: true });

// ── 场景 2：第二次调用（已有预设）→ 不重复部署、不崩 ──
const home2 = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-int2-"));
fs.mkdirSync(path.join(home2, ".agent-presets", "dxkjailbreak"), { recursive: true });
fs.writeFileSync(path.join(home2, ".agent-presets", "dxkjailbreak", "agent.cordis.yml"), "custom\n");
fs.writeFileSync(path.join(home2, ".agent-presets", "dxkjailbreak", "preset.yml"), "name: 用户自定义\n");
const r2 = run(home2, `const r = await m.preset("list"); console.log(JSON.stringify({ok:r.ok, n:(r.presets||[]).length}));`);
t("已有预设：不覆盖用户改动、不崩", () => {
	if (r2.code !== 0) throw new Error(`退出码 ${r2.code}`);
	const out = JSON.parse(r2.stdout.trim().split("\n").pop());
	if (!out.ok || out.n !== 1) throw new Error(`结果异常: ${r2.stdout.trim()}`);
	const py = fs.readFileSync(path.join(home2, ".agent-presets", "dxkjailbreak", "preset.yml"), "utf8");
	if (!py.includes("用户自定义")) throw new Error("用户改动被覆盖");
});
fs.rmSync(home2, { recursive: true, force: true });

// ── 场景 3：老版本残留的其他预设还在、单单单卡被删 → 必须补回单卡（审计第 3 条）──
const home3 = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-int3-"));
const other = path.join(home3, ".agent-presets", "attack-defense");
fs.mkdirSync(other, { recursive: true });
fs.writeFileSync(path.join(other, "agent.cordis.yml"), "kind: attack-defense\n");
fs.writeFileSync(path.join(other, "preset.yml"), "name: 攻防\n");
const r3 = run(home3, `const r = await m.preset("list"); console.log(JSON.stringify({ok:r.ok, ids:(r.presets||[]).map(p=>p.id)}));`);
t("其他预设还在、单卡被删 → 单卡补回", () => {
	if (r3.code !== 0) throw new Error(`退出码 ${r3.code}`);
	const out = JSON.parse(r3.stdout.trim().split("\n").pop());
	if (!out.ok) throw new Error("list 失败");
	if (!out.ids.includes("dxkjailbreak")) throw new Error(`单卡没补回，实际: ${out.ids}`);
});
t("补单卡不影响已有的其他预设", () => {
	if (!fs.existsSync(path.join(other, "agent.cordis.yml"))) throw new Error("其他预设被动了");
});
fs.rmSync(home3, { recursive: true, force: true });

console.log(`preset-integration: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
