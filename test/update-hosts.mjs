// 在线更新下载源 host 白名单回归：archiveZipUrl 生成的落点必须在 UPDATE_HOSTS 里
// 背景：v1.5.x 下载改走 codeload.github.com（源码归档），但白名单没跟上 →
// requestUpdate 的 host 校验把自家下载源拒了，「安装更新」必抛「更新下载来源无效」。
// 跑法：node test/update-hosts.mjs
import assert from "node:assert/strict";
import { UPDATE_HOSTS } from "../lib/update-http.js";
import { archiveZipUrl, archiveTarballUrl } from "../lib/update-net.js";

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fail++; console.error(`  ✗ ${name}\n    ${e.message}`); } };

const hostOf = (url) => new URL(url).hostname;

t("codeload.github.com 在下载源白名单里", () => {
	assert.ok(UPDATE_HOSTS.has("codeload.github.com"), "白名单缺 codeload——在线更新的归档下载会被自己拒掉");
});

t("archiveZipUrl 的所有分支（tag/分支/commit）host 都在白名单", () => {
	for (const ref of ["v1.5.1", "1.5.1", "master", "beta", "40bcbff47a929db9fe5fa8c693a83356bde9a236"]) {
		const h = hostOf(archiveZipUrl(ref));
		assert.ok(UPDATE_HOSTS.has(h), `archiveZipUrl(${ref}) 的 host ${h} 不在白名单`);
	}
});

t("archiveTarballUrl 同样全分支可下载", () => {
	for (const ref of ["v1.5.1", "master", "40bcbff47a929db9fe5fa8c693a83356bde9a236"]) {
		const h = hostOf(archiveTarballUrl(ref));
		assert.ok(UPDATE_HOSTS.has(h), `archiveTarballUrl(${ref}) 的 host ${h} 不在白名单`);
	}
});

t("白名单仍是封闭集（没被改成放行任意 host）", () => {
	assert.equal(UPDATE_HOSTS.has("evil.example.com"), false);
	assert.equal(UPDATE_HOSTS.has("127.0.0.1"), false);
	assert.ok(UPDATE_HOSTS.size <= 10, "白名单异常膨胀");
});

console.log(`update-hosts: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
