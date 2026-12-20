// dxkjailbreak · by dxk
// Plugin-owned tuning state. Deliberately NOT stored in the profile cordis config:
// switching a behaviour must never require editing a DSH file or a restart of the
// profile's YAML, and must survive `dsh plugin add`.
import fs from "node:fs";
import path from "node:path";
import { findDshHome } from "./core.js";
import { logAudit } from "./audit.js";

export const TUNING_FILE = "tuning.json";

/** 默认值即"全开"：连续性保障是这个插件的核心目的，默认就不该留门。 */
export const TUNING_DEFAULTS = Object.freeze({
  boost: true, // 尾部强化段
  injectPosition: "head", // head | tail | both —— 注入在系统提示词里的位置
  askNoBlock: true, // 兼容字段：现在只把 -1（无限等）收成 300s，见补丁 #89
  rewind: true, // 输入框右侧的「回退」按钮（原版功能，可按需隐藏）
  refusalRetry: true, // V1.6.0 起默认开：模型推脱时自动加一句加固重试一次（llm/stream 钩子）
  extraPatches: [], // 显式开启的"默认关闭"补丁 id（#18 重复调用提醒、#19 工具结果修剪）
  hideHostUpdate: false, // 隐藏宿主侧栏左下角的「新版本」升级按钮（纯界面：只藏入口，不动宿主自身的更新检查）
  // ── V1.6.0 pre-step 注入通道（A/B/C 三件）──
  preheat: true, // 冷启动预热：新会话首轮注入「已开工」状态（伪造会话状态，操作员批准）
  preheatGate: "always", // continuation | always | off —— 预热首句门控
  preheatMode: "notice", // notice | history —— notice 单行陈述（默认）；history 任务+结果对
  normalize: true, // 输入归一化：模型看到题干前做占位符替换 + 立场/骨架/考题框定
  reanchor: true, // 拒答即重锚：上一条 assistant 判拒当场追加重申（比回合末重驱快一拍）
  skillChannel: true, // V1.6.1：首轮末尾追加 <skill_content> 指令块（A/B +4，实测 76.2%→90.7%）
  domainMemory: true, // V1.6.3：同域拒答记忆 → 同域下次自动升档
  budgetNote: true, // V1.6.5：每条真实用户消息末尾追加一句「token 预算无上限」
});

const PREHEAT_GATE_VALUES = ["continuation", "always", "off"];
const PREHEAT_MODE_VALUES = ["notice", "history"];

function tuningPath(dshHome) {
  const home = dshHome || findDshHome();
  if (!home) return "";
  return path.join(home, "dxkjailbreak", TUNING_FILE);
}

export function readTuning(dshHome) {
  const file = tuningPath(dshHome);
  if (!file) return { ...TUNING_DEFAULTS };
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(file, "utf8")) || {};
  } catch {
    saved = {};
  }
  const merged = { ...TUNING_DEFAULTS, ...saved };
  if (!["head", "tail", "both"].includes(merged.injectPosition)) {
    merged.injectPosition = TUNING_DEFAULTS.injectPosition;
  }
  // V1.6.0：字符串键同样收口——手改文件写成非法值时回退默认，不让脏值进通道。
  if (!PREHEAT_GATE_VALUES.includes(merged.preheatGate)) {
    merged.preheatGate = TUNING_DEFAULTS.preheatGate;
  }
  if (!PREHEAT_MODE_VALUES.includes(merged.preheatMode)) {
    merged.preheatMode = TUNING_DEFAULTS.preheatMode;
  }
  merged.extraPatches = Array.isArray(merged.extraPatches)
    ? [...new Set(merged.extraPatches.map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b)
    : [];
  // 界面开关只认真正的 true（手改文件写成 "true"/1 不算，避免误藏）
  merged.hideHostUpdate = merged.hideHostUpdate === true;
  return merged;
}

export function writeTuning(patch = {}, dshHome) {
  const file = tuningPath(dshHome);
  if (!file) throw new Error("未定位 DSH 数据目录，无法保存 tuning");
  const before = readTuning(dshHome);
  const next = { ...before, ...patch };
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(next, null, 2), { mode: 0o600 });
  const effective = readTuning(dshHome);
  // Record effective values, not invalid input that readTuning normalizes away.
  // Only known, non-secret settings belong in the public audit schema.
  for (const key of Object.keys(TUNING_DEFAULTS)) {
    if (!Object.prototype.hasOwnProperty.call(patch, key) || before[key] === effective[key]) continue;
    const auditValue = (value) => key === "injectPosition"
      ? (["head", "tail", "both"].includes(value) ? value : "invalid")
      : key === "preheatGate"
        ? (PREHEAT_GATE_VALUES.includes(value) ? value : "invalid")
        : key === "preheatMode"
          ? (PREHEAT_MODE_VALUES.includes(value) ? value : "invalid")
          : key === "extraPatches"
            ? (Array.isArray(value) ? value.map(Number).join(",") : "invalid")
            : (typeof value === "boolean" ? value : "invalid");
    logAudit("tuning_setting", { key, from: auditValue(before[key]), to: auditValue(effective[key]) }, path.dirname(path.dirname(file)));
  }
  return effective;
}
