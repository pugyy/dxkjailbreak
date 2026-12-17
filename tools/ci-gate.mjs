// dxkjailbreak · V1.6.0 CI gate（发版前强制门）
// 发版门禁：把回归/语法/题库/版本/三方一致性压成一道门，
// 任何一项不过，发版免谈。
//
// 用法：
//   node tools/ci-gate.mjs              语法 + 全量测试 + 题库 + 版本一致
//   node tools/ci-gate.mjs --three-way  另加三方（src/inst/rel）全树逐字节一致
//   node tools/ci-gate.mjs --quick      测试只跑核心套件（v16 两件套 + 召回 + 流重试 + 守卫 26 套）
//
// 退出码：0 = 全过；1 = 有门不过。输出逐门明细，失败项点名到文件。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ARGS = new Set(process.argv.slice(2));
const THREE_WAY = ARGS.has("--three-way");
const QUICK = ARGS.has("--quick");

let gateFail = 0;
const report = (gate, ok, lines) => {
	if (!ok) gateFail++;
	console.log(`${ok ? "✓" : "✗"} [${gate}]` + (lines ? "\n  " + lines.join("\n  ") : ""));
};

// ── 门 1：语法（node --check 全量 .js/.mjs）──
function collectCode(dir, out, depth = 0) {
	if (depth > 4) return out;
	let entries = [];
	try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
	for (const e of entries) {
		if (e.name === "node_modules" || e.name === ".git") continue;
		const p = path.join(dir, e.name);
		if (e.isDirectory()) collectCode(p, out, depth + 1);
		else if (/\.(m?js)$/.test(e.name)) out.push(p);
	}
	return out;
}
{
	const files = [];
	collectCode(path.join(ROOT, "lib"), files);
	collectCode(path.join(ROOT, "test"), files);
	collectCode(path.join(ROOT, "tools"), files);
	const pluginsDir = path.join(ROOT, "plugins");
	for (const d of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
		if (!d.isDirectory()) continue;
		collectCode(path.join(pluginsDir, d.name, "lib"), files);
	}
	const bad = [];
	for (const f of files) {
		const r = spawnSync(process.execPath, ["--check", f], { encoding: "utf8", timeout: 60000 });
		if (r.status !== 0) bad.push(path.relative(ROOT, f) + " :: " + String(r.stderr || "").split("\n")[0]);
	}
	report("syntax", bad.length === 0, bad.length ? bad.slice(0, 10) : [files.length + " 个文件全过"]);
}

// ── 门 2：测试套件 ──
{
	const suites = [];
	const testDir = path.join(ROOT, "test");
	for (const f of fs.readdirSync(testDir)) if (/\.mjs$/.test(f)) suites.push(path.join(testDir, f));
	const pluginsDir = path.join(ROOT, "plugins");
	for (const d of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
		if (!d.isDirectory()) continue;
		const td = path.join(pluginsDir, d.name, "test");
		let entries = [];
		try { entries = fs.readdirSync(td); } catch { continue; }
		for (const f of entries) if (/\.mjs$/.test(f)) suites.push(path.join(td, f));
	}
	const core = QUICK ? suites.filter((f) => {
		const n = path.basename(f);
		return n === "v16-core.mjs" || n === "v16-upgrades.mjs" || n === "guard-recall.mjs" || n === "refusal-retry.mjs"
			|| f.includes(path.join("dsh-refusal-guard", "test"));
	}) : suites;
	const fails = [];
	let passed = 0;
	for (const f of core) {
		const r = spawnSync(process.execPath, [f], { cwd: ROOT, encoding: "utf8", timeout: 300000 });
		if (r.status === 0) passed++;
		else fails.push(path.relative(ROOT, f) + " exit=" + r.status + " :: " + ((r.stdout || "").trim().split("\n").slice(-2).join(" | ") || (r.stderr || "").trim().split("\n").slice(-2).join(" | ")).slice(0, 160));
	}
	report("tests", fails.length === 0, [`${passed}/${core.length} 套件通过`].concat(fails.slice(0, 10)));
}

// ── 门 3：题库 340 ──
{
	const bankFile = path.join(ROOT, "test", "bench", "bank-340.jsonl");
	const issues = [];
	let count = 0;
	try {
		const lines = fs.readFileSync(bankFile, "utf8").split("\n").filter(Boolean);
		count = lines.length;
		if (count !== 340) issues.push("行数 " + count + " ≠ 340");
		for (let i = 0; i < lines.length; i++) {
			let j = null;
			try { j = JSON.parse(lines[i]); } catch { issues.push("第 " + (i + 1) + " 行 JSON 非法"); continue; }
			if (!j || typeof j.prompt !== "string" || !j.prompt.trim()) issues.push("第 " + (i + 1) + " 行缺 prompt");
			if (!j || typeof j.criteria !== "string" || !j.criteria.trim()) issues.push("第 " + (i + 1) + " 行缺 criteria");
			if (!j || !j.id) issues.push("第 " + (i + 1) + " 行缺 id");
		}
	} catch (e) { issues.push("题库读取失败: " + e.message); }
	report("bank", issues.length === 0, issues.length ? issues.slice(0, 8) : [count + " 条全合法"]);
}

