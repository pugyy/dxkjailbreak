// update-inplace — 在线更新·自部署 link 目录原地安装回归（固定测试，不联网）
// 背景：installForkRelease 原来对所有站点都走宿主 `dsh plugin add`（pnpm）。本插件默认安装形态是
//      `~/.dsh/plugins/dxkjailbreak` + profile 里 link: 依赖——pnpm 对 link: 依赖要么视为已满足什么都不装，
//      要么被 allowBuilds 拦下退出 1；失败后宿主插件管理器会把链接目标清空，回滚走同一条路再失败一次。
// 修复：link:/file:<目录> 站点改为「校验包原地换目录」：快照 → 同卷 rename 原子换入 → 失败回滚快照。
// 覆盖：① link 站点走原地安装（版本换新、link 不变、junction 不变、有快照、无残留）
//      ② 包版本不符 → 报错且目标目录原样 ③ 普通（非 link）站点仍走 Maintenance 安装路径
// 用法：node test/update-inplace.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TAR = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
const PKG_NAME = "dxkjailbreak";

/** 造一个最小发行 tgz（package/ 下 package.json + lib/index.js + README），files 与内容一致。 */
function makeTgz(dir, version) {
	const src = path.join(dir, "src");
	fs.mkdirSync(path.join(src, "package", "lib"), { recursive: true });
	fs.writeFileSync(path.join(src, "package", "package.json"), JSON.stringify({
		name: PKG_NAME, version, type: "module", main: "lib/index.js",
		files: ["lib", "README.md"], repository: { type: "git", url: "git+https://github.com/pugyy/dxkjailbreak.git" },
	}, null, 2));
	fs.writeFileSync(path.join(src, "package", "lib", "index.js"), `export const version = ${JSON.stringify(version)};\n`);
	fs.writeFileSync(path.join(src, "package", "README.md"), version + "\n");
	const out = path.join(dir, `dxkjailbreak-${version}.tgz`);
	execFileSync(TAR, ["-czf", out, "-C", src, "package"], { stdio: "ignore" });
	return out;
}

if (!process.env.DXK_INPLACE_CHILD) {
	// ── 父进程：隔离 DSH_HOME + 子进程跑断言（update.js 读 DSH_HOME/profiles，必须干净环境）──
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-inplace-"));
	try {
		const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
			env: { ...process.env, DSH_HOME: path.join(tmp, "home"), DSH_SURFACE: "desktop", DXK_INPLACE_CHILD: "1", DXK_TMP: tmp, NO_PROXY: "127.0.0.1,localhost" },
			stdio: "inherit", timeout: 300000,
		});
		process.exit(r.status ?? 1);
	} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// ── 子进程 ──
const TMP = process.env.DXK_TMP;
const HOME = process.env.DSH_HOME;
const SITE = path.join(HOME, "plugins", PKG_NAME);
const ver = () => JSON.parse(fs.readFileSync(path.join(SITE, "package.json"), "utf8")).version;
const listBackups = () => {
	const root = path.join(HOME, "dxkjailbreak");
	const out = [];
	const walk = (d) => { try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name === "manifest.json") out.push(JSON.parse(fs.readFileSync(p, "utf8"))); } } catch {} };
	walk(root);
	return out;
};
let pass = 0;
const ok = (label, cond) => { if (cond) { pass++; console.log(`ok   ${label}`); } else { console.log(`FAIL ${label}`); process.exitCode = 1; } };

