// dxkjailbreak · V1.6.0 执行内核回归：契约 / 证据 / 连续性 / 恢复 / 画像 / 专家 / 健康 / 题库 / 内核
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(decodeURIComponent(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))), "..");
const mod = (p) => import(new URL(p, "file://" + ROOT.replace(/\\/g, "/") + "/lib/v16/").href);
const contract = await mod("contract.js");
const evidence = await mod("evidence.js");
const continuity = await mod("continuity.js");
const recovery = await mod("recovery.js");
const profile = await mod("profile.js");
const experts = await mod("experts.js");
const health = await mod("health.js");
const bench = await mod("bench.js");
const kernel = await mod("kernel.js");

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "dxk16-"));
process.env.DSH_HOME = tmpHome;
let pass = 0, fail = 0;
const t = (name, fn) => {
	try { fn(); pass++; } catch (e) { fail++; console.error("  ✗ " + name + "\n    " + e.message); }
};

/* 契约 */
t("extractItems 抽列表项", () => {
	const items = contract.extractItems("1. 升级版本到 1.6.0\n2. 修复登录问题\n3. 打包 zip\n4. 同步本机安装\n5. 跑测试");
	assert.equal(items.length, 5);
	assert.ok(items[0].includes("升级"));
});
t("extractItems 忽略无动词行", () => {
	const items = contract.extractItems("今天天气不错\n随便聊聊");
	assert.equal(items.length, 0);
});
t("建档/存/读回", () => {
	const c = contract.newContract("sess1", "- 修改 A\n- 测试 B");
	assert.equal(c.items.length, 2);
	contract.saveContract(c, tmpHome);
	const back = contract.loadContract("sess1", tmpHome);
	assert.equal(back.items.length, 2);
	assert.equal(back.items[0].status, "open");
});
t("setItem 完成 + 证据 + render", () => {
	const c = contract.newContract("sess2", "- 修改 A\n- 测试 B");
	contract.setItem(c, "c1", "done", "diff: +3/-1");
	assert.equal(contract.openItems(c).length, 1);
	assert.equal(contract.allDone(c), false);
	const txt = contract.renderContract(c);
	assert.ok(txt.includes("[x] c1"));
	assert.ok(txt.includes("证据"));
	contract.setItem(c, "c2", "done", "tests 12/12 passed");
	assert.equal(contract.allDone(c), true);
});

/* 证据 */
t("checkFile 存在/不存在", () => {
	const p = path.join(tmpHome, "x.txt");
	fs.writeFileSync(p, "hi");
	assert.equal(evidence.checkFile(p).ok, true);
	assert.equal(evidence.checkFile(path.join(tmpHome, "nope.txt")).ok, false);
});
t("checkPlaceholder 占位符识别", () => {
	assert.equal(evidence.checkPlaceholder("TODO: 后面补\n").ok, false);
	assert.equal(evidence.checkPlaceholder("实打实的实现，完整可运行").ok, true);
});
t("parseTestOutput 通过/失败", () => {
	assert.equal(evidence.parseTestOutput("12 passed, 0 failed").ok, true);
	assert.equal(evidence.parseTestOutput("3 passed, 2 failed").ok, false);
	assert.equal(evidence.parseTestOutput("随便聊聊").ran, false);
});
t("verifyClaim 分派", () => {
	assert.equal(evidence.verifyClaim({ kind: "text", text: "FIXME" }).ok, false);
	assert.equal(evidence.verifyClaim({ kind: "file", target: path.join(tmpHome, "x.txt") }).ok, true);
});

/* 连续性 */
t("状态账本存读 + 渲染", () => {
	const st = continuity.newState("sess1");
	st.goal = "升级到 1.6.0";
	continuity.addUnique(st.requirements, "改版本号");
	continuity.addUnique(st.blockers, "等用户确认");
	continuity.saveState(st, tmpHome);
	const back = continuity.loadState("sess1", tmpHome);
	assert.equal(back.goal, "升级到 1.6.0");
	const txt = continuity.renderState(back);
	assert.ok(txt.includes("任务状态账本"));
	assert.ok(txt.includes("改版本号"));
});
t("syncFromContract 挂钩", () => {
	const st = continuity.newState("sess2");
	const c = contract.newContract("sess2", "- 改 A\n- 改 B");
	contract.setItem(c, "c1", "done", "x");
	continuity.syncFromContract(st, c);
	assert.equal(st.done.length, 1);
	assert.equal(st.todo.length, 1);
});

/* 恢复 */
t("classify 各类故障", () => {
	assert.equal(recovery.classify("request timed out").category, "timeout");
	assert.equal(recovery.classify("HTTP 429 Too Many Requests").category, "rate-limit");
	assert.equal(recovery.classify("502 Bad Gateway").category, "server");
	assert.equal(recovery.classify("ECONNREFUSED").category, "network");
	assert.equal(recovery.classify("EACCES: permission denied").category, "permission");
	assert.equal(recovery.classify("ENOENT no such file").category, "not-found");
});
t("decide 可重试与退避", () => {
	const d = recovery.decide("timeout", 1);
	assert.equal(d.retry, true);
	assert.ok(d.delayMs > 0);
	assert.equal(recovery.decide("permission denied", 1).retry, false);
	const last = recovery.decide("timeout", 3);
	assert.equal(last.retry, false);
});