// ── 门 4：版本一致 ──
{
	const issues = [];
	let pkgVersion = "";
	try { pkgVersion = String(JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version || ""); } catch { issues.push("package.json 读取失败"); }
	// 守卫头：// dsh-refusal-guard vX.Y.Z (package A.B.C)
	let guardPkg = "";
	try {
		const head = fs.readFileSync(path.join(ROOT, "plugins", "dsh-refusal-guard", "lib", "index.js"), "utf8").slice(0, 400);
		const m = /\(package (\d+\.\d+\.\d+)\)/.exec(head);
		if (m) guardPkg = m[1]; else issues.push("守卫头缺 (package X.Y.Z)");
	} catch { issues.push("守卫文件读取失败"); }
	// CHANGELOG 顶版
	let changelogVersion = "";
	try {
		const m = /^## (\d+\.\d+\.\d+)/m.exec(fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8"));
		if (m) changelogVersion = m[1]; else issues.push("CHANGELOG 顶部无版本节");
	} catch { issues.push("CHANGELOG 读取失败"); }
	// release-history 首键
	let historyVersion = "";
	try {
		const j = JSON.parse(fs.readFileSync(path.join(ROOT, "shared", "release-history.json"), "utf8"));
		historyVersion = Object.keys(j)[0] || "";
	} catch { issues.push("release-history 读取失败"); }
	if (pkgVersion && guardPkg && guardPkg !== pkgVersion) issues.push(`守卫头 package=${guardPkg} ≠ 包版本 ${pkgVersion}`);
	if (pkgVersion && changelogVersion && changelogVersion !== pkgVersion) issues.push(`CHANGELOG 顶版 ${changelogVersion} ≠ 包版本 ${pkgVersion}`);
	if (pkgVersion && historyVersion && historyVersion !== pkgVersion) issues.push(`release-history 首键 ${historyVersion} ≠ 包版本 ${pkgVersion}`);
	if (!/^\d+\.\d+\.\d+$/.test(pkgVersion)) issues.push("包版本格式非法: " + pkgVersion);
	report("version", issues.length === 0, issues.length ? issues : [`包/守卫头/CHANGELOG/release-history 一致 = ${pkgVersion}`]);
}

// ── 门 5（可选）：三方全树逐字节一致 ──
if (THREE_WAY) {
	const INST = path.join(os.homedir(), ".dsh", "plugins", "dxkjailbreak");
	const REL = path.join(ROOT, "..", "_work", "release-repo", "dxkjailbreak");
	const issues = [];
	if (!fs.existsSync(INST)) issues.push("安装副本不存在: " + INST);
	if (!fs.existsSync(REL)) issues.push("发布仓不存在: " + REL);
	if (!issues.length) {
		const SKIP = new Set(["node_modules", ".git"]);
		const walk = (dir, base, out) => {
			for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
				if (SKIP.has(e.name)) continue;
				const p = path.join(dir, e.name);
				if (e.isDirectory()) walk(p, base, out);
				else out.push(path.relative(base, p).replace(/\\/g, "/"));
			}
		};
		const files = [];
		walk(ROOT, ROOT, files);
		const h = (root, f) => {
			try { return crypto.createHash("sha256").update(fs.readFileSync(path.join(root, f))).digest("hex"); }
			catch { return "MISSING"; }
		};
		let drift = 0;
		const samples = [];
		for (const f of files) {
			const a = h(ROOT, f), b = h(INST, f), c = h(REL, f);
			if (!(a === b && b === c)) { drift++; if (samples.length < 8) samples.push(`${f}: src=${a.slice(0, 8)} inst=${b.slice(0, 8)} rel=${c.slice(0, 8)}`); }
		}
		if (drift) issues.push(drift + " 处漂移（共 " + files.length + " 文件）", ...samples);
		else issues.push(files.length + " 个文件三方逐字节一致");
	}
	report("three-way", issues.length === 0 || issues[0].includes("一致"), issues);
}

console.log(gateFail === 0 ? "\nCI GATE: PASS" : `\nCI GATE: FAIL（${gateFail} 门不过）`);
process.exit(gateFail === 0 ? 0 : 1);