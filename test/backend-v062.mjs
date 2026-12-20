// v0.6.2 后端新增面回归：更新检查缓存 / 回退备份修剪 / 备份清理动作。
// 缓存与修剪走临时目录（封闭）；cleanupBackups 只跑 dryRun（只读，不动真磁盘）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0, fail = 0;
const ok = (l, c, x = "") => { if (c) pass++; else { fail++; console.log("FAIL " + l + (x ? "  " + x : "")); } };

const policy = await import(pathToFileURL(path.join(ROOT, "lib", "update-policy.js")).href);
const rewind = await import(pathToFileURL(path.join(ROOT, "lib", "rewind.js")).href);
const api = await import(pathToFileURL(path.join(ROOT, "lib", "console-api.js")).href);

// ── 1. 更新检查缓存：写读回环 + TTL 过期（临时 home，封闭）──
{
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-cache-"));
  try {
    ok("空缓存读回 null", policy.readCheckCache(home, 600000) === null);
    policy.writeCheckCache(home, { ok: true, state: "current", latestTag: "v1.2.3" });
    const r = policy.readCheckCache(home, 600000);
    ok("写后读回一致", r && r.ok === true && r.latestTag === "v1.2.3");
    ok("TTL=0 即过期", policy.readCheckCache(home, 0) === null);
    ok("缓存文件落盘", fs.existsSync(path.join(home, "dxkjailbreak", "update-check-cache.json")));
    // 坏文件容错：写垃圾进去，读回应为 null 而不是抛
    fs.writeFileSync(path.join(home, "dxkjailbreak", "update-check-cache.json"), "{{{bad json");
    ok("坏缓存容错 null", policy.readCheckCache(home, 600000) === null);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
}

// ── 2. 回退备份修剪：5 份留 3 删 2，且删的是最旧的（临时目录，封闭）──
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-prune-"));
  try {
    const base = path.join(dir, "session-log.jsonl");
    const names = [];
    for (let i = 0; i < 5; i++) {
      const f = base + ".dxk-rewind-bak-" + (1000 + i) + "-00000000-0000-4000-8000-" + String(i).padStart(12,"0");
      fs.writeFileSync(f, "x".repeat(10 + i));
      // 显式设 mtime：i 越大越新
      const t = new Date(Date.UTC(2026, 0, 1 + i));
      fs.utimesSync(f, t, t);
      names.push(f);
    }
    // 混入非备份文件，确认不误删
    const other = path.join(dir, "session-log.jsonl.tmp-999");
    fs.writeFileSync(other, "keep-me");
    const similar = base + ".dxk-rewind-bak-2026-not-a-backup";
    fs.writeFileSync(similar, "keep-me");
    await rewind.pruneBackupSiblings(base, 3);
    const left = names.filter(name => fs.existsSync(name));
    ok("保留同前缀的非备份文件", fs.existsSync(similar));
    ok("修剪后剩 3 份", left.length === 3, "实际 " + left.length);
    ok("删的是最旧 2 份", names.slice(0,2).every(name => !fs.existsSync(name)));
    ok("最新 3 份保留", names.slice(2).every(name => fs.existsSync(name)));
    ok("非备份文件不误删", fs.existsSync(other));
    // 不足 keep 份时不动
    await rewind.pruneBackupSiblings(base, 3);
    ok("少于 keep 份不再删", names.filter(name => fs.existsSync(name)).length === 3 && fs.existsSync(similar));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// ── 3. cleanupBackups 动作：dryRun 形状（只读真磁盘，不动数据）──
{
  const r = await api.conversations("cleanupBackups", {});
  ok("dryRun 默认", r.ok === true && r.dryRun === true);
  ok("keep 默认 3", r.keep === 3);
  ok("字段齐全", typeof r.groups === "number" && typeof r.willRemove === "number" && typeof r.freedBytes === "number" && typeof r.freedText === "string");
  ok("数字非负", r.groups >= 0 && r.willRemove >= 0 && r.freedBytes >= 0);
  const r2 = await api.conversations("cleanupBackups", { keep: 99 });
  ok("keep 越界回落默认", r2.keep === 3);
  const r3 = await api.conversations("cleanupBackups", { keep: 0 });
  ok("keep=0 合法（全清）", r3.keep === 0);
}

console.log(`backend-v062: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);