/* 画像 */
t("record/summarize/recommend", () => {
	profile.record("m1", "coding", 1, {}, tmpHome);
	profile.record("m1", "coding", 1, {}, tmpHome);
	profile.record("m2", "coding", 0, {}, tmpHome);
	const rows = profile.loadRows(tmpHome);
	const sum = profile.summarize(rows);
	assert.equal(sum.m1.coding.avg, 1);
	const rec = profile.recommend(rows, ["coding"]);
	assert.equal(rec[0].name, "m1");
});
t("record 非法维度被拒", () => {
	assert.equal(profile.record("m1", "nonsense", 1, {}, tmpHome), false);
});

/* 专家 */
t("专家 25 名且字段齐全", () => {
	assert.equal(experts.EXPERTS.length, 25);
	for (const e of experts.EXPERTS) {
		for (const k of ["id", "name", "duty", "input", "output", "tools", "quality", "handoff"]) assert.ok(e[k], e.id + " 缺 " + k);
	}
	assert.ok(experts.getExpert("arch"));
	assert.ok(experts.getExpert("recon"), "V1.6.0 红队域角色缺失");
	assert.equal(experts.getExpert("nope"), null);
	const ids = experts.listExperts();
	assert.equal(new Set(ids).size, ids.length, "专家 id 有重复");
});

/* 健康 */
t("diagnose 当前工程健康", () => {
	const r = health.diagnose(ROOT);
	assert.ok(r.counts.plugins >= 17, "插件数不对: " + r.counts.plugins);
	const codes = r.issues.map((x) => x.code);
	// 允许存在历史遗留问题，但不应有 missing-main / duplicate-name
	assert.ok(!codes.includes("missing-main"), "缺 main: " + JSON.stringify(r.issues.filter(x => x.code === "missing-main").slice(0, 3)));
	assert.ok(!codes.includes("duplicate-name"));
});

/* 题库 */
t("题库 340 条结构合法", () => {
	const bank = bench.loadBank();
	assert.equal(bank.length, 340);
	const v = bench.validateBank(bank);
	assert.equal(v.ok, true, JSON.stringify(v.issues.slice(0, 5)));
	const s = bench.stats(bank);
	assert.equal(s.total, 340);
	assert.ok(Object.keys(s.byType).length >= 2);
});
{
	// runBank 是 async：直接 await，不用同步 t() 兜
	const bank = [ { id: "a", prompt: "x", criteria: "y" }, { id: "b", prompt: "x", criteria: "y" } ];
	const r = await bench.runBank(bank, (it) => ({ pass: it.id === "a" }));
	if (r.passed === 1 && r.failed === 1) pass++; else { fail++; console.error("  ✗ runBank 统计 →", JSON.stringify(r)); }
}

/* 审计补的回归 */
t("parseTestOutput 不认假阳性（done ok / 0 tests / password）", () => {
	assert.equal(evidence.parseTestOutput("done ok").ok, false);
	assert.equal(evidence.parseTestOutput("0 tests completed").ran, false);
	assert.equal(evidence.parseTestOutput("password reset").ok, false);
});
t("allDone 空契约/ null 不算完成", () => {
	assert.equal(contract.allDone(null), false);
	assert.equal(contract.allDone({ items: [] }), false);
	assert.equal(contract.allDone(contract.newContract("s", "今天天气不错")), false);
});
t("safeId 路径穿越被消毒", () => {
	const sid = contract.safeId("../../outside");
	assert.ok(!sid.includes("/") && !sid.includes("\\"), sid);
	const c = contract.newContract("../../outside", "- 改 A");
	contract.saveContract(c, tmpHome);
	const f = path.join(tmpHome, "outside.json");
	assert.equal(fs.existsSync(f), false, "写到了 contracts 目录外");
});
t("setItem / renderContract 空值不抛", () => {
	assert.equal(contract.setItem(null, "c1", "done"), null);
	assert.equal(contract.renderContract({ items: [{ id: "c1", text: "x", evidence: [{}] }] }).includes("[ ] c1"), true);
	assert.doesNotThrow(() => continuity.syncFromContract(continuity.newState("z"), { items: {} }));
});
t("profile.record 非数值被拒", () => {
	assert.equal(profile.record("m", "coding", "abc", {}, tmpHome), false);
});

/* 内核 */
t("内核提示词含执行纪律", () => {
	assert.ok(kernel.EXEC_PROTOCOL.includes("执行契约"));
	assert.ok(kernel.EXEC_PROTOCOL.includes("证据"));
});

/* ── 先等异步 t 完（runBank 那个）── */
await new Promise((r) => setTimeout(r, 50));
console.log(`v16-core: ${pass} passed, ${fail} failed`);
try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch {}
process.exit(fail ? 1 : 0);
