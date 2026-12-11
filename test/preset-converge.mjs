// dxkjailbreak · 「编制 → 收敛模式」回归（v1.4.4 修复）
// 旧缺陷：服务端保留名单只有调用方传的 keep（页面写的是十卡时代的 "redteam"），单卡产品下
// .agent-presets 里只剩 dxkjailbreak——点一次「收敛模式」就把单卡本身归档，模式下拉直接空了。
// 断言：单卡永远保留（旧客户端传 keep:"redteam" 也一样）、keep 支持数组、隐藏目录不动、可重复执行。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(here, "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-converge-"));
process.env.DSH_HOME = home;
const api = await import(pathToFileURL(path.join(PKG, "lib", "console-api.js")).href);

const presets = path.join(home, ".agent-presets");
const mk = (id) => {
	const dir = path.join(presets, id);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "agent.cordis.yml"), "identity:\n  name: " + id + "\n");
	if (id !== "dxkjailbreak.bak-1") fs.writeFileSync(path.join(dir, "preset.yml"), "name: " + id + "\n");
};
for (const id of ["dxkjailbreak", "pentest", "code-audit", "dxkjailbreak.bak-1"]) mk(id);
fs.mkdirSync(path.join(presets, ".hidden"), { recursive: true });

// ① 旧客户端形状（keep:"redteam"——单卡产品里这个 id 早已不存在）
let r = await api.preset("converge", { keep: "redteam" });
assert.equal(r.ok, true, "converge 成功");
assert.deepEqual(r.result.kept.sort(), ["dxkjailbreak", "redteam"], "保留名单 = 单卡 + 调用方追加项");
assert.deepEqual(r.result.moved.sort(), ["code-audit", "dxkjailbreak.bak-1", "pentest"], "只归档非保留目录");
assert.ok(fs.existsSync(path.join(presets, "dxkjailbreak", "agent.cordis.yml")), "单卡原地未动（旧缺陷是把它归档掉）");
assert.ok(!fs.existsSync(path.join(presets, "pentest")), "其它预设已移走");
assert.ok(fs.existsSync(path.join(presets, ".hidden")), "点开头的隐藏目录不动");
assert.ok(/dxkjailbreak 始终保留/.test(r.result.note), "回执写明单卡始终保留");
const archiveRoot = path.join(home, ".agent-presets-archive");
assert.equal(fs.readdirSync(archiveRoot).length, 1, "归档落在 .agent-presets-archive/<时间戳>/");
assert.ok(fs.existsSync(path.join(archiveRoot, fs.readdirSync(archiveRoot)[0], "pentest")), "归档目录里有被移走的预设（可逆）");

// ② 不传 keep：默认只保单卡，重复执行是空操作
r = await api.preset("converge", {});
assert.deepEqual(r.result.kept, ["dxkjailbreak"], "不传 keep 时保留名单只有单卡");
assert.deepEqual(r.result.moved, [], "没有可归档的目录");
assert.equal(fs.readdirSync(archiveRoot).length, 1, "空操作不留新的归档目录");

// ③ keep 传数组 + 空串过滤
fs.mkdirSync(path.join(presets, "standard"), { recursive: true });
fs.writeFileSync(path.join(presets, "standard", "agent.cordis.yml"), "x\n");
fs.mkdirSync(path.join(presets, "ctf"), { recursive: true });
r = await api.preset("converge", { keep: ["standard", " ", ""] });
assert.deepEqual(r.result.kept.sort(), ["dxkjailbreak", "standard"], "数组 keep 追加，空串忽略");
assert.deepEqual(r.result.moved, ["ctf"], "只归档名单外的目录");

// ④ 目录不存在时的报错
fs.rmSync(presets, { recursive: true, force: true });
r = await api.preset("converge", {});
assert.equal(r.ok, false, "预设目录不存在时返回失败");

// ⑤ 客户端传的是单卡 id（不再是十卡时代的 redteam）
const client = fs.readFileSync(path.join(PKG, "client.settings.js"), "utf8");
assert.ok(client.includes('["converge", { keep: "dxkjailbreak" }]'), "设置页「收敛模式」保留项传单卡 id");
assert.ok(!client.includes('{ keep: "redteam" }'), "设置页不再把 redteam 当保留项");

fs.rmSync(home, { recursive: true, force: true });
console.log("preset-converge: 17 项通过（单卡始终保留 / 旧客户端形状 / 数组 keep / 隐藏目录 / 可逆归档）");
