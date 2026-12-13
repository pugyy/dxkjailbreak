// v1.5.3 预设自愈行为测试：目录丢失/为空 → 从插件 modes/ 自动恢复；已有预设不覆盖
// 纯函数 selfHealPresetsFrom(presetsDir, modesDir) 直接驱动，不碰真实 ~/.dsh
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { selfHealPresetsFrom } from "../lib/console-api.js";

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.error(`  ✗ ${name}\n    ${e.message}`); } };

// 造一个插件 modes/ 的替身（两个预设：一个完整、一个缺文件）
const modesDir = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-modes-"));
fs.mkdirSync(path.join(modesDir, "dxkjailbreak"), { recursive: true });
fs.writeFileSync(path.join(modesDir, "dxkjailbreak", "agent.cordis.yml"), "kind: dxkjailbreak\n");
fs.writeFileSync(path.join(modesDir, "dxkjailbreak", "preset.yml"), "name: 李云龙攻打平安县城\n");
fs.mkdirSync(path.join(modesDir, "broken"), { recursive: true });
fs.writeFileSync(path.join(modesDir, "broken", "preset.yml"), "name: 缺 cordis\n"); // 缺 agent.cordis.yml → 跳过

try {
	// ── 场景 1：目录不存在 → 自愈 → 恢复 ──
	const home1 = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-h1-"));
	const presetsDir1 = path.join(home1, ".agent-presets");
	t("目录不存在 → 自愈补回单卡", () => {
		const n = selfHealPresetsFrom(presetsDir1, modesDir);
		assert.equal(n, 1, `应补 1 个，实际 ${n}`);
		assert.equal(fs.existsSync(path.join(presetsDir1, "dxkjailbreak", "agent.cordis.yml")), true);
		assert.equal(fs.existsSync(path.join(presetsDir1, "dxkjailbreak", "preset.yml")), true);
	});
	t("缺文件的预设被跳过（broken 没部署）", () => {
		assert.equal(fs.existsSync(path.join(presetsDir1, "broken")), false);
	});
	fs.rmSync(home1, { recursive: true, force: true });

	// ── 场景 2：目录存在但空 → 自愈 ──
	const home2 = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-h2-"));
	const presetsDir2 = path.join(home2, ".agent-presets");
	fs.mkdirSync(presetsDir2, { recursive: true });
	t("目录为空 → 自愈补回", () => {
		const n = selfHealPresetsFrom(presetsDir2, modesDir);
		assert.equal(n, 1);
		assert.equal(fs.existsSync(path.join(presetsDir2, "dxkjailbreak", "preset.yml")), true);
	});
	fs.rmSync(home2, { recursive: true, force: true });

	// ── 场景 3：已有预设不被覆盖 ──
	const home3 = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-h3-"));
	const presetsDir3 = path.join(home3, ".agent-presets");
	fs.mkdirSync(path.join(presetsDir3, "dxkjailbreak"), { recursive: true });
	const py = path.join(presetsDir3, "dxkjailbreak", "preset.yml");
	fs.writeFileSync(py, "name: 用户改过的名字\n# user-custom-mark\n");
	t("已有预设不被覆盖（用户改动保留）", () => {
		const n = selfHealPresetsFrom(presetsDir3, modesDir);
		assert.equal(n, 0, "已有预设不该被重部署");
		assert.ok(fs.readFileSync(py, "utf8").includes("user-custom-mark"), "用户改动被覆盖了");
	});
	fs.rmSync(home3, { recursive: true, force: true });

	// ── 场景 4：modes 目录不存在 → 安全返回 0 ──
	t("modes 目录不存在 → 返回 0 不炸", () => {
		assert.equal(selfHealPresetsFrom(path.join(os.tmpdir(), "dxk-h4"), path.join(os.tmpdir(), "no-such-modes")), 0);
	});

	console.log(`preset-heal: ${pass} passed, ${fail} failed`);
} catch (e) {
	console.error("驱动失败:", e.message);
	fail++;
	console.log(`preset-heal: ${pass} passed, ${fail} failed`);
}
fs.rmSync(modesDir, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
