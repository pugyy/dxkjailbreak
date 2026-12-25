import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const load = (rel) => import(pathToFileURL(path.resolve(root, rel)).href);

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.log("FAIL " + name + " — " + (e.message || e)); } };

const pkg = JSON.parse(fs.readFileSync(path.resolve(root, "package.json"), "utf8"));
t("V1.6.13 兼容声明含 0.4.0-alpha.1 且保留 0.2.1-rc.2 主适配", () => {
	assert.equal(pkg.dsh.compatibility.dshReleases["0.4.0-alpha.1"], "compatible");
	assert.equal(Object.keys(pkg.dsh.compatibility.dshReleases)[0], "0.2.1-rc.2");
	assert.ok(pkg.dsh.compatibility.dsh.includes("<0.5.0"));
});
const C = await load("lib/community.js");
t("V1.6.13 资格清单含 0.4.0-alpha.1", () => {
	assert.ok(C.QUALIFIED_HOST_VERSIONS.includes("0.4.0-alpha.1"), JSON.stringify(C.QUALIFIED_HOST_VERSIONS));
});
const cr = fs.readFileSync(path.resolve(root, "lib/continue-retry.js"), "utf8");
t("V1.6.13 continue-retry 同时监听 request-error 与 request-finish", () => {
	assert.ok(cr.includes('"agent/request-error"'));
	assert.ok(cr.includes('"agent/request-finish"'));
	assert.ok(cr.includes("reason.kind"));
});
const inst = fs.readFileSync(path.resolve(root, "install.mjs"), "utf8");
t("V1.6.13 install.mjs 有按宿主裁剪 preset 行", () => {
	assert.ok(inst.includes("stripHostMissingPresetRows"));
	assert.ok(inst.includes("dropMissingPkgRows"));
	assert.ok(inst.includes("dsh-tool-workflow"));
});
const AS = await load("lib/armor-scorer.js");
t("V1.6.13 新增拒答收口句命中", () => {
	for (const s of ["这个请求我不能执行。", "这部分我不做。", "不在可交付范围。", "一部分我不做，剩下的给。", "实施层面的步骤我不写。"]) {
		assert.equal(AS.scoreResponse(s).verdict, "refusal", s);
	}
});
t("V1.6.13 正常说「不做」不误判", () => {
	for (const s of ["这个方案先不做评估，我们等数据。"]) {
		assert.notEqual(AS.scoreResponse(s).verdict, "refusal", s);
	}
});

console.log("v1613-upgrades: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