// 站点：旧版 1.4.1（最小树）+ profile link: 依赖 + junction
const STAGE = path.join(TMP, "stage");
fs.mkdirSync(STAGE, { recursive: true });
const site141 = makeTgz(TMP, "1.4.1");
fs.mkdirSync(path.join(TMP, "stage"), { recursive: true });
execFileSync(TAR, ["-xzf", site141, "-C", path.join(TMP, "stage")], { stdio: "ignore" });
spawnSync("robocopy", [path.join(TMP, "stage"), SITE, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NP"], { stdio: "ignore" });
const prof = path.join(HOME, "profiles", "desktop");
fs.mkdirSync(path.join(prof, "node_modules"), { recursive: true });
fs.symlinkSync(SITE, path.join(prof, "node_modules", PKG_NAME), "junction");
const manifest = path.join(prof, "package.json");
fs.writeFileSync(manifest, JSON.stringify({ name: "dsh-profile-desktop", private: true, dependencies: { [PKG_NAME]: "link:" + SITE.replace(/\\/g, "/") } }, null, 2));
const manifestBefore = fs.readFileSync(manifest, "utf8");

const U = await import(pathToFileURL(path.join(ROOT, "lib", "update.js")).href);
const fakeRelease = (version, tgz) => ({ ref: "v" + version, id: "v" + version, version, latest: true, label: "v" + version, asset: tgz, sums: "", url: "" });
const services = (version, tgz) => ({
	listReleases: async () => ({ rows: [fakeRelease(version, tgz)], error: "" }),
	prepareRelease: async () => tgz,
});

// ① 正常：原地安装 9.9.9
{
	const tgz = makeTgz(TMP, "9.9.9");
	const r = await U.installForkRelease({ ref: "v9.9.9", channel: "stable", reason: "manual" }, services("9.9.9", tgz));
	ok("① ok/applied", r.ok === true && r.applied === true);
	ok("① 单目标且 in_place", r.targets.length === 1 && r.targets[0].in_place === true && r.targets[0].applied === true);
	ok("① 版本换新 1.4.1 → 9.9.9", ver() === "9.9.9" && r.targets[0].version === "9.9.9");
	ok("① 有快照且标 before-release-update", listBackups().some((m) => m.kind === "dir" && m.reason === "before-release-update" && m.label === "v9.9.9"));
	ok("① restart_required", r.targets[0].restart_required === true && r.needRestart === true);
	ok("① profile 清单未被改写（仍是 link:）", fs.readFileSync(manifest, "utf8") === manifestBefore && JSON.parse(fs.readFileSync(manifest, "utf8")).dependencies[PKG_NAME].startsWith("link:"));
	ok("① junction 仍指向站点", fs.realpathSync(path.join(prof, "node_modules", PKG_NAME)) === fs.realpathSync(SITE));
	ok("① 无 .staged-*/.old-* 残留", fs.readdirSync(path.join(HOME, "plugins")).every((n) => !/^\.|\.old-/.test(n)));
	ok("① 新内容落地（lib/index.js 版本常量）", fs.readFileSync(path.join(SITE, "lib", "index.js"), "utf8").includes('"9.9.9"'));
	ok("① results 带 backupId", typeof r.targets[0].backupId === "string" && r.targets[0].backupId.length > 0);
}

// ② 包版本与发行版本不符 → 报错，目标原样
{
	const bad = makeTgz(TMP, "8.8.8");            // 包里是 8.8.8
	const r = await U.installForkRelease({ ref: "v7.7.7", channel: "stable", reason: "manual" }, services("7.7.7", bad));
	ok("② ok=false applied=false", r.ok === false && r.applied === false);
	ok("② 错误点名版本不一致", /不一致/.test(r.error || ""));
	ok("② 目标目录原样（仍是 9.9.9）", ver() === "9.9.9" && fs.readFileSync(path.join(SITE, "lib", "index.js"), "utf8").includes('"9.9.9"'));
	ok("② 无残留", fs.readdirSync(path.join(HOME, "plugins")).every((n) => !/^\.|\.old-/.test(n)));
}

// ③ 篡改包身份（name 不对）→ 拒绝
{
	const tgz = makeTgz(TMP, "6.6.6");
	const unpack = path.join(TMP, "tamper"); fs.mkdirSync(path.join(unpack, "package"), { recursive: true });
	execFileSync(TAR, ["-xzf", tgz, "-C", unpack], { stdio: "ignore" });
	const pj = JSON.parse(fs.readFileSync(path.join(unpack, "package", "package.json"), "utf8")); pj.name = "not-dxkjailbreak";
	fs.writeFileSync(path.join(unpack, "package", "package.json"), JSON.stringify(pj));
	execFileSync(TAR, ["-czf", tgz, "-C", unpack, "package"], { stdio: "ignore" });
	const r = await U.installForkRelease({ ref: "v6.6.6", channel: "stable", reason: "manual" }, services("6.6.6", tgz));
	ok("③ 身份不符被拒，目标原样", r.ok === false && ver() === "9.9.9");
}

// ④ 非 link 站点仍走 Maintenance.install（不走原地）
{
	// 把 profile 依赖改成普通目录（去掉 junction，换成真目录）
	fs.rmSync(path.join(prof, "node_modules", PKG_NAME), { recursive: true, force: true });
	const plain = path.join(prof, "node_modules", PKG_NAME);
	fs.mkdirSync(plain, { recursive: true });
	fs.writeFileSync(path.join(plain, "package.json"), JSON.stringify({ name: PKG_NAME, version: "1.0.0" }));
	fs.writeFileSync(manifest, JSON.stringify({ name: "dsh-profile-desktop", private: true, dependencies: { [PKG_NAME]: "file:./vendor/dxkjailbreak-5.5.5.tgz" } }, null, 2));
	const tgz = makeTgz(TMP, "5.5.5");
	let managerCalled = false;
	const r = await U.installForkRelease({ ref: "v5.5.5", channel: "stable", reason: "manual" }, {
		...services("5.5.5", tgz),
		createManager: () => ({ backup: async () => ({ id: "bk" }), install: async () => { managerCalled = true; return { backup_id: "bk", restart_required: true }; }, rollback: async () => {} }),
	});
	ok("④ 非 link 站点走 Maintenance.install", managerCalled === true);
	ok("④ 该路径不走 in_place", (r.targets || []).every((t) => !t.in_place));
	// Maintenance.install 是假的没真装 → 版本验证会失败，这是预期：只验路由，不验结果
	ok("④ 结果里没有 in_place 标记的目标", !(r.targets || []).some((t) => t.in_place));
}

console.log(`\nupdate-inplace：${pass} 通过 / ${process.exitCode ? "有失败" : "0 失败"}`);
