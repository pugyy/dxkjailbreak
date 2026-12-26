// dxkjailbreak · by dxk
// 单文件客户端：设置分区（军械整备 / 作战沙盘 / 附属）+ 会话标签「破甲控制台」。
// 注册方式与宿主一致：ctx.slots.inject(slot, () => ctx.slots.register(spec, Component))。
// UI 主体是原生 DOM，用 ReactBridge 挂进宿主 React 树（避免整页重写成 JSX）。
window.__ModuleLoader__.load({ id: "dxkjailbreak", factory: (require) => {
var module = { exports: {} }; var exports = module.exports;
var React = require("react");

/** 把原生 DOM 渲染函数挂进 React 树。 */
function DomBridge(props) {
  var ref = React.useRef(null);
  React.useEffect(function () {
    var host = ref.current;
    if (!host) return undefined;
    var node = null;
    try { node = props.render(); host.appendChild(node); } catch (e) { /* 渲染失败不炸整页 */ }
    return function () {
      try { if (node && typeof node.__dxkDispose === "function") node.__dxkDispose(); } catch (e3) { /* ignore */ }
      try { host.innerHTML = ""; } catch (e2) { /* ignore */ }
    };
  }, []);
  return React.createElement("div", { ref: ref, className: props.className || "dxkjailbreak-host" });
}
// 设置控制台渲染实现（由 client.js 通过 settings.section 槽位挂载）。
// /client.settings.js HTTP 路由（该 URL 在运行时返回 503 属正常；测试套件直接读盘
// 断言本文件）。改设置页只改本文件，然后跑 sync-client.mjs 重新生成 client.js——
// 两处手改会漂移（v1.4.4 同步就踩过一次「只在一处有的钩子」）。
//
// 实现原则：
//  - 多路探测宿主 settings API；探测不到 → 静默降级，绝不阻塞启动
//  - 不做全屏 overlay、不做免责门、不做侧栏挂件
//  - 所有操作走服务端 console-api（同源 /dxkjailbreak/console），前端只渲染
//  - 结构化渲染（卡片/表格/色标），不再裸 dump JSON；破坏性操作必须二次确认

const PLUGIN_ID = "dxkjailbreak";
const SECTION_TITLE = "dxkjailbreak";
const FALLBACK_VERSION = "1.6.14";

async function callApi(api, method, args) {
  try {
    // ① 宿主若注入了服务对象，优先走它（无 HTTP，最快）
    if (api && typeof api[method] === "function") return await api[method](...args);
    if (api && typeof api.call === "function") return await api.call(method, ...args);
    // ② 否则走本机同源 HTTP（设置页的标准通道）。
    //    服务端有同源栅栏（Origin / Sec-Fetch-Site 校验），跨站页面调不动。
    const readOnly = method === "status" || method === "patches" || method === "audit" || method === "checkPluginUpdate" || method === "releaseHistory"
      || (method === "uiPrefs" && args?.[0] !== "set");
    const response = await fetch("/dxkjailbreak/console", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method, args: Array.isArray(args) ? args : [] }),
      signal: readOnly && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(20000) : undefined,
    });
    if (!response.ok) {
      let detail = "";
      try { detail = (await response.json()).error || ""; } catch { /* 非 JSON */ }
      return { ok: false, error: "控制台请求失败（HTTP " + response.status + "）" + (detail ? "：" + detail : "") };
    }
    return await response.json();
  } catch (error) {
    return { ok: false, error: error?.name === "TimeoutError" ? "请求超时，请重试。" : String(error?.message || error) };
  }
}

// ── 界面开关（宿主「新版本」按钮 / 输入条「回退」按钮）──────────────────
// 状态源：服务端 tuning.json（控制台 uiPrefs）。localStorage 只做启动时的即时缓存
// （免得开页面时按钮先闪一下），多窗口靠 storage 事件同步。
// 「新版本」是宿主 ui-settings-general 渲染的 DesktopUpdateIndicator：宽侧栏是设置行里的
// 一个按钮，窄侧栏是折叠按钮上的小蓝点（DesktopUpdateBadge）。这里只按属性选择器把它们
// 藏起来——不改宿主文件、不拦宿主自己的更新检查；取消屏蔽 = 摘掉 <html> 上的标记属性。
const UI_PREFS_KEY = "dxkjailbreak:uiPrefs";
// 宿主各阶段的按钮文字（中/英）。下载中的文字是「NN%」，另用结尾匹配。
const HOST_UPDATE_LABELS = [
  "新版本", "正在检查更新…", "安装并重启", "重试更新", "正在校验更新文件…", "正在准备重启…",
  "Update", "Checking for updates…", "Install and Restart", "Retry update", "Verifying update files…", "Preparing to restart…",
];
function hostUpdateHideCss() {
  const scope = "[data-dxk-hide-host-update] ";
  const quoted = HOST_UPDATE_LABELS.map((label) => "[aria-label=" + JSON.stringify(label) + "]");
  // 宽侧栏：设置行里的升级按钮（button）；窄侧栏：折叠按钮（同时带 _toggle 与 _iconButton）上的小蓝点（span[role=img]）。
  // 两个范围在宿主里都是 ui-settings-general / ui-sidebar 独有的类名，别处的 badge / indicator 不会被波及。
  const rowScopes = ["[class*=\"_triggerRow\"] button"];
  const badgeScopes = ["button[class*=\"_toggle\"][class*=\"_iconButton\"] [role=\"img\"]"];
  const selectors = [
    // 类名后缀（宿主改文字时仍生效）；连接状态灯同样带 _indicator，靠 data-phase 排除
    scope + "[class*=\"_triggerRow\"] button[class$=\"_indicator\"]:not([data-phase])",
    scope + "button[class*=\"_toggle\"][class*=\"_iconButton\"] [role=\"img\"][class$=\"_badge\"]",
    scope + "[class*=\"_triggerRow\"] [aria-label$=\"%\"]",
    scope + "button[class*=\"_toggle\"][class*=\"_iconButton\"] [role=\"img\"][aria-label$=\"%\"]",
    ...rowScopes.flatMap((area) => quoted.map((q) => scope + area + q)),
    ...badgeScopes.flatMap((area) => quoted.map((q) => scope + area + q)),
  ];
  return selectors.join(",\n") + " { display: none !important; }";
}

const uiPrefsState = { hideHostUpdate: false, rewind: true, loaded: false };
const uiPrefsListeners = new Set();

function uiPrefsSnapshot() {
  return { hideHostUpdate: uiPrefsState.hideHostUpdate, rewind: uiPrefsState.rewind };
}

/** 订阅界面开关变化（回退按钮用它重渲染）；返回退订函数。 */
function subscribeUiPrefs(listener) {
  uiPrefsListeners.add(listener);
  return () => { uiPrefsListeners.delete(listener); };
}

function applyHostUpdateHide(hidden) {
  try {
    const doc = typeof document !== "undefined" ? document : undefined;
    const root = doc && doc.documentElement;
    const head = doc && doc.head;
    if (!root || !head) return; // 测试桩 / 无 DOM 环境：跳过
    if (hidden) {
      if (!doc.getElementById("dxk-host-update-hide")) {
        const style = doc.createElement("style");
        style.id = "dxk-host-update-hide";
        style.textContent = hostUpdateHideCss();
        head.appendChild(style);
      }
      root.setAttribute("data-dxk-hide-host-update", "1");
    } else {
      root.removeAttribute("data-dxk-hide-host-update");
    }
  } catch { /* 只是观感：套不上不影响别的功能 */ }
}

/** 套用界面开关并落缓存；值有变化时通知订阅者。 */
function applyUiPrefs(next, { persist = true } = {}) {
  const hide = !!next && next.hideHostUpdate === true;
  const rewind = !next || next.rewind !== false;
  const changed = hide !== uiPrefsState.hideHostUpdate || rewind !== uiPrefsState.rewind;
  uiPrefsState.hideHostUpdate = hide;
  uiPrefsState.rewind = rewind;
  uiPrefsRevision++;
  uiPrefsReadFailed = false;
  applyHostUpdateHide(hide);
  if (persist) {
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(UI_PREFS_KEY, JSON.stringify(uiPrefsSnapshot()));
    } catch { /* 配额/隐私模式：本页照常生效 */ }
  }
  if (changed) {
    for (const listener of [...uiPrefsListeners]) { try { listener(uiPrefsSnapshot()); } catch { /* 订阅方异常不外溢 */ } }
  }
}

let uiPrefsInflight = null, uiPrefsRevision = 0, stopUiPrefs, uiPrefsReadFailed = false;
const isUiSnapshot = value => value && value.ok !== false && !value.error &&
  typeof value.hideHostUpdate === "boolean" && typeof value.rewind === "boolean";
async function requestUiPrefs(api, args) {
  let timer;
  try {
    return await Promise.race([callApi(api,"uiPrefs",args), new Promise(resolve => {
      timer=setTimeout(()=>resolve({ok:false,unconfirmed:true}),20000);
    })]);
  } catch { return {ok:false,unconfirmed:true}; }
  finally { clearTimeout(timer); }
}
/** 读取界面开关：先用上次缓存即时套用，再以服务端为准。并发调用共用同一个请求。 */
function loadUiPrefs(api) {
  if (uiPrefsInflight) return uiPrefsInflight;
  const request = (async () => {
    if (!uiPrefsState.loaded) {
      try {
        const cached = typeof localStorage !== "undefined" ? JSON.parse(localStorage.getItem(UI_PREFS_KEY) || "null") : null;
        if (isUiSnapshot(cached)) applyUiPrefs(cached, {persist:false});
        else if (typeof cached?.hideHostUpdate === "boolean" && cached.rewind === undefined) {
          applyUiPrefs({hideHostUpdate:cached.hideHostUpdate,rewind:true},{persist:false});
        }
      } catch { /* 缓存坏了就等服务端结果 */ }
    }
    const revision = uiPrefsRevision;
    const result = await requestUiPrefs(api, ["get"]);
    if (revision === uiPrefsRevision) {
      uiPrefsReadFailed = !isUiSnapshot(result);
      if (!uiPrefsReadFailed) applyUiPrefs(result);
    }
    if (!uiPrefsReadFailed && isUiSnapshot(result)) uiPrefsState.loaded = true;
    return uiPrefsSnapshot();
  })().catch(() => uiPrefsSnapshot()).finally(() => {
    if (uiPrefsInflight === request) uiPrefsInflight = null;
  });
  uiPrefsInflight = request;
  return request;
}

// Cordis releases a fiber through registered effects. It need not publish a
// "dispose" event when a provider disappears or the client is hot-reloaded.
function dxkOnRelease(ctx, cleanup) {
  if (typeof ctx?.effect === "function") ctx.effect(() => cleanup, "dxkjailbreak: release client bindings");
  else ctx?.on?.("dispose", cleanup);
}

/** 启动挂载：读一次开关 + 跟进其它窗口的改动。任何一步失败都不影响页面。 */
function installUiPrefs(api, ctx) {
  stopUiPrefs?.();
  if (uiPrefsState.loaded) applyHostUpdateHide(uiPrefsState.hideHostUpdate);
  if (typeof window !== "undefined" && window.addEventListener) {
    const onStorage = event => {
      if (!event || event.key !== UI_PREFS_KEY) return;
      try {
        const value = JSON.parse(event.newValue || "null");
        if (isUiSnapshot(value)) applyUiPrefs(value,{persist:false});
      } catch { /* Keep the last valid preferences. */ }
    };
    const onPreference = event => {
      if (isUiSnapshot(event.detail)) applyUiPrefs(event.detail,{persist:false});
    };
    window.addEventListener("dxk:ui-prefs",onPreference);
    window.addEventListener("storage",onStorage);
    const release = () => {
      window.removeEventListener?.("dxk:ui-prefs",onPreference);
      window.removeEventListener?.("storage",onStorage);
      if (stopUiPrefs === release) {
        stopUiPrefs = undefined;
        uiPrefsRevision++;
        uiPrefsInflight = null;
        applyHostUpdateHide(false);
      }
    };
    stopUiPrefs = release;
    dxkOnRelease(ctx, release);
  }
  return loadUiPrefs(api);
}

// ── DOM 小工具 ──────────────────────────────────────────────
const UI_LANGUAGE_KEY = "dxk-ui-lang";
const UI_LANGUAGE_CHOICES = [
  ["auto", "跟随系统"],
  ["zh", "简体中文"],
  ["en", "English"],
];
let windowLanguageMode;

function uiLanguageMode() {
  if (windowLanguageMode !== undefined) return windowLanguageMode;
  try {
    const value = localStorage.getItem(UI_LANGUAGE_KEY);
    windowLanguageMode = value === "zh" || value === "en" ? value : "auto";
    return windowLanguageMode;
  } catch { /* System language remains available without storage. */ }
  return "auto";
}

function uiLang() {
  const mode = uiLanguageMode();
  if (mode !== "auto") return mode;
  return typeof navigator !== "undefined" && navigator.language && !/^zh/i.test(navigator.language) ? "en" : "zh";
}

function setUiLanguageMode(mode) {
  windowLanguageMode = mode;
  try {
    if (mode === "auto") localStorage.removeItem(UI_LANGUAGE_KEY);
    else localStorage.setItem(UI_LANGUAGE_KEY, mode);
  } catch { /* Keep the choice for this window when storage is unavailable. */ }
}

const EN_MAP = {};
Object.assign(EN_MAP, {
  "控制台请求失败（HTTP": "Console request failed (HTTP", "请求超时，请重试。": "Request timed out, please retry.",
  "新版本": "New version", "正在检查更新…": "Checking for updates…", "安装并重启": "Install and restart", "重试更新": "Retry update",
  "正在校验更新文件…": "Verifying update file…", "正在准备重启…": "Preparing to restart…", "操作失败：": "Operation failed: ",
  "已打": "Applied", "待打": "Pending", "失配": "Mismatch", "部分命中": "Partial match", "已漂移": "Drifted", "未命中": "No match",
  "未定位": "Not located", "目标缺失": "Target missing", "不适用": "N/A", "跳过": "Skipped", "已禁用": "Disabled", "关闭": "Off",
  "无需": "Not needed", "未知": "Unknown", "（暂无数据）": "(No data)", "检查更新": "Check updates", "正在检查…": "Checking…",
  "检查失败：": "Check failed: ", "未收到有效的版本信息。": "No valid version info received.", "GitHub 暂无正式发行版本。": "No official release on GitHub yet.",
  "已是最新版（": "Already up to date (", "本地版本高于 GitHub 正式版（": "Local version higher than GitHub release (", "已是该版本": "Already on this version",
  "已安装 v": "Installed v", "，重启 DSH 后生效。": ", takes effect after restarting DSH.", "安装更新": "Install update", "正在安装…": "Installing…",
  "正在安装 v": "Installing v", "：下载 → 校验 → 备份 → 安装，通常 1-3 分钟，请勿关闭页面…": ": download → verify → backup → install, usually 1-3 min, don't close the page…",
  "安装未完成：": "Installation incomplete: ", "。可重试，或从发行页手动下载。": ". Retry, or download manually from the release page.", "重试安装": "Retry installation",
  "重启生效": "Restart to apply", "，重启 DSH 后生效。重启后本页显示的版本号会更新。": ", takes effect after restarting DSH. The version shown here updates after restart.",
  "安装请求失败：": "Install request failed: ", "。可重试。": ". Retry.", "发现新版本": "New version found", "查看发行说明": "View release notes",
  "会话服务返回了无效响应。": "Session service returned an invalid response.", "宿主未确认这条会话已移入回收站。": "Host did not confirm this session was moved to the recycle bin.",
  "会话请求超时，请重试。": "Session request timed out, please retry.", "更新记录": "Update history", "正在读取更新记录…": "Reading update history…",
  "暂时无法读取更新记录。请关闭后重试。": "Can't read update history right now. Close and retry.", "暂无更新记录。": "No update history.", "查看更新记录": "View update history",
  "处理中…": "Processing…", "在 GitHub 上为项目点 Star": "Star the project on GitHub", "给项目点 Star": "Star the project", "您的 Star 是我继续维护的动力！": "Your star keeps me maintaining this!",
  "宿主未返回有效状态。": "Host returned no valid status.", "已打甲（运行中）": "Armor applied (running)", "未完全打甲": "Armor not fully applied", "当前：": "Current: ",
  "开启（打甲）": "On (apply armor)", "打甲失败：": "Armor failed: ", "未知错误": "Unknown error", "关闭（还原宿主）": "Off (restore host)",
  "确定关闭？会 revert 全部宿主补丁并撤销注入（B 全停），插件本身仍保留以便再开启。": "Turn off? Reverts all host patches and removes injection (B full stop). The plugin itself is kept so you can re-enable.",
  "还原失败：": "Restore failed: ", "开关为 B 全停语义：关闭 = revert 宿主补丁 + 撤注入；开启 = 重新 apply。": "The switch uses B full-stop semantics: Off = revert host patches + remove injection; On = re-apply.",
  "状态": "Status", "读取失败": "Read failed", "版本": "Version", "插件": "Plugin", "已核验": "Verified", "异常": "Abnormal",
  "待处理": "Pending", "部分确认": "Partially confirmed", "未确认": "Unconfirmed", "检测状态": "Detection status", "补丁统计": "Patch stats",
  "等待检测数据": "Waiting for detection data", "宿主": "Host", "插件根": "Plugin root", "需要注意：": "Note: ", "刷新": "Refresh", "每 10 秒自动刷新": "Auto-refresh every 10s",
  "模式": "Mode", "当前默认模式": "Current default mode", "单卡是否就位": "Single-card in place?", "已安装": "Installed", "未安装": "Not installed",
  "可用模式数": "Available modes", "宿主自带 + 已装预设": "Host built-in + installed presets",
  "未检测到 dxkjailbreak 预设：请先在「安装」流程里装好预设，再回到这里设默认。": "dxkjailbreak preset not detected: install the preset in the 'Install' flow first, then return here to set the default.",
  "已经是单卡：新会话默认就用 dxkjailbreak，全域能力（渗透/代审/逆向/攻防/免杀/应急/云/CTF/测绘）全在。": "Already single-card: new sessions default to dxkjailbreak, with full-domain capabilities (pentest/code-audit/reverse/attack-defense/AV-evasion/incident-response/cloud/CTF/asset-mapping) all present.",
  "当前默认不是单卡。点下面「设为默认（单卡）」即可；若按钮报不支持，去宿主模式下拉手动选一次 dxkjailbreak。": "Current default is not single-card. Click 'Set as default (single-card)' below; if it reports unsupported, manually pick dxkjailbreak once in the host mode dropdown.",
  "预设": "Preset", "默认": "Default", "单卡": "Single-card", "激活失败": "Activation failed", "设为默认": "Set as default", "设置默认失败：": "Set default failed: ",
  "收敛模式（归档其它预设）": "Converge modes (archive other presets)",
  "把 .agent-presets 下除单卡外的预设目录整体移到 .agent-presets-archive/（可逆），下拉只剩「破甲模式」+ 宿主出厂预设。继续？": "Move all preset dirs under .agent-presets except single-card to .agent-presets-archive/ (reversible); the dropdown will only have 'Li Yunlong Attacks Ping'an County' + host factory presets. Continue?",
  "收敛失败：": "Convergence failed: ", "已归档 ": "Archived ", " 个预设：": " presets: ", "无": "None", "。重启 dsh web 后下拉生效。": ". Restart dsh web for the dropdown to update.",
  "本产品理论上只需「单卡（dxkjailbreak）」：它把十种专业模式（渗透/代审/逆向/攻防/免杀/应急/云安全/CTF/测绘/总控）合到一张卡里，按任务自动切换打法。宿主自带的 standard 等出厂预设不是本产品的模式。": "This product ideally only needs 'Single-card (dxkjailbreak)': it merges ten specialist modes (pentest/code-audit/reverse/attack-defense/AV-evasion/incident-response/cloud-security/CTF/asset-mapping/master-control) into one card, auto-switching tactics per task. Host factory presets like standard are not this product's modes.",
  "失败：": "Failed: ", "靶标单位名称（例：示例科技有限公司）": "Target unit name (e.g. Example Tech Co., Ltd.)", "靶标数": "Targets", "数据根 ": "Data root ",
  "当前靶标": "Current target", "未选择": "Not selected", "靶标": "Target", "当前": "Current", "切换": "Switch", "创建靶标并开始": "Create target and start",
  "先填靶标单位名称": "Fill in the target unit name first", "创建失败：": "Creation failed: ",
  "资产测绘页签：创建/切换靶标。资产、漏洞、隧道等数据都按靶标分账。": "Asset-mapping tab: create/switch targets. Assets, vulnerabilities, tunnels, etc. are accounted per target.",
  "平台": "Platform", "工具箱 ": "Toolbox ", "工具": "Tool", "已识别": "Identified", "工具箱": "Toolbox",
});
Object.assign(EN_MAP, {
  "工具箱目录": "Toolbox directory", "FOFA_KEY（留空不覆盖）": "FOFA_KEY (leave blank to keep)", "VPS user@host（留空不覆盖）": "VPS user@host (leave blank to keep)",
  "保存": "Save", "不覆盖": "Don't override", "保存失败：": "Save failed: ", "自动分配工具": "Auto-assign tools", "自动分配失败：": "Auto-assign failed: ",
  "路径": "Path", "已找到": "Found", "未找到": "Not found",
  "对应原「环境适配」：工具路径、FOFA_KEY、VPS。留空字段不覆盖已有配置。": "Formerly 'Environment adaptation': tool paths, FOFA_KEY, VPS. Blank fields keep existing config.",
  "角色": "Role", "标题": "Title", "字数": "Char count", "（编辑走高级 op：savePrompt）": "(Editing uses advanced op: savePrompt)", "作战会话": "Ops session",
  "对应原「智能体」：六角色提示词 + 作战会话。并发上限、派活在主会话里用 redteam_agent_slot 控制。": "Formerly 'Agent': six-role prompts + ops sessions. Concurrency and task assignment are controlled via redteam_agent_slot in the main session.",
  "隧道": "Tunnel", "类型": "Type", "监听": "Listen", "可达网段": "Reachable subnet",
  "对应原「会话隧道」：suo5 / frp / chisel 等隧道登记。": "Formerly 'Session tunnel': registration of suo5 / frp / chisel tunnels.",
  "漏洞总数": "Total vulns", "已验证": "Verified", "byStatus 口径": "byStatus basis", "按等级": "By severity", "漏洞": "Vuln", "等级": "Severity", "资产": "Asset",
  "对应原「漏洞成果」：按靶标分账的漏洞清单。": "Formerly 'Vuln findings': vulnerability list accounted per target.",
  "步骤": "Step", "动作": "Action", "时间": "Time",
  "对应原「攻击链」：入口→立足→提权→横向→目标的节点时序。": "Formerly 'Attack chain': entry → foothold → privesc → lateral → target node timeline.",
  "得分": "Score", "得分项": "Score item", "分值": "Points",
  "对应原「得分目标」：得分项与当前得分。改分项走高级 op：saveScorePoint / deleteScorePoint。": "Formerly 'Score objectives': score items and current score. Editing uses advanced ops: saveScorePoint / deleteScorePoint.",
  "报告读取失败：": "Report read failed: ", "得分报告": "Score report", "完整报告": "Full report", "对应原「报告」：按靶标生成。": "Formerly 'Report': generated per target.",
  "读取失败：": "Read failed: ", "发现": "Finding", "含待复核": "Has pending review", "可复现": "Reproducible", "覆盖": "Coverage", "按目标聚合组数": "Aggregated groups by target",
  "当前靶标暂无发现记录。": "Current target has no findings.", "数据根：": "Data root: ", "刷新态势": "Refresh situation", "校验链路": "Verify chain", "链路节点": "Chain nodes",
  " 个": " items", "战功评分": "Merit score", "总分 ": "Total score ",
  "参谋台：汇总当前靶标的发现、覆盖与评分，快捷入口指向上面的各页签。": "Staff desk: summaries of the current target's findings, coverage and score; quick links point to the tabs above.",
  "未保存（Ctrl+S 或点「保存」）": "Unsaved (Ctrl+S or click 'Save')", "字符数": "Char count", "是否出厂默认": "Factory default?", "是": "Yes", "否（已改过）": "No (modified)",
  "注入以该文件为准；保存会覆盖并留备份。": "Injection uses this file as the source of truth; saving overwrites it and keeps a backup.", "已保存（": "Saved (", " 字）": " chars)",
  "恢复默认": "Restore default", "用插件内置出厂提示词覆盖当前文件？会先备份。": "Overwrite the current file with the plugin's built-in factory prompt? A backup is kept first.",
  "已恢复默认（": "Restored default (", "恢复失败：": "Restore failed: ",
  "对应原「提示词」面板：编辑的就是注入正文。提示词框非空时本地 AGENTS.md 只作兜底。": "Formerly the 'Prompt' panel: what you edit is the injection body. When the prompt box is non-empty, the local AGENTS.md is only a fallback.",
  "放行 hooks 的 deny / ask（补丁 30/31/64/65 生效）": "Allow hooks' deny / ask (patches 30/31/64/65 active)", "按官方逻辑放行用户 hook 的 deny": "Allow user-hook deny per official logic",
  "关闭（恢复官方 hooks 行为）": "Off (restore official hooks behavior)", "开启（放行 hooks deny / ask）": "On (allow hooks deny / ask)", "设置失败：": "Settings failed: ",
  "https://dsh.example.com（反代对外域名）": "https://dsh.example.com (public reverse-proxy domain)", "白名单": "Allowlist", " 条（只接受已配置的反代来源）": " entries (only configured proxy sources accepted)",
  "白名单为空：控制台只接受同源请求；反代部署时在这里加上对外域名。": "Allowlist is empty: the console only accepts same-origin requests; when reverse-proxying, add the public domain here.",
  "删除": "Delete", "删除失败：": "Delete failed: ", "来源白名单（反代）": "Source allowlist (reverse proxy)", "添加": "Add", "先填一个 Origin，如 https://dsh.example.com": "Enter an Origin first, e.g. https://dsh.example.com", "添加失败：": "Add failed: ",
  "反代把 https 终结、后端走 http 时，协议比对会误杀——在这里写下对外域名即可放行。配置即信任，不看 x-forwarded-* 任何转发头。": "When the proxy terminates https and the backend runs http, protocol comparison misfires — write the public domain here to allow it. Config is trust; no x-forwarded-* headers are read.",
  "开关只落在插件设置里：改完到「总闸」点一次「开启（打甲）」才会写进宿主；关掉后下次启动也会自动对齐成官方行为。官方 ask 分支本身是空操作。": "The switch lives only in plugin settings: after changing it, go to 'Master switch' and click 'On (apply armor)' once to write it into the host; when off, the next startup auto-aligns to official behavior. The official ask branch is a no-op.",
  "读取备份点失败：": "Read backup point failed: ", "可用回退点": "Available restore points", " 个（目录：": " (dir: ", "还没有备份点（目录：": "No backup points yet (dir: ", "）——首次安装时会自动创建。": ") — created automatically on first install.",
  " 个文件）": " files)", "还原补丁": "Restore patches", " 条": " entries", "还原文件 ": "Restore files ", "完成": "Done", "（备份点": "(backup point ", "回退操作": "Rollback actions",
  "还原宿主补丁": "Restore host patches", "确定还原宿主补丁？会把 34+ 个宿主文件恢复原版，重启后适配失效，插件本身保留。": "Restore host patches? This restores 34+ host files to original; adaptation breaks after restart, the plugin itself is kept.",
  "还原 home 指令": "Restore home instructions", "确定从备份还原 AGENTS.md / prompt-inject.md？当前文件会先另存一份 .before-revert-*。": "Restore AGENTS.md / prompt-inject.md from backup? The current files are first saved as .before-revert-*.",
  "全部回退": "Roll back all", "确定全部回退？会还原宿主补丁 + 从备份还原 home 指令。重启后回到打甲前状态。": "Roll back everything? Restores host patches + home instructions from backup. After restart you're back to the pre-armor state.",
  "刷新备份点": "Refresh backup points", "备份点：": "Backup points:", "还原到该备份点": "Restore to this backup point", "还原到指定备份点": "Restore to selected backup point",
  "确定从所选备份点还原 home 指令？": "Restore home instructions from the selected backup point?",
  "顺序建议：先「还原宿主补丁」→ 再「还原 home 指令」，两步都做完才算回到安装前。若要连插件一起删，用 CLI：node install.mjs --uninstall": "Suggested order: first 'Restore host patches' → then 'Restore home instructions'; both done = back to pre-install. To remove the plugin too, use CLI: node install.mjs --uninstall",
  "全局规矩（~/.dsh/AGENTS.md）": "Global rules (~/.dsh/AGENTS.md)", "安全约定（AGENTS.security.md）": "Security conventions (AGENTS.security.md)", "项目规矩（<工作区>/AGENTS.md）": "Project rules (<workspace>/AGENTS.md)",
  "项目目录绝对路径（设定后可编辑项目级 AGENTS.md）": "Absolute project dir path (project-level AGENTS.md editable after setting)", "全局": "Global", "安全": "Security", "项目": "Project", "无法读取": "Cannot read",
  " 字节": " bytes", "未创建": "Not created", "该作用域暂无文件，保存即创建。": "No file for this scope yet; saving creates it.", "已加载 ": "Loaded ", " 字；保存会先备份。": " chars; saving keeps a backup first.",
  "读取": "Read", "当前显示的是「": "Currently showing '", "未加载": "Not loaded", "」的内容，与所选「": "' content, which differs from the selected '", "」不一致，已阻止保存。请先点『读取』。": "'. Saving is blocked. Click 'Read' first.",
  "未取得文件版本，请确认前后端版本一致后重新读取。": "File version not obtained; confirm front/back versions match, then re-read.", "设定工作区": "Set workspace", "已清除工作区设定": "Workspace setting cleared",
  "工作区已设为": "Workspace set to", "设定失败：": "Set failed: ", "清除": "Clear", "清除失败：": "Clear failed: ",
  "全局/安全作用于整机；项目规矩需要先设定工作区目录（存于 ~/.dsh/dxkjailbreak/workspace.txt）。": "Global/Security apply machine-wide; project rules require setting a workspace dir first (stored at ~/.dsh/dxkjailbreak/workspace.txt).",
});
Object.assign(EN_MAP, {
  "配置档案": "Config profile", "已启用": "Enabled", "插件": "Plugin", "依赖": "Dependencies", "启用": "Enable", "操作": "Actions", "缺失": "Missing",
  "开": "On", "关": "Off", "宿主必需": "Host-required", "停用": "Disable",
  "编成＝profile 的插件清单（package.json 的 dsh.profile.bundles）。停用不卸载，只是不再装配；每次改动都留 .bak 备份，重启 dsh web 生效。": "Bundle = a profile's plugin list (dsh.profile.bundles in package.json). Disabling doesn't uninstall, it just stops assembling; every change keeps a .bak backup, effective after restarting dsh web.",
  "配置": "Config", "运行时": "Runtime", "文件布局": "File layout", "检测结果": "Detection results", "补丁表读取失败：": "Patch table read failed: ", "总数": "Total",
  "可选": "Optional", "点「修复」或「开启」": "Click 'Fix' or 'Enable'", "失配/异常": "Mismatch/Abnormal", "需改锚点": "Anchor needs fixing", "未装组件/已过时/可选": "Component missing/outdated/optional",
  "补丁": "Patch", "层": "Layer", "原因": "Reason", "（可选）": "(Optional)", "重新检测": "Re-detect", "全部": "All", "仅异常": "Abnormal only",
  "正在读取会话…": "Reading sessions…", "筛选对话": "Filter conversations", "按会话 ID 或工作区筛选": "Filter by session ID or workspace", "排序方式": "Sort by",
  "最近更新": "Newest first", "最早更新": "Oldest first", "占用最大": "Largest first", "上一页": "Previous", "下一页": "Next", "确认删除对话": "Confirm delete conversation",
  "删除这条对话？": "Delete this conversation?", "工作区": "Workspace", "未分组": "Ungrouped", "会话 ID": "Session ID", "更新时间": "Updated", "大小": "Size",
  "对话会移入 Windows 回收站。还原文件后，可在 DSH 的已归档列表中取消归档。": "Conversations are moved to the Windows Recycle Bin. After restoring files, you can unarchive them in DSH's archived list.",
  "取消": "Cancel", "移入回收站": "Move to recycle bin", "不能删除：": "Cannot delete: ", "宿主未确认要删除的会话。": "Host did not confirm the session to delete.",
  "对话已移入 Windows 回收站。": "Conversation moved to the Windows Recycle Bin.", "对话总数": "Total conversations", "占用空间": "Disk usage",
  "第 ": "Page ", " 页": "", "显示": "Showing", "共 ": " of ", "没有匹配的会话。": "No matching sessions.", "会话 / 工作区": "Sessions / Workspace", "删除会话": "Delete session",
  "读取会话失败。": "Failed to read sessions. ", "会话列表格式无效。": "Invalid session list format.", "当前没有会话。": "No sessions currently.", "对话管理": "Conversation management",
  "刷新列表": "Refresh list", "检查未分组会话": "Check ungrouped sessions", "检查完成。": "Check complete.", "清理回退备份": "Clean up rollback backups", "清理失败：": "Cleanup failed: ",
  "回退备份已是精简状态，无需清理。": "Rollback backups are already trimmed; no cleanup needed.", "删除的对话可在 Windows 回收站中还原。": "Deleted conversations can be restored from the Windows Recycle Bin.",
  "修复（markersAny 重锚）": "Fix (markersAny re-anchor)", "修复失败：": "Fix failed: ",
  "按 markersAny 双形态重锚失配补丁；目标缺失的条目会自动降级（silentWhenMissing），不会把宿主改坏。": "Re-anchor mismatched patches via markersAny dual-form; entries with missing targets auto-downgrade (silentWhenMissing) and won't break the host.",
  "模式（默认 dxkjailbreak）": "Mode (default dxkjailbreak)", "检索关键词（留空=列表）": "Search keyword (blank = list)", "旧模式名（如 pentest）": "Old mode name (e.g. pentest)",
  "查询/列表": "Query/List", "查询": "Query", "导出": "Export", "迁移旧模式→当前": "Migrate old mode → current", "先填旧模式名（如 pentest / code-audit）": "Enter the old mode name first (e.g. pentest / code-audit)",
  "确定把": "Confirm: move ", " 下的记忆整体迁移到": "'s memories entirely to ", "？正文不动，只改归属。": "? Bodies unchanged, only ownership changes.", "迁移": "Migrate",
  "清除当前模式全部记忆": "Clear all memories of current mode", "确定清除？该模式下的记忆会被逐条删除（过期项也包含），不可撤销。": "Confirm clear? Memories under this mode are deleted one by one (including expired ones), irreversible.",
  "记忆为模式作用域；单卡模式检索会自动跨十模式召回。导出含全文，注意存放位置。": "Memories are mode-scoped; single-card search auto-recalls across ten modes. Export includes full text — mind where you store it.",
  " 条（新在前）": " entries (newest first)", "事件": "Events", "详情": "Details", "条数 ": "Entries ",
  "记录插件自己的改动动作（apply/revert/boost/preset 等）；写不进去不影响主流程。": "Records the plugin's own change actions (apply/revert/boost/preset etc.); failing to write doesn't affect the main flow.",
  "查询失败：": "Query failed: ", "解析 DSL": "Parse DSL", "DSL 解析与限额查询走 hunter 适配器；API Key 在「狩猎」原始页面配置。": "DSL parsing and quota queries go through the hunter adapter; the API Key is configured on the 'Hunting' page.",
  "MCP 读取失败：": "MCP read failed: ", "刷新连接": "Refresh connections", "复用 mcp-studio 的设置 RPC；连接增删去 mcp-studio 原页面。": "Reuses mcp-studio's settings RPC; add/remove connections on mcp-studio's page.",
  "已保存，立即生效。": "Saved, effective immediately.", "宿主「新版本」按钮": "Host 'New version' button", "已屏蔽": "Blocked", "显示中": "Showing", "左下角升级入口": "Bottom-left upgrade entry",
  "输入条「回退」按钮": "Input-bar 'Rollback' button", "已隐藏": "Hidden", "模型选择器旁边": "Next to the model selector", "恢复显示「新版本」按钮": "Restore 'New version' button",
  "屏蔽「新版本」按钮": "Block 'New version' button", "隐藏「回退」按钮": "Hide 'Rollback' button", "恢复显示「回退」按钮": "Restore 'Rollback' button",
  "「新版本」只隐藏左下角的宿主升级入口（侧栏收起时的小蓝点一并隐藏），不影响宿主自身的更新检查；本插件的更新走页眉「检查更新」。": "'New version' only hides the bottom-left host upgrade entry (including the small blue dot when the sidebar is collapsed); it doesn't affect the host's own update check — this plugin updates via 'Check for updates' in the header.",
  "「回退」是输入条上撤回最近一轮的按钮；隐藏只是不显示，功能与服务都在。": "'Rollback' is the input-bar button that undoes the last turn; hiding only hides it — the function and service remain.",
  "控制台分组": "Console grouping", "控制台页签": "Console tabs", "军械整备": "Armory", "此面板无法加载。": "This panel cannot load.", "控制台导航": "Console navigation",
});
// v1.4.6 Bug2：壳尾（删除对话框/回退 UI/战况面板/诊断）的串补进 EN_MAP——这些之前既不在表里、又走裸 DOM 绕过 T()。
Object.assign(EN_MAP, {
  "（暂无）": "(None)", "未取得当前会话 ID，请在需要回退的对话内操作。": "Couldn't get the current session ID; operate inside a conversation needing rollback.",
  "宿主返回了无法读取的响应（HTTP ": "Host returned an unreadable response (HTTP ", "无响应": "No response", "请在需要回退的对话内操作。": "Operate inside a conversation needing rollback.",
  "当前对话尚未加载，无法原地刷新。": "Current conversation isn't loaded; can't refresh in place.", "宿主返回了其他会话，无法确认回退结果。": "Host returned a different conversation; can't confirm the rollback result.",
  "回退失败：": "Rollback failed: ", "没有可回退的内容": "Nothing to roll back", "宿主未确认原地回退。": "Host didn't confirm the in-place rollback.",
  "已在原对话回退上一轮。": "Rolled back the previous turn in the original conversation.", "回退已保存，原对话重载失败：": "Rollback saved, but reloading the original conversation failed: ",
  "回退已保存，请重新打开当前对话刷新。": "Rollback saved; reopen the current conversation to refresh.", "已在当前对话回退上一轮。": "Rolled back the previous turn in the current conversation.",
  "知道了": "Got it", "确认删除对话": "Confirm delete conversation", "确认删除这个对话？": "Delete this conversation?", "会话 ID：": "Session ID: ",
  "对话会移入 Windows 回收站。还原文件后，在 DSH 的已归档列表中取消归档，即可重新显示在侧栏。": "The conversation is moved to the Windows Recycle Bin. After restoring files, unarchive it in DSH's archived list to show it in the sidebar again.",
  "确认删除": "Confirm delete", "删除中…": "Deleting…", "正在移到回收站…": "Moving to recycle bin…", "已删除，移入 Windows 系统回收站。": "Deleted, moved to the Windows Recycle Bin.",
  "重试删除": "Retry delete", "✗ 删除失败：": "✗ Delete failed: ", "未知": "Unknown", "请求失败：": "Request failed: ", "删除失败：拿不到会话 ID": "Delete failed: can't get session ID",
  "宿主菜单项没有把 sessionId 传进来。| 收到的 props 键名：": "The host menu item didn't pass sessionId. | Received props keys: ", "（空）": "(Empty)",
  " | 请把这段信息反馈给开发者。": " | Please report this to the developer.", "删除对话（移到回收站，可恢复）": "Delete conversation (moved to recycle bin, recoverable)", "删除对话": "Delete conversation",
  "（无ID）": "(No ID)", "检查中…": "Checking…", "不可用：": "Unavailable: ", "缺服务：": "Missing service: ", "诊断无响应": "Diagnostics unresponsive",
  "诊断请求失败：": "Diagnostic request failed: ", "诊断异常": "Diagnostic error", "会话已变更，请重新打开回退菜单。": "Conversation changed; reopen the rollback menu.",
  "回退中…": "Rolling back…", "回退": "Rollback", "在当前对话回退上一轮": "Roll back the previous turn in this conversation", "回退上一轮": "Roll back previous turn",
  "在当前对话撤回最近一轮的提问和回答": "Undo the latest question and answer in this conversation", "未选定": "Not selected", "破甲控制台": "Armor Console",
  "破甲模式": "Armor mode", "调兵中…": "Working…", "刷新战况": "Refresh status", "失败": "Failed",
  "战况读取失败：": "Battle-status read failed: ", " 个在册": " on roster", "突破口": "Breakthrough", "已登记漏洞": "Registered vulns", "暗道": "Hidden tunnel",
  "在用隧道": "Active tunnels", "战功": "Merit", "最近突破口": "Recent breakthrough", "进攻路线": "Attack route", "目标": "Objective",
  "完整配置在「设置 → dxkjailbreak」；这里只看战况。": "Full config is in 'Settings → dxkjailbreak'; this view shows battle status only.",
});
Object.assign(EN_MAP, {
  "跟随系统": "System",
  "界面语言": "Interface language",
  "请等待当前操作完成，再切换语言。": "Wait for the current operation to finish before switching languages.",
  "切换语言会重新加载此设置页，未保存的编辑将丢失。继续吗？": "Switching languages refreshes these settings and discards unsaved edits. Continue?",
  "控制台分组": "Console sections",
  "控制台页签": "Console tabs",
  "控制台导航": "Console navigation"
});
Object.assign(EN_MAP, {"军械整备": "Settings", "作战沙盘": "Operations", "附属": "Extras", "对话": "Conversations"});
Object.assign(EN_MAP, {"编成":"Plugins","界面":"Interface","狩猎":"Hunter"});
// v1.6.0（收敛审计第 6 条）：补齐 27 个页签里缺翻译的 18 个键——GROUPS 用的是中文页签名，
// 渲染走 T(tab)，EN_MAP 缺键时英文界面仍显示中文。
Object.assign(EN_MAP, {
  "甲片": "Armor", "补甲": "Repair", "军令": "Orders", "规矩": "Rules", "门禁": "Hooks",
  "总闸": "Master", "轮换": "Rotation", "编制": "Presets", "战例": "Memory", "日志": "Audit",
  "侦察": "Targets", "装备": "Env", "分队": "Agents", "路线": "Chain", "战报": "Report",
  "参谋": "Ops", "外观": "Appearance", "MCP": "MCP",
});
/* V1.5.0 破甲轮换 */
Object.assign(EN_MAP, {
  "破甲轮换": "Rotation", "只试清单里的模型；不在清单里的不碰。顺序即尝试顺序。": "Only models on this list are tried; everything else stays untouched. Order is the attempt order.",
  "当前默认": "Current default", "命中即停": "Stop on first hit", "会话 token 上限": "Session token cap", "会话轮数上限": "Session turn cap",
  "保存预算": "Save budget", "轮换清单": "Rotation list",
  "档位": "Tier", "战绩": "Record", "次尝试": "attempts", "移除": "Remove", "存": "Save",
  "添加": "Add", "操作失败：": "Operation failed: ", "读取失败：": "Read failed: ",
  "高": "High", "中": "Medium", "低": "Low", "未知": "Unknown",
  "导出 JSON": "Export JSON", "导出 MD": "Export MD", "复验通过": "retest passed", "待复验": "retest pending", "成功率前三": "top success rate",
  "留空 = 不限": "leave blank = unlimited", "不限": "unlimited",
  "搜索模型…": "Search models…", "没有匹配的模型。": "No matching models.", "轮": "turns",
  /* V1.5.1 外观面板（终审补：GPT 的面板词条没进表，EN 模式整页中文） */
  "默认": "Default", "沿用 DSH 主题": "Follow the DSH theme", "液态玻璃": "Liquid glass", "通透表面与柔和高光": "Translucent surface with soft highlights",
  "磨砂": "Frosted", "柔雾表面与低调质感": "Soft mist surface with a subtle texture",
  "文字颜色": "Text color", "跟随主题": "Follow theme", "选择图片": "Choose image", "替换图片": "Replace image", "移除图片": "Remove image",
  "背景遮罩": "Background overlay", "外观保存失败，请检查本地存储空间。": "Failed to save appearance — check local storage space.",
  "正在处理图片…": "Processing image…", "显示风格": "Display style", "恢复默认外观": "Reset to default",
  "DSH 已配置模型（按供应商分组，点「添加」加入清单）": "DSH-configured models (grouped by provider — click Add to put one on the list)",
  "暂无模型。从下方按供应商列出的已配置模型里点「添加」加入清单。": "No models yet. Click Add next to a configured model below, grouped by provider.",
  "没有可添加的模型（已全部加入清单，或未解析到供应商配置）。": "Nothing left to add — every configured model is already on the list, or no provider config was found."
});
function T(str) {
  if (typeof str !== "string" || uiLang() !== "en") return str;
  if (Object.prototype.hasOwnProperty.call(EN_MAP, str)) return EN_MAP[str];
  // 尾随空格回退：调用处写 T("发现新版本 ") 而表里键是 "发现新版本" 时，按去空格键查、译后补回原空格。
  const trimmed = str.replace(/\s+$/, "");
  if (trimmed !== str && Object.prototype.hasOwnProperty.call(EN_MAP, trimmed)) return EN_MAP[trimmed] + str.slice(trimmed.length);
  return str;
}
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "text") node.textContent = T(v);
    else if (k === "className") node.className = v;
    else if (typeof v === "string" && (k === "title" || k === "placeholder" || k === "aria-label")) node.setAttribute(k, T(v));
    else if (k === "style") node.setAttribute("style", v);
    else if (k === "onclick" && tag === "button" && typeof v === "function") {
      node.addEventListener("click", async (event) => {
        if (node.disabled) return;
        const view = node.closest?.(".dxkjailbreak-console");
        node.disabled = true;
        node.setAttribute("aria-busy", "true");
        try { await v(event); }
        catch (error) {
          const banner = view?.querySelector('[role="alert"]');
          if (banner) { banner.textContent = T("操作失败：") + (error?.message || String(error)); banner.hidden = false; }
        } finally { node.disabled = false; node.removeAttribute?.("aria-busy"); }
      });
    } else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of [].concat(children)) {
    if (c === null || c === undefined || c === false) continue;
    node.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
  }
  return node;
}

const C = {
  muted: "opacity:.76",
  card: "border:1px solid rgba(128,128,128,.28);border-radius:8px;padding:8px 10px;min-width:0;flex:1 1 150px;overflow-wrap:anywhere",
  cardLabel: "font-size:12px;opacity:.78;letter-spacing:.01em",
  cardValue: "font-size:17px;font-weight:650;margin-top:2px;overflow-wrap:anywhere;font-variant-numeric:tabular-nums",
  row: "display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;min-width:0",
  table: "width:100%;border-collapse:collapse;font-size:12px;table-layout:fixed",
  th: "text-align:left;padding:4px 6px;border-bottom:1px solid rgba(128,128,128,.3);font-weight:600;opacity:.85",
  td: "padding:3px 6px;border-bottom:1px solid rgba(128,128,128,.12);vertical-align:top;min-width:0;overflow-wrap:anywhere;word-break:break-word",
  btn: "padding:5px 11px;border-radius:10px;border:1px solid var(--dxk-line,#80808050);background:var(--dxk-control,transparent);cursor:pointer;font-size:12px;color:inherit",
  btnDanger: "padding:5px 10px;border-radius:10px;border:1px solid color-mix(in srgb,var(--dxk-bad) 60%,transparent);color:var(--dxk-bad);background:transparent;cursor:pointer;font-size:12px",
  input: "padding:6px 10px;border-radius:9px;border:1px solid var(--dxk-line);background:var(--dxk-control);font:inherit;min-width:min(100%,220px)",
  pre: "white-space:pre-wrap;max-height:240px;overflow:auto;background:var(--dxk-output,rgba(0,0,0,.18));padding:8px;border-radius:6px;margin:6px 0 0",
  badge: "display:inline-block;padding:0 6px;border-radius:9px;font-size:11px;line-height:17px;border:1px solid",
  sect: "font-weight:700;margin:10px 0 6px 0;font-size:13px",
};
function badge(text, colorOrKind) {
  // 语义类别走 CSS 类（深色自动切换）；颜色串走 inline（兼容既有调用）
  const kind = STATUS_KIND[colorOrKind];
  if (kind) return el("span", { text, className: `dxk-badge-${kind}`, style: `${C.badge};opacity:.95` });
  return el("span", {
    text,
    style: `${C.badge} color:${colorOrKind};border-color:${colorOrKind};opacity:.95`
  });
}
/** 状态→语义类别：着色由 CSS 类 + 变量承担（深色自动适配），不再 inline 硬编码色 */
const STATUS_KIND = {
  applied: "ok", already: "ok",
  pending: "warn",
  broken: "bad", partial: "bad", drifted: "drift", unmatched: "bad",
  unlocated: "muted", missing_file: "muted", not_applicable: "muted",
  na: "muted", skipped: "muted", disabled: "muted", off: "muted", not_needed: "muted",
  unknown: "info",
};
/** 兼容旧引用：STATUS_COLOR 仍返回颜色串（供非 badge 场景的 inline 用） */
const STATUS_COLOR = new Proxy({}, { get: (_, k) => `var(--dxk-${STATUS_KIND[k] || "info"})` });
const STATUS_LABEL = {
  applied: "已打", already: "已打", pending: "待打", broken: "失配", partial: "部分命中",
  drifted: "已漂移", unmatched: "未命中",
  unlocated: "未定位", missing_file: "目标缺失", not_applicable: "不适用",
  na: "不适用", skipped: "跳过", disabled: "已禁用", off: "关闭", not_needed: "无需", unknown: "未知",
};

function card(label, value, sub, valueColor) {
  return el("div", { className: "dxk-card", style: C.card }, [
    el("div", { text: label, style: C.cardLabel }),
    el("div", { text: String(value), style: C.cardValue + (valueColor ? ";color:" + valueColor : "") }),
    sub ? el("div", { text: sub, style: C.muted + ";font-size:11px;margin-top:2px" }) : null,
  ]);
}

function table(headers, rows, renderRow) {
  if (!rows || rows.length === 0) return el("div", { text: "（暂无数据）", style: C.muted });
  const grid = el("table", { style: C.table + (headers.length > 4 ? ";min-width:" + (headers.length * 64) + "px" : "") }, [
    el("thead", {}, [el("tr", {}, headers.map(h => el("th", { scope: "col", text: h, style: C.th })))]),
    el("tbody", {}, rows.map((r, i) => el("tr", {}, renderRow(r, i)))),
  ]);
  return el("div", { role: "region", tabindex: "0", "aria-label": headers.join("、"), style: "overflow-x:auto;max-width:100%" }, [grid]);
}

// ── 控制台主体 ──────────────────────────────────────────────
let nextPanelId = 0;

// ── settingsScope 服务补齐 ──────────────────────────────────────────────
// 宿主 0.2.1-rc.2 的 web 客户端没有 settingsScope（0.1.6 设置页重构时移除），
// 而侧插件 client 声明 inject: ["slots", "settingsScope"]，缺了就一直 pending，
// web boot 直接判定启动失败。这里由主控台补一个等价实现：
// bind(namespace) → { getSnapshot, subscribe, set }，值存 localStorage，
// 快照 mode 标 "memory"（不接宿主设置通道），解码失败按 fail-open 处理。
var SETTINGS_SCOPE_PREFIX = "dxkjailbreak:settingsScope:";

function readScopeSection(storage, namespace) {
  if (!storage) return {};
  try {
    var raw = storage.getItem(SETTINGS_SCOPE_PREFIX + namespace);
    if (!raw) return {};
    var parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed;
  } catch (e) { return {}; }
}

function writeScopeSection(storage, namespace, section) {
  if (!storage) return;
  try {
    storage.setItem(SETTINGS_SCOPE_PREFIX + namespace, JSON.stringify(section));
  } catch (e) { /* 配额/隐私模式：内存值继续服务本页 */ }
}

function createSettingsScopeService(win) {
  var storage;
  try { storage = win && win.localStorage; } catch (e) { storage = undefined; }
  var listeners = {};
  function notify(namespace) {
    var bucket = listeners[namespace];
    if (!bucket) return;
    for (var i = 0; i < bucket.length; i++) { try { bucket[i](); } catch (e) { /* ignore */ } }
  }
  if (win && typeof win.addEventListener === "function") {
    win.addEventListener("storage", function (event) {
      if (!event || !event.key || event.key.indexOf(SETTINGS_SCOPE_PREFIX) !== 0) return;
      notify(event.key.slice(SETTINGS_SCOPE_PREFIX.length));
    });
  }
  return {
    bind: function (spec) {
      var namespace = (spec && spec.namespace) || "";
      var decode = spec && spec.decode;
      if (!listeners[namespace]) listeners[namespace] = [];
      var bucket = listeners[namespace];
      return {
        getSnapshot: function () {
          var section = readScopeSection(storage, namespace);
          var value;
          if (typeof decode === "function") {
            try { value = decode(section); } catch (e) { value = undefined; }
          } else value = section;
          return { status: "ready", value: value, writable: true, mode: "memory" };
        },
        subscribe: function (listener) {
          bucket.push(listener);
          return function () {
            var at = bucket.indexOf(listener);
            if (at >= 0) bucket.splice(at, 1);
          };
        },
        set: function (field, value) {
          var section = readScopeSection(storage, namespace);
          section[field] = value;
          writeScopeSection(storage, namespace, section);
          notify(namespace);
          return Promise.resolve();
        },
      };
    },
  };
}

/** 注册 settingsScope；测试桩（ctx 无 provide）直接跳过，已有提供者则不抢。 */
function provideSettingsScope(ctx) {
  if (!ctx || typeof ctx.provide !== "function") return;
  var win;
  try { win = typeof window !== "undefined" ? window : undefined; } catch (e) { win = undefined; }
  if (dxkHostService(ctx, "settingsScope") != null) return;
  try {
    ctx.provide("settingsScope", createSettingsScopeService(win));
  } catch (e2) { /* 别的插件先提供了：兄弟们绑它的实现 */ }
}

Object.assign(EN_MAP, {
  "简洁输入": "Compact composer", "发送": "Send", "停止": "Stop", "排队发送": "Queue", "引导": "Steer",
  "输入消息": "Message", "输入消息，Shift + Enter 换行": "Message · Shift + Enter for a new line",
  "选择模型": "Select model", "模型加载失败": "Could not load models", "模型切换失败": "Could not change model",
  "思考强度": "Reasoning effort", "默认强度": "Default effort", "选择工作区": "Choose workspace",
  "未能发送，请重试": "Could not send. Try again.", "草稿未能保存": "Could not save draft", "重试": "Retry",
  "移除附件": "Remove attachment", "附件": "Attachment", "附件尚未就绪": "Waiting for attachments",
  "草稿含引用或命令，已保留原内容。请在完整输入栏中编辑。": "This draft contains references or a command. It is preserved for editing in the full composer.",
  "输入栏未能显示": "The composer did not appear.",
  "正在检查输入栏…": "Checking the composer…",
  "输入栏仍未恢复，请重试或重新加载界面。": "The composer is still missing. Retry or reload the window.",
  "输入组件未能启动，请重试或重新加载界面。": "The composer could not start. Retry or reload the window.",
  "重新加载界面": "Reload window", "确认重载": "Confirm reload",
  "重载可能丢失未发送的草稿或中断当前任务。请先保存草稿，等任务完成。": "Reloading may discard unsent drafts or interrupt a task. Save drafts and wait for tasks to finish first.",
  "界面未能重载，请在任务结束后重启 DSH。": "The window could not reload. Restart DSH when tasks are complete.",
  "重新加载输入区": "Reload composer", "正在重新加载输入区…": "Reloading composer…",
  "外观": "Appearance", "DSH 外观": "DSH appearance", "显示风格": "Material",
  "默认": "Default", "液态玻璃": "Liquid glass", "磨砂": "Frosted",
  "沿用 DSH 主题": "Use the DSH theme",
  "通透表面与柔和高光": "Clear surfaces and soft highlights",
  "柔雾表面与低调质感": "Soft diffusion and muted surfaces",
  "文字颜色": "Text color", "跟随主题": "Use theme color",
  "深浅主题会自动微调所选颜色，保持文字可读。": "The selected color adapts to light and dark themes for readability.",
  "应用背景": "App background", "选择图片": "Choose image", "替换图片": "Replace image",
  "移除图片": "Remove image", "恢复默认外观": "Reset appearance",
  "支持 JPG、PNG、WebP，最大 16 MB。图片只保存在本机。": "JPG, PNG or WebP, up to 16 MB. The image stays on this device.",
  "系统已降低透明度或启用高对比度，暂不显示壁纸。": "Wallpaper is hidden while reduced transparency or high contrast is on.",
  "背景遮罩": "Background tint", "正在处理图片…": "Preparing image…",
  "图片格式或大小不受支持。": "Unsupported image type or size.",
  "无法读取这张图片，请换一张试试。": "Could not read this image. Try a different one.",
  "外观保存失败，请检查本地存储空间。": "Could not save appearance. Check local storage space.",
  "清除筛选": "Clear filter",
  "当前显示上次结果，刷新成功后才能删除。": "Showing previous results. Refresh before deleting.",
  "会话内容已更新，请核对后重新选择。": "This conversation changed. Review the refreshed list and select it again.",
  "未能读取界面设置，请重新读取。": "Could not load interface settings. Try again.",
  "重新读取": "Reload settings",
  "正在读取设置…": "Loading settings…",
  "设置已更新。": "Settings updated.",
  "保存失败，请重新读取设置后核对。": "Save failed. Reload settings to check the current values.",
  "撤销恢复": "Undo reset",
  "撤销移除": "Undo removal",
  "已恢复之前的外观。": "Previous appearance restored.",
  "外观已在另一处更新，请检查当前设置。": "Appearance changed elsewhere. Check the current settings.",
  "无法读取本机外观设置，本次未保存。": "Cannot read local appearance settings. Changes were not saved.",
  "删除": "Delete",
  "操作": "Actions",
  "界面": "Interface",
  "保存失败：": "Could not save: ",
  "检查失败：": "Check failed: ",
  "删除失败：": "Could not delete: ",
  "未知错误": "Unknown error",
  "会话管理": "Conversations",
  "回退备份已是精简状态，无需清理。": "No old backups to remove.",
  "宿主「新版本」按钮": "New version button",
  "输入条「回退」按钮": "Undo button in the composer",
  "屏蔽「新版本」按钮": "Hide new version button",
  "恢复显示「新版本」按钮": "Show new version button",
  "隐藏「回退」按钮": "Hide undo button",
  "恢复显示「回退」按钮": "Show undo button",
  "已屏蔽": "Hidden",
  "显示中": "Visible",
  "已隐藏": "Hidden",
  "待核对": "Unconfirmed",
  "隐藏左下角的升级入口和侧栏提示点。DSH 仍会检查更新。": "Hides the update shortcut and sidebar dot. DSH still checks for updates.",
  "在输入框旁显示撤回上一轮对话的快捷按钮。": "Show a shortcut next to the composer to undo the last turn.",
  "透明效果": "Transparency",
  "在 DSH 中允许透明效果": "Allow transparency in DSH",
  "系统已降低透明度。此选项只影响 DSH 的材质与壁纸。": "Reduced transparency is on. This option applies only to materials and wallpapers in DSH.",
  "青瓷": "Celadon",
  "纸纹": "Paper",
  "青绿色釉面，柔和边光": "Jade glaze with soft highlights",
  "细密纸纹，适合长时间阅读": "Fine paper grain for longer reading",
  "今天想聊点什么？": "What’s on your mind?",
  "渲染效果": "Rendering",
  "均衡": "Balanced",
  "轻量": "Lightweight",
  "轻量模式关闭实时折射、光斑和背景模糊。": "Lightweight mode turns off live refraction, pointer highlights and backdrop blur.",
  "十六进制色值": "Hex color",
  "自动": "Auto",
  "请输入六位十六进制色值，例如 #12665F。": "Enter a six-digit hex color such as #12665F.",
  "图片位置": "Image position",
  "居中": "Center",
  "靠上": "Top",
  "靠下": "Bottom",
  "靠左": "Left",
  "靠右": "Right",
  "正在保存…": "Saving…",
  "宿主没有确认此设置。": "DSH did not confirm this setting.",
  "删除会话 ": "Delete session ",
  "尚未收到操作确认，请先刷新列表核对结果。": "No confirmation received. Refresh the list before trying again.",
  "会话列表已变化，请重新选择。": "The list changed. Select the conversation again.",
  "确认清理": "Remove backups",
  "清理回退备份": "Clean up undo backups",
  "请更新并重启宿主插件后再清理备份。": "Update and restart the plugin before cleaning up backups.",
  "无法打开确认窗口，本次操作已取消。": "The confirmation dialog could not open. The operation was canceled.",
  "删除这条对话？": "Delete this conversation?",
  "清理失败：": "Cleanup failed: ",
  "会话服务返回了无效响应。": "Invalid reply from the conversation service.",
  "会话请求超时，请重试。": "The request timed out. Try again.",
  "回退上一轮": "Undo last turn",
  "在当前对话撤回最近一轮的提问和回答": "Remove the latest question and answer from this conversation.",
  "确认删除对话": "Confirm deletion",
  "回退": "Undo",
  "回退中…": "Undoing…",
  "在当前对话回退上一轮": "Undo the last turn in this conversation",
  "请先核对当前对话，避免重复回退。": "Review the current conversation before undoing again.",
  "已在当前对话回退上一轮，保留了输入框中的草稿和附件。": "Undid the last turn. Your current draft and attachments are unchanged.",
  "回退已保存，输入框暂不可用，未回填草稿。": "Undo saved. The composer was unavailable, so the draft could not be restored.",
});

const APPEARANCE_KEY = "dxkjailbreak:appearance";
const APPEARANCE_DEFAULTS = {material:"default",ink:"",image:"",tint:72,position:"center",eco:false,transparency:false};
// rc.2 mounts the scrollport directly. rc.5 exposes a hero frame slot even
// in an active chat, with a children anchor when a brand layer is mounted.
// Keep the same ownership path for CSS positioning and viewport recovery.
function dxkScrollSelector(panel) {
  const frame = panel + ' > [data-slot="conversation.hero.frame"]';
  return ':is(' + panel + ', ' + frame + ', ' + frame +
    ' [data-slot-children="conversation.hero.frame"]) > [data-conversation-scroll]';
}

const APPEARANCE_STYLES = `
  /* Stay in DSH's own scrollport. Its overlay and replacement composers own their layout. */
  body ${dxkScrollSelector("[data-conversation-content][data-content-phase]")} > [data-composer-seat]:has([data-composer-card]) {
    visibility:visible!important;
    --dsh-composer-text-max-height:clamp(64px,calc(var(--dsh-conversation-viewport-height,100dvh) - 166px),336px);
  }
  body ${dxkScrollSelector("[data-conversation-content][data-content-phase]")}:not(:has([data-conversation-composer-overlay])) > [data-composer-seat]:has([data-composer-card]) {
    position:sticky;bottom:0;margin-block-start:auto;flex:none;min-width:0;
  }
  body ${dxkScrollSelector("[data-conversation-content]:is([data-content-phase=hero],[data-content-phase=settling])")}:has(> [data-composer-seat] [data-composer-card]) {
    justify-content:flex-start;
  }
  body ${dxkScrollSelector("[data-conversation-content]:is([data-content-phase=hero],[data-content-phase=settling])")} > [data-composer-seat]:has([data-composer-card]) {
    z-index:7;
  }
  body [data-conversation-content][data-content-phase=hero] [data-composer-seat] [class*="_composerHero"] {
    padding-bottom:4px;
  }
  /* DSH centers the full welcome stack, including 32px of bottom padding.
     The pinned input keeps 4px. Restore the other 28px in the centering
     calculation without moving the workspace row or the input. */
  body ${dxkScrollSelector("[data-conversation-content][data-content-phase=hero]")} > [data-composer-seat] [class*="_composerHero"] > :first-child:has([class*="_headline"]) {
    --dxk-hero-gap:max(0px,calc(var(--dsh-conversation-viewport-height,0px) - var(--dsh-composer-height,0px)));
    position:relative;
    bottom:min(var(--dxk-hero-gap),calc((var(--dxk-hero-gap) + 28px) / 2));
  }
  /* A tall welcome section or input dock can itself exceed a small window. */
  body [data-content-phase=hero] [data-composer-seat] [class*="_composerStack"] > :last-child:has([data-composer-card]) {
    position:sticky;bottom:0;
  }
  /* A streaming transcript changes height on every turn. Keep the mounted
     editor relative to the chat panel, outside the scrollable message flow.
     DSH's own seat observer also measures attachments and the pending queue. */
  body ${dxkScrollSelector("[data-conversation-content][data-content-phase=active]")}:not(:has([data-conversation-composer-overlay])) > [data-composer-seat]:has([data-composer-card]):not(:has([data-chain-overlay-fallback][style*="none"])) {
    position:absolute;inset:auto calc(var(--dsh-scrollbar-width,12px) + 2px) 0 0;
    margin:0;z-index:7;min-width:0;
  }
  body ${dxkScrollSelector("[data-conversation-content][data-content-phase=active]")}:not(:has([data-conversation-composer-overlay])) > [data-composer-seat]:has([data-trigger-menu]) { z-index:9 }
  body ${dxkScrollSelector("[data-conversation-content][data-content-phase=active]")}:not(:has([data-conversation-composer-overlay])):has(> [data-composer-seat] [data-composer-card]):not(:has(> [data-composer-seat] [data-chain-overlay-fallback][style*="none"]))::after {
    content:"";display:block;flex:0 0 var(--dsh-composer-height,136px);pointer-events:none;overflow-anchor:none;
  }
  /* Recover a real but clipped editor. The spacer belongs to the absolute
     layout only. In sticky mode the seat itself reserves exactly that space. */
  body ${dxkScrollSelector("[data-content-phase=active]")}[data-dxk-dock-repair]:not(:has([data-conversation-composer-overlay])) {
    &:not(:has(> [data-composer-seat] [data-chain-overlay-fallback][style*="none"])) {
      &::after { display:none!important }
      & > [data-composer-seat]:has([data-composer-card]) {
        position:sticky!important;inset:auto 0 0!important;margin-block-start:auto!important;
        display:flex!important;opacity:1!important;visibility:visible!important;
        transform:none!important;translate:none!important;max-height:none!important;
      }
      & > [data-composer-seat] [data-composer-card] {
        opacity:1!important;visibility:visible!important;display:flex!important;
      }
    }
  }
  /* Keep native pointer capture, width persistence and wheel forwarding. */
  body [data-conversation-content] > [data-width-handle] {
    top:auto;bottom:6px;height:min(84px,30%);z-index:8;
    /* DSH reserves 176px beside a 640px minimum column. No drag range below that. */
    width:clamp(0px,calc(100% - 816px),10px);
  }
  body [data-conversation-content]:not(:has(
    > [data-conversation-scroll] > [data-composer-seat] [data-composer-card],
    > [data-slot="conversation.hero.frame"] [data-conversation-scroll] > [data-composer-seat] [data-composer-card]
  )) > [data-width-handle] {
    display:none;
  }
  @supports (anchor-scope: --dxk-input-card) and (top:anchor(top)) {
    body [data-conversation-content] { anchor-scope:--dxk-input-card }
    body ${dxkScrollSelector("[data-conversation-content]")} > [data-composer-seat] [data-composer-card] {
      anchor-name:--dxk-input-card;
    }
    body [data-conversation-content] > [data-width-handle] {
      position-anchor:--dxk-input-card;top:anchor(top);bottom:anchor(bottom);
      height:auto;position-visibility:anchors-visible;
    }
    body [data-conversation-content] > [data-width-handle=left] { right:calc(anchor(left) + 2px) }
    body [data-conversation-content] > [data-width-handle=right] { left:calc(anchor(right) + 2px) }
  }
  /* Keep the input material stable during pane transitions.
     Suspend expensive filters only on the rails and transcript. */
  @media (prefers-reduced-motion:no-preference) {
    body[data-dxk-material] [class*="_frame"][data-animating]:not([data-dragging]),
    body[data-dxk-material] [class*="_frame"][data-animating]:not([data-dragging]) > [class*="_handle"] {
      transition-duration:145ms;
    }
  }
  body[data-dxk-material] [class*="_frame"]:is([data-animating],[data-dragging]) :is(
    [data-terminal],[data-disclosure-header],[data-process-activity],[data-step-process-body],
    [class*="_tableScroll_"],[class*="_sidebarCol"],[class*="_rightbarCol"],[class*="_bottomRow"]) {
    backdrop-filter:none!important;
  }
  body [class*="_frame"]:is([data-animating],[data-dragging]) [data-width-handle]:not([data-dragging]) {display:none}
  body > .dxk-input-feedback {
    position:fixed;z-index:1400;inset-inline-start:50%;bottom:clamp(32px,12vh,126px);
    transform:translateX(-50%);box-sizing:border-box;max-width:min(440px,calc(100vw - 28px));
    padding:9px 16px;font:13px/1.5 system-ui;color:var(--dsw-alias-label-primary,CanvasText);
    background:var(--dsw-alias-bg-base,Canvas);border:1px solid light-dark(#0002,#fff3);
    box-shadow:0 6px 22px #0002;border-radius:16px;overflow-wrap:anywhere;
  }
  body > .dxk-input-feedback { pointer-events:none }
  .dxk-compact-wrap {
    display:flex;justify-content:center;min-width:0;padding:0 var(--dsh-composer-side-clearance,16px) 5px;
  }
  [data-dxk-compact] {
    box-sizing:border-box;position:relative;isolation:isolate;display:flex;flex-direction:column;gap:8px;
    width:100%;min-width:0;max-width:var(--dsh-composer-card-max-width,860px);padding:12px;
    color:var(--dsw-alias-label-primary,CanvasText);background:var(--dsw-specific-input-major,Canvas);
    border-radius:var(--dsw-radius-panel,18px);box-shadow:inset 0 0 0 1px #8886;
  }
  [data-dxk-compact] textarea {
    box-sizing:border-box;display:block;resize:none;width:100%;min-width:0;field-sizing:content;
    min-height:3em;max-height:min(25dvh,186px);padding:2px 4px;
    background:transparent;color:inherit;border:0;font:inherit;font-size:var(--dsh-content-font-size,14px);
    line-height:1.5;outline:none;overflow:auto;
  }
  [data-dxk-compact]:focus-within {outline:1px solid var(--dxk-mark,Highlight);outline-offset:-1px}
  [data-dxk-compact] [role=status] {font-size:12px;overflow-wrap:anywhere;max-height:4.5em;overflow:auto}
  .dxk-compact-row {display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0}
  .dxk-compact-row > span {margin-inline-end:auto;font-size:12px;opacity:.8}
  [data-dxk-compact] :is(button,select) {
    min-height:32px;min-width:0;max-width:100%;text-overflow:ellipsis;white-space:nowrap;overflow:hidden;
    font:inherit;font-size:13px;color:inherit;border:1px solid #8885;border-radius:10px;
    padding:4px 9px;background:light-dark(#17192609,#fff1);cursor:pointer;
  }
  .dxk-compact-row select {max-width:min(100%,15em)}
  .dxk-compact-row option {background:Canvas;color:CanvasText}
  [data-dxk-compact] :is(button,select):disabled {opacity:.55;cursor:default}
  [data-dxk-compact] :is(button,select):enabled:hover {background-color:light-dark(#18193117,#fff2)}
  [data-dxk-compact] button.dxk-compact-send:enabled {background:light-dark(#23252c,#f4f5fa);color:light-dark(white,#14151b)}
  /* Keep toolbar metrics independent of Windows' native select insets. */
  [data-dxk-compact] { container:dxk-input / inline-size }
  .dxk-compact-tools { justify-content:flex-end;gap:7px }
  .dxk-compact-tools > span { line-height:20px;white-space:nowrap }
  .dxk-compact-tools > button:has(+ select) { flex-basis:100% }
  [data-dxk-compact] .dxk-compact-tools > :is(button,select) {
    box-sizing:border-box;height:34px;line-height:20px;font-size:13px;
    font-family:inherit;font-weight:500;letter-spacing:normal;
    padding:0 12px;align-items:center;text-align:center;border-radius:11px;
  }
  [data-dxk-compact] .dxk-compact-tools > button { display:inline-flex;justify-content:center;flex-shrink:0 }
  [data-dxk-compact] .dxk-compact-tools select { text-align-last:center }
  .dxk-compact-tools select.dxk-compact-model { max-width:min(100%,21em) }
  .dxk-compact-tools select.dxk-compact-effort { max-width:min(100%,10em) }
  [data-dxk-compact] .dxk-compact-tools > :is(select,button):focus-visible {
    outline:2px solid var(--dxk-mark,Highlight);outline-offset:2px;
  }
  @container dxk-input (max-width:640px) {
    .dxk-compact-tools > span { display:none }
    .dxk-compact-tools select.dxk-compact-model { flex:1 1 8em;max-width:none }
    .dxk-compact-tools select.dxk-compact-effort { max-width:8em }
  }
  @container dxk-input (max-width:415px) {
    .dxk-compact-tools select.dxk-compact-model { flex-basis:calc(100% - 8em - 7px) }
    .dxk-compact-tools select.dxk-compact-model:only-of-type { flex-basis:100% }
  }
  /* A layout row under the scrollport, never a floating button over a message. */
  [data-conversation-content] > .dxk-input-recovery {
    flex:0 0 auto;align-self:center;position:relative;z-index:10;box-sizing:border-box;
    width:min(calc(100% - 24px),var(--dsh-composer-card-max-width,780px));
    max-height:45%;overflow:auto;display:flex;align-items:center;flex-wrap:wrap;
    gap:8px;margin:6px 0 10px;padding:9px 12px;
    color:var(--dsw-alias-label-primary,CanvasText);background:var(--dsw-alias-bg-base,Canvas);
    border:1px solid light-dark(#14141824,#ffffff28);border-radius:16px;
    font:13px/1.5 system-ui;pointer-events:auto;-webkit-app-region:no-drag;
  }
  .dxk-input-recovery [role=status] { flex:1 1 174px;min-width:0;overflow-wrap:anywhere }
  .dxk-input-recovery button {
    flex:none;min-height:34px;pointer-events:auto;-webkit-app-region:no-drag;touch-action:manipulation;
    border-radius:11px;padding:6px 12px;font:inherit;color:inherit;cursor:pointer;
    border:1px solid light-dark(#1112,#fff3);background:light-dark(#1618240a,#ffffff0c);
  }
  .dxk-input-recovery .dxk-reload-input {font-weight:600;background:light-dark(#16182410,#ffffff18)}
  .dxk-input-recovery button[hidden] {display:none!important}
  .dxk-input-recovery button:enabled:hover {background:light-dark(#16182419,#ffffff24)}
  .dxk-input-recovery button:focus-visible {outline:2px solid var(--dxk-mark,Highlight);outline-offset:2px}
  .dxk-input-recovery button:disabled {cursor:progress;opacity:.7}
  body .dxk-rewind-trigger { white-space:nowrap;min-width:58px }
  body [data-menu-material] [class*="_compactList_"] [data-dxk-menu] {
    min-height:24px!important;gap:5px!important;padding:2px 6px!important;font-size:11px!important;line-height:17px!important;
  }
  body [data-menu-material] [class*="_denseList_"] [data-dxk-menu] { min-height:30px!important;padding-block:4px!important }
  body [data-menu-material] [data-dxk-menu] svg { flex:none }
  body [data-menu-material] [data-dxk-menu] span { overflow:hidden;text-overflow:ellipsis;white-space:nowrap }

/* DSH sets both the root color-scheme and the palette on body. Keep image data local to the canvas. */
  @property --dxk-wallpaper { syntax:"*";inherits:false }
  @property --dxk-wallpaper-tint { syntax:"<percentage>";inherits:false;initial-value:0% }
  body:is([data-dxk-material],[data-dxk-wallpaper]) {
    --dxk-base:var(--dsw-alias-bg-base,Canvas);
    --dxk-light:light-dark(#ffffffbd,#ffffff11);
    --dxk-shade:light-dark(#0000000f,#00000030);
    background-color:var(--dxk-base);
    background-position:center;
    background-size:cover;
    background-repeat:no-repeat;
  }
  /* Silver folds. Keep the reading column quiet and place caustics near the rails. */
  body[data-dxk-material="glass"]:not([data-dxk-wallpaper]) {
    --dxk-silk:light-dark(#080d1819,#f0f4ff16);
    --dxk-cut:light-dark(#161c2933,#00000073);
    --dxk-beam:light-dark(#ffffffef,#f2f5ff43);
    background-image:
      url("data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 1440 1000%22 preserveAspectRatio=%22none%22%3E%3Cdefs%3E%3ClinearGradient id=%22shine%22 x1=%220%22 y1=%220.9%22 x2=%221%22 y2=%220.2%22%3E%3Cstop stop-color=%22%23fff%22 stop-opacity=%220.35%22/%3E%3Cstop offset=%22.28%22 stop-color=%22%23aaa%22 stop-opacity=%220%22/%3E%3Cstop offset=%22.47%22 stop-color=%22%23fff%22 stop-opacity=%22.35%22/%3E%3Cstop offset=%22.67%22 stop-color=%22%23a7a9ad%22 stop-opacity=%220%22/%3E%3Cstop offset=%22.84%22 stop-color=%22%23fff%22 stop-opacity=%22.65%22/%3E%3Cstop offset=%221%22 stop-color=%22%23fff%22 stop-opacity=%22.05%22/%3E%3C/linearGradient%3E%3ClinearGradient id=%22bend%22 x1=%220%22 x2=%22.44%22 y1=%220%22 y2=%22.83%22%3E%3Cstop stop-color=%22%2311141a%22 stop-opacity=%22.34%22/%3E%3Cstop offset=%22.64%22 stop-color=%22%23dfe3e8%22 stop-opacity=%220%22/%3E%3Cstop offset=%22.78%22 stop-color=%22%23eee%22 stop-opacity=%22.06%22/%3E%3Cstop offset=%22.94%22 stop-color=%22%23090a0f%22 stop-opacity=%22.09%22/%3E%3Cstop offset=%221%22 stop-color=%22%23a9abb4%22 stop-opacity=%22.23%22/%3E%3C/linearGradient%3E%3ClinearGradient id=%22veil%22 x1=%22.13%22 x2=%22.45%22 y1=%22.28%22 y2=%22.91%22%3E%3Cstop stop-color=%22%23c2c4cb%22 stop-opacity=%22.24%22/%3E%3Cstop offset=%22.41%22 stop-color=%22%2393949a%22 stop-opacity=%22.13%22/%3E%3Cstop offset=%22.55%22 stop-color=%22%23fff%22 stop-opacity=%220%22/%3E%3Cstop offset=%221%22 stop-color=%22%230c0e11%22 stop-opacity=%22.12%22/%3E%3C/linearGradient%3E%3C/defs%3E%3Cpath d=%22M-40 901C378 890 569 495 1040 473S1360 208 1530 147V-40H-40Z%22 fill=%22url(%23bend)%22 stroke=%22url(%23shine)%22 stroke-width=%221.6%22/%3E%3Cpath d=%22M-40 921C450 910 574 498 1040 473S1400 330 1530 267V1100H-40Z%22 fill=%22url(%23veil)%22 stroke=%22url(%23shine)%22 stroke-width=%221.5%22/%3E%3Cpath d=%22M-20 988C520 888 602 498 1040 473S1436 287 1550 235%22 fill=%22none%22 stroke=%22url(%23shine)%22 stroke-width=%220.9%22 opacity=%22.48%22/%3E%3C/svg%3E"),
      radial-gradient(ellipse 101% 103% at 110% 138%,transparent 57%,var(--dxk-cut) 62%,var(--dxk-beam) 62.25%,var(--dxk-silk) 63%,transparent 68%),
      radial-gradient(ellipse 100% 87% at 93% 141%,var(--dxk-cut) 47%,var(--dxk-silk) 64%,var(--dxk-beam) 68%,transparent 68.3%),
      radial-gradient(ellipse 102% 132% at -30% -80%,transparent 64%,var(--dxk-silk) 77%,var(--dxk-cut) 80%,var(--dxk-beam) 80.18%,var(--dxk-silk) 81%,transparent 87%),
      radial-gradient(ellipse 80% 105% at -10% -50%,var(--dxk-cut) 37%,var(--dxk-silk) 69%,var(--dxk-beam) 71%,transparent 71.3%),
      linear-gradient(123deg,light-dark(#d5d7db,#343539),transparent 43%,light-dark(#ecebea,#222225) 85%,light-dark(#ced0d4,#46474a));
  }
  body[data-dxk-material="frosted"]:not([data-dxk-wallpaper]) {
    background-image:
      radial-gradient(ellipse 58% 98% at 2% 3%,light-dark(#d2d3d6,#494a4d),transparent 78%),
      radial-gradient(ellipse 76% 78% at 100% 108%,light-dark(#d8d5d2,#403d3a),transparent 80%),
      linear-gradient(135deg,light-dark(#ededed,#161619),light-dark(#fafafa,#1c1c1e));
  }
  body[data-dxk-material=paper] {--dxk-paper-grain:url("data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%22112%22%20height=%22112%22%20fill=%22none%22%3E%3Cpath%20d=%22M72%2045l4%200M40%2080l6%20-1M102%2074l3%201M90%2054l3%201M21%2088l4%20-1M45%2069l4%201M16%2077l4%200M91%2060l2%20-1M49%2042l4%200M31%2048l8%201M13%2084l5%200M105%200l5%20-1M24%2034l4%20-1M92%2052l5%20-1M6%2035l7%201M61%2031l5%201M20%2045l8%201M87%2082l2%201M31%2087l4%201M8%2062l1%201M98%2050l6%20-1M65%2035l4%20-1M92%2097l6%20-1M33%2015l7%200M105%200l4%201M74%2061l5%200M32%20111l5%200M13%20101l3%200M25%2027l8%200M57%2070l5%20-1M48%2043l6%20-1M33%20103l6%20-1M0%2081l2%200M47%2084l7%201M39%2098l2%201M59%2075l3%201M77%2058l4%200M76%2056l7%20-1M47%2088l3%200M4%2081l6%201M107%20107l7%200M13%2020l2%201M35%2068l2%20-1M17%205l3%201M31%2059l2%20-1M21%2074l8%201M100%2026l5%200M28%2062l8%20-1M51%2085l1%20-1M3%2096l7%201M88%2072l5%200M50%2028l8%20-1M0%2018l1%20-1M97%2026l4%20-1M91%2010l1%20-1M100%2073l7%20-1M40%2045l4%200M15%2097l8%200M95%2038l5%201M14%205l5%201M76%2026l6%201M51%2022l8%20-1M0%2056l8%201M34%2090l5%20-1M54%2083l5%201M49%20107l3%20-1M33%2044l5%200M21%2080l2%200M68%2069l2%200M32%20107l2%200M28%2014l6%200M20%2042l4%20-1M107%2068l2%200M61%2079l8%201M50%2058l2%200M49%2060l6%200M31%2056l1%201M61%2082l1%20-1M93%20106l1%201M94%2079l3%201M74%2099l4%20-1M16%20104l8%201M93%2070l6%200M63%2046l2%201M79%2021l7%200M17%2083l8%200M53%207l1%201M49%2070l6%20-1M47%2011l3%200M107%2086l3%200M31%2088l8%201M65%2046l8%200M70%2033l6%200M80%2051l7%20-1M110%2052l2%201M26%2022l6%200M35%2022l6%20-1M67%2027l5%200M20%20101l2%200M63%2022l3%200M103%2027l1%201M102%2032l4%201M45%2021l2%200M109%2073l5%200M99%2044l1%200M35%2019l1%20-1M100%2011l4%200M37%2058l6%200M14%2026l6%201M39%2082l4%201M83%2025l6%20-1M101%202l2%20-1M20%2061l6%20-1M100%2073l7%201M65%2039l4%200M96%2027l7%201M89%2055l4%200M33%2088l3%201M108%2026l2%200M47%20101l4%200M18%2042l5%200M28%20109l5%201M76%2081l8%200M20%2036l8%200M100%2055l1%20-1M73%2061l5%201M85%2055l5%20-1M79%2074l4%20-1M73%2089l1%20-1M85%2040l8%201M49%2036l1%20-1M7%2023l6%20-1M4%2090l3%201M81%2040l4%201M92%2096l7%20-1M67%2066l3%20-1M71%2041l3%200M55%2094l3%201M17%2044l2%201M38%2056l4%20-1M24%2049l8%201M35%2071l7%20-1M6%2044l8%201M100%2015l7%20-1M33%2099l2%20-1%22%20stroke=%22%2357513c%22%20stroke-opacity=%22.049%22%20stroke-width=%22.7%22/%3E%3Cpath%20d=%22M111%20107l3%200M81%2016l4%201M34%20107l6%20-1M73%2047l7%20-1M30%2088l2%200M48%203l1%201M87%2051l6%200M1%2094l3%20-1M78%2019l2%200M13%2082l6%200M31%2081l2%20-1M86%2038l5%200M66%20109l7%20-1M62%2047l2%20-1M11%2055l4%200M47%2086l2%20-1M106%2029l8%201M39%2020l7%200M86%2052l7%200M20%205l4%201M40%2059l7%200M67%202l7%201M62%2016l7%200M25%20104l4%20-1M4%20109l2%201M49%2058l4%200M12%208l7%201M85%207l2%20-1M83%2080l5%20-1M107%2074l3%200M46%2029l5%201M104%2060l3%20-1M7%2024l6%201M48%2049l4%201M82%2043l6%200M72%2089l5%200M60%2018l8%200M65%2014l5%200M94%2010l8%200M71%2060l4%201M67%20102l6%20-1M67%20106l3%20-1M34%2041l1%200M100%2098l2%20-1M82%2086l3%201M63%2078l5%20-1M19%2070l4%20-1M78%2068l6%20-1M109%2018l8%200M1%20108l6%201M80%20108l5%200M89%2095l2%201M4%2038l1%20-1M34%2068l3%200M96%2028l6%200M80%2089l3%200M45%2039l2%201M102%2096l2%20-1M65%2035l2%201M27%2059l5%201M55%20111l5%20-1M50%20111l2%201M57%2022l3%201M23%2079l8%20-1M58%2054l8%201M7%2092l5%200M19%2013l6%200M107%2024l5%20-1M60%2083l3%200M68%2033l6%201M69%2048l6%200M55%205l4%201M90%200l2%200M64%2042l7%200M31%20104l8%200M65%2024l8%200M92%2013l5%200M2%2093l3%200M94%2065l7%200M85%2030l1%201M84%2080l4%20-1M54%2093l8%20-1M59%2057l7%200M49%2093l4%200M8%2064l6%200M18%207l5%201M93%2016l8%20-1M87%2029l3%200M29%2099l8%201M30%2030l7%20-1M77%2080l2%201M100%20105l8%20-1M33%201l7%200M27%20109l3%201M11%2086l2%20-1M41%2037l5%201M41%2046l1%200M26%20111l3%20-1M77%2039l6%20-1M100%2061l2%20-1M48%2050l2%200M43%2076l7%20-1M54%2069l6%201M103%20111l1%201M103%2099l7%20-1M86%20102l6%200M14%202l3%20-1M86%2073l1%200M81%20104l7%20-1M39%2054l7%200M10%20104l3%20-1M26%2010l8%201M100%2019l1%201M47%2050l8%20-1M35%2079l1%201M48%2022l2%201M17%2034l4%201M82%20109l5%200M55%2079l1%200M27%2067l2%20-1M15%2036l7%201M51%2063l4%200M86%202l1%200M98%2058l5%200M30%2027l2%201M62%2016l3%200M49%2059l2%200M99%2075l4%20-1M25%2047l7%201M101%2041l5%20-1M43%2066l3%200M85%2094l8%20-1M26%2085l7%20-1M31%2053l6%200M20%2028l5%201M58%2044l1%200M38%2071l1%20-1M38%2097l3%200M12%2088l1%20-1M44%2094l6%200M97%2083l5%201M57%2024l1%201M81%2013l5%201M74%2021l3%20-1M80%2065l1%20-1%22%20stroke=%22%23ffffff%22%20stroke-opacity=%22.095%22%20stroke-width=%22.7%22/%3E%3C/svg%3E")}
  body[data-dxk-wallpaper] {
    background-position:var(--dxk-wallpaper-position,center);
    --dxk-wash:color-mix(in srgb,var(--dxk-base) var(--dxk-wallpaper-tint),transparent);
    background-image:linear-gradient(var(--dxk-wash),var(--dxk-wash)),var(--dxk-wallpaper);
  }
  body[data-dxk-material] {
    --dxk-face:light-dark(#ffffff52,#25252954);
    --dxk-field:light-dark(#ffffff21,#08080c15);
    --dxk-raised:light-dark(#f9fafb99,#19191d9e);
    --dxk-glint:linear-gradient(138deg,light-dark(#fff6,#ffffff0c),transparent 33%,transparent 72%,light-dark(#fff3,#ffffff05));
    --dxk-edge:inset 0 1px 0 light-dark(#fffffff2,#ffffff25),inset 0 0 0 1px light-dark(#ffffff73,#ffffff08);
    --dxk-depth:0 12px 32px -12px light-dark(#10142633,#0008),0 2px 5px #0000000d;
    --dxk-lens:blur(8px) saturate(155%);
    --dxk-modal-lens:blur(21px) saturate(155%);
    --dxk-round:26px;
    --dxk-inlay:light-dark(#ffffff64,#ffffff0b);
    --dxk-hair:light-dark(#10101818,#ffffff21);
    --dxk-key:light-dark(#ffffff75,#ffffff12);
    --dxk-key-down:light-dark(#ffffffd6,#ffffff22);
    --dxk-key-edge:inset 0 1px 0 light-dark(white,#ffffff46),inset 0 -1px .8px light-dark(#ffffffab,#ffffff17),
      inset 1px 0 1px #ffffff21,inset -1px 0 1px #ffffff19,0 1px 2px #00000013,0 4px 9px -6px #0004;
    --dxk-shine:linear-gradient(152deg,light-dark(#ffffff82,#ffffff14),transparent 35% 80%,#ffffff0d);
    --dxk-speckle:linear-gradient(transparent,transparent);
    --dsw-specific-menu:color-mix(in srgb,var(--dxk-base) 85%,transparent);
    --dsw-menu-surface-fill:var(--dsw-specific-menu);
    --dsw-menu-backdrop-filter:var(--dxk-modal-lens);
    --dsw-alias-settings-card-fill:var(--dxk-inlay);
    --dsw-alias-settings-card-stroke:var(--dxk-hair);
    --dsw-specific-sidebar-nav-item-active:var(--dxk-key-down);
    --dsw-specific-sidebar-nav-item-hover:light-dark(#14141a0c,#ffffff10);
    --dsw-specific-bubble:light-dark(#ffffffa6,#ffffff13);
    --dsw-alias-button-floating-fill:var(--dxk-raised);
    --dxk-spring:cubic-bezier(.22,1.48,.36,1);
  }
  body[data-dxk-material="frosted"] {
    --dxk-face:light-dark(#f8f8f89c,#2424269e);
    --dxk-field:light-dark(#ffffff45,#0b0b0e36);
    --dxk-raised:light-dark(#f5f5f6df,#212123de);
    --dxk-lens:blur(26px) saturate(112%);
    --dxk-modal-lens:blur(36px) saturate(112%);
    --dxk-edge:inset 0 0 0 1px light-dark(#ffffff77,#ffffff0f),inset 0 1px 0 light-dark(#fff8,#ffffff0e);
    --dxk-glint:linear-gradient(155deg,light-dark(#ffffff45,#ffffff04),transparent 75%);
    --dxk-depth:0 7px 22px -7px light-dark(#20212729,#0006);
    --dxk-round:22px;
    --dxk-inlay:light-dark(#fff8,#ffffff0a);
    --dxk-key:light-dark(#ffffff9c,#ffffff13);
    --dxk-key-down:light-dark(#ffffffe6,#ffffff22);
    --dxk-key-edge:inset 0 0 0 1px light-dark(#00000008,#ffffff0b),0 2px 6px #0000000c;
    --dxk-shine:linear-gradient(transparent,transparent);
    --dxk-speckle:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='128' height='128'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.84' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Cpath fill='%23fff' opacity='.088' filter='url(%23n)' d='M0 0h128v128H0z'/%3E%3C/svg%3E");
    --dxk-spring:cubic-bezier(.16,1,.3,1);
  }
  body[data-dxk-material]:not([data-dxk-wallpaper]) { --dxk-column-lens:none }
  body[data-dxk-material][data-dxk-wallpaper] { --dxk-field:light-dark(#ffffff24,#00000022) }
  /* Match the shell's CSS module suffixes, and the semantic hooks inside ConversationRoot. */
  body:is([data-dxk-material],[data-dxk-wallpaper]) [class*="_frame"]:has(> [class*="_centerCol"]),
  body:is([data-dxk-material],[data-dxk-wallpaper]) [class*="_sidebarCol"] > [class*="_root"],
  body:is([data-dxk-material],[data-dxk-wallpaper]) [class*="_centerCol"] [data-phase]:has(> [data-conversation-content]),
  body:is([data-dxk-material],[data-dxk-wallpaper]) [class*="_centerCol"] [class*="_tabHost_"]:has([data-conversation-content]) {
    background:transparent;
  }
  body:is([data-dxk-material],[data-dxk-wallpaper]) [class*="_frame"] > [class*="_centerCol"] {
    background:var(--dxk-field,transparent);
  }
  body:is([data-dxk-material],[data-dxk-wallpaper]) [class*="_frame"] > :is([class*="_sidebarCol"],[class*="_rightbarCol"],[class*="_bottomRow"]) {
    background:var(--dxk-glint,linear-gradient(transparent,transparent)),var(--dxk-face,transparent);
    backdrop-filter:var(--dxk-column-lens,var(--dxk-lens,none));
    box-shadow:var(--dxk-edge,none);
  }
  body[data-dxk-material] [class*="_frame"]:has(> [class*="_centerCol"])::before {
    background:color-mix(in srgb,var(--dxk-base) 38%,transparent);
  }
  body[data-dxk-material] [class*="_sidebarCol"] {
    --dsw-specific-sidebar-fill:color-mix(in srgb,var(--dxk-base) 64%,transparent);
  }
  body[data-dxk-material] [data-phase] > [class$="_header"],
  body[data-dxk-material] [data-phase] > [class*="_header "]:not([class*="_headerBlank"]) {
    background:linear-gradient(180deg,var(--dxk-inlay),transparent);
  }
  body[data-dxk-material] [data-conversation-content] [data-composer-seat] {
    background:transparent;
  }
  body[data-dxk-material] [data-content-phase="active"] [data-composer-seat] {
    background:linear-gradient(180deg,transparent,color-mix(in srgb,var(--dxk-base) 30%,transparent) 95%);
  }
  /* Layer hierarchy: rails, floating glass, controls, then flat reading surfaces. */
  body[data-dxk-material] [class*="_frame"] > :is([class*="_sidebarCol"],[class*="_rightbarCol"],[class*="_bottomRow"]) {
    background:var(--dxk-speckle),var(--dxk-glint),var(--dxk-face);
    box-shadow:inset -1px 0 light-dark(#ffffff88,#ffffff0c);
    border-color:var(--dxk-hair);
  }
  body[data-dxk-material] [class*="_rightbarCol"] [data-dockkit-pane] {
    background-color:color-mix(in srgb,var(--dxk-base) 40%,transparent);
  }
  body[data-dxk-material] [data-conversation-content] [class$="_userStack"] [class$="_bubble"] {
    box-shadow:inset 0 1px light-dark(#fff9,#ffffff0f);
    border-radius:19px;
  }
  body[data-dxk-material] :is([data-shortcut-modal="settings"],[role="dialog"][class*="_dialog_"],.dxkjailbreak-console .dxk-history) {
    background:var(--dxk-speckle),var(--dxk-glint),var(--dxk-raised);
    backdrop-filter:var(--dxk-modal-lens);
    border-radius:var(--dxk-round);
    box-shadow:var(--dxk-edge),0 0 0 1px #0000000d,0 26px 84px -24px #0006,0 6px 22px -8px #0002;
  }
  body[data-dxk-material] [data-composer-card] {
    isolation:isolate;
    background:transparent;
    border-radius:var(--dxk-round);
    box-shadow:var(--dxk-depth);
  }
  body[data-dxk-material] [data-composer-card]::before {
    content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;z-index:-1;
    backdrop-filter:var(--dxk-lens);
    background:var(--dxk-speckle),var(--dxk-glint),var(--dxk-face);
    box-shadow:var(--dxk-edge);
  }
  body[data-dxk-material="glass"] [data-composer-card]::before {
    box-shadow:inset 0 2px 4px #fff2,inset 1px 0 3px #ffffff18,inset 0 -3px 7px #ffffff14,
      inset 0 -1px 1px #0001,0 0 0 .5px #00000010;
  }
  body[data-dxk-material="glass"]:has(> [data-dxk-optics]) [data-composer-card]::before {
    backdrop-filter:blur(4.5px) saturate(155%) url("#dxk-refraction");
  }
  body[data-dxk-material="glass"]:has(> [data-dxk-optics]) [data-shortcut-modal="settings"] {
    backdrop-filter:blur(18px) saturate(145%) url("#dxk-window-refraction");
  }
  body[data-dxk-material] [data-composer-card]:focus-within {
    box-shadow:var(--dxk-depth),0 0 0 1.5px light-dark(#1c29394a,#ffffff45);
  }
  body[data-dxk-material="glass"] [data-shortcut-modal="settings"]::before,
  body[data-dxk-material="glass"] [data-composer-card]:not([class*="_cardWorkspaceTrigger"])::after {
    content:"";pointer-events:none;position:absolute;inset:0;z-index:1;border-radius:inherit;
    padding:1px;
    background:
      radial-gradient(ellipse 24% 90% at 20% 0%,#fffffff0,transparent),
      radial-gradient(ellipse 31% 70% at 80% 100%,#ffffffbf,transparent),
      linear-gradient(125deg,#ffffffb3,transparent 24%,#ffffff4a 52%,transparent 70%,#ffffff85);
    background-size:145% 100%;background-position:39% 50%;
    mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);
    mask-composite:exclude;
  }
  body[data-dxk-material] [role="presentation"] > [class$="_mask"]:has(+ [data-shortcut-modal="settings"]) {
    background:light-dark(#15161b26,#05050750);
    backdrop-filter:none;
  }
  body[data-dxk-material] [data-shortcut-modal="settings"] > nav {
    background:light-dark(#ffffff24,#00000012);
    box-shadow:inset -1px 0 var(--dxk-hair);
  }
  body[data-dxk-material] [data-shortcut-modal="settings"] > nav button { border-radius:14px }
  body[data-dxk-material] :is([data-shortcut-modal="settings"] nav [aria-current="true"],[class*="_sidebarCol"] [class*="_panelActive"]) {
    background:var(--dxk-shine),var(--dxk-key-down);
    box-shadow:var(--dxk-key-edge);
    border-radius:14px;
  }
  body[data-dxk-material] [class*="_sidebarCol"] :is([class*="_panelRow"],[class*="_iconButton"]) { border-radius:12px }
  body[data-dxk-material] [data-composer-card] button:is([class*="_add"],[class*="_trigger"],[class*="_select"]) {
    border-radius:99px;
  }
  body[data-dxk-material] [data-composer-card] button[class*="_primary"]:enabled {
    box-shadow:inset 0 1px 1px #ffffff7a,inset 0 -1px 1px #0002,0 3px 7px -2px #0003;
  }
  body[data-dxk-material] .dxkjailbreak-console {
    --dxk-control:var(--dxk-key);
    --dxk-line:var(--dxk-hair);
    --dxk-shadow:none;
    --dxk-focus:light-dark(#395581,#b3ccff);
    --dxk-tint:light-dark(#2628320b,#ffffff0e);
  }
  body[data-dxk-material] .dxkjailbreak-console :is(.dxk-header,.dxk-panel) {
    box-shadow:none;background:transparent;border-color:transparent;
  }
  body[data-dxk-material] .dxkjailbreak-console .dxk-header { padding-inline:2px;padding-block:6px }
  body[data-dxk-material] .dxkjailbreak-console .dxk-brand-mark { box-shadow:0 2px 8px #0002 }
  body[data-dxk-material] .dxkjailbreak-console .dxk-version { background:transparent;border-color:var(--dxk-line) }
  body[data-dxk-material] .dxkjailbreak-console .dxk-panel { padding-inline:3px;padding-top:12px }
  body[data-dxk-material] .dxkjailbreak-console .dxk-nav[role=group] {
    background:light-dark(#1011180d,#00000036);
    border-radius:18px;border-color:light-dark(#00000004,#ffffff08);
    box-shadow:inset 0 1px 2px #0000000b;
  }
  body[data-dxk-material] .dxkjailbreak-console .dxk-nav button { border-radius:14px }
  body[data-dxk-material] .dxkjailbreak-console .dxk-nav button:is([aria-selected=true],[aria-pressed=true]) {
    border-color:transparent;color:var(--dsw-alias-label-primary,CanvasText);
    background:var(--dxk-shine),var(--dxk-key-down);box-shadow:var(--dxk-key-edge);
  }
  body[data-dxk-material] .dxkjailbreak-console .dxk-nav[role=tablist] button:not([aria-selected=true]) {
    color:var(--dsw-alias-label-secondary,inherit);
  }
  body[data-dxk-material] .dxkjailbreak-console .dxk-ap-block {
    border-radius:18px;box-shadow:none;background:var(--dxk-inlay);padding:16px 18px;gap:6px 12px;
  }
  body[data-dxk-material] .dxkjailbreak-console .dxk-ap-heading h3 { font-size:18px;font-weight:620 }
  body[data-dxk-material] .dxkjailbreak-console .dxk-ap-mode {
    border-radius:18px;background:var(--dxk-inlay);box-shadow:inset 0 0 0 1px var(--dxk-hair);
  }
  body[data-dxk-material] .dxkjailbreak-console .dxk-ap-mode:has(input:checked) {
    background:var(--dxk-key);box-shadow:inset 0 0 0 1.5px light-dark(#232427a6,#ffffffaf),0 4px 10px -5px #0002;
  }
  body[data-dxk-material] .dxkjailbreak-console :is(.dxk-lang,.dxk-update,.dxk-star,.dxk-ap-btn),
  body[data-dxk-material] [class*="_sidebarCol"] :not([class*="_collapsed"]) > button[class$="_newSession"]:not([data-sidebar-collapsed] *),
  body[data-dxk-material] [data-conversation-content] button[class$="_toBottom"] {
    border-color:transparent;box-shadow:var(--dxk-key-edge);
    background:var(--dxk-shine),var(--dxk-key);border-radius:16px;
  }
  body[data-dxk-material] .dxkjailbreak-console :is(.dxk-ap-btn,.dxk-update):disabled { box-shadow:none;background:var(--dxk-inlay) }
  body[data-dxk-material] .dxkjailbreak-console .dxk-lang { color-scheme:inherit }
  body[data-dxk-material] .dxkjailbreak-console .dxk-lang option { color:CanvasText;background:Canvas }
  @media (hover:hover) {
    body[data-dxk-material] :is(.dxkjailbreak-console .dxk-nav button,.dxk-star,.dxk-update,.dxk-ap-btn,
      [data-shortcut-modal="settings"] nav button,[class*="_sidebarCol"] button[class*="_newSession"],
      [data-composer-card] button:is([class*="_trigger"],[class*="_add"],[class*="_select"])):hover:not(:disabled,[aria-disabled=true]) {
      background:radial-gradient(ellipse 62px 34px at var(--dxk-spot,50% 0%),light-dark(#ffffffbc,#ffffff20),transparent),
        var(--dxk-key-down);
    }
  }
  @media (prefers-reduced-motion:no-preference) {
    body[data-dxk-material] [data-composer-card] { transition:box-shadow .28s ease }
    body[data-dxk-material="glass"] [data-composer-card]:not([class*="_cardWorkspaceTrigger"])::after {
      transition:background-position .66s cubic-bezier(.22,.68,.2,1);
    }
    body[data-dxk-material="glass"] [data-composer-card]:not([class*="_cardWorkspaceTrigger"]):hover::after { background-position:9% 50% }
    body[data-dxk-material="glass"] [data-composer-card]:not([class*="_cardWorkspaceTrigger"]):focus-within::after { background-position:88% 50% }
    body[data-dxk-material] :is(.dxkjailbreak-console button,.dxk-ap-btn,.dxk-star,.dxk-ap-mode,
      [class*="_sidebarCol"] button:is([class*="_panelRow"],[class*="_iconButton"],[class*="_newSession"]),
      [data-shortcut-modal="settings"] nav button,[data-shortcut-modal="settings"] button[class$="_close"],
      [data-conversation-content] button[class$="_toBottom"],[data-composer-card] button:not([aria-haspopup],[aria-expanded])) {
      transition:scale .34s var(--dxk-spring),background-color .16s ease,box-shadow .23s ease,color .15s ease,border-color .18s ease;
    }
    body[data-dxk-material] :is(.dxkjailbreak-console button,.dxk-star,.dxk-ap-btn,.dxk-ap-mode,
      [data-shortcut-modal="settings"] nav button,[class*="_sidebarCol"] button[class*="_panelRow"],
      [class*="_sidebarCol"] button[class*="_newSession"]):active:not(:disabled,[aria-disabled=true]) {
      scale:.965;transition-duration:85ms;transition-timing-function:ease-out;
    }
    body[data-dxk-material] :is([class*="_sidebarCol"] button[class*="_iconButton"],[data-shortcut-modal="settings"] button[class$="_close"],
      [data-conversation-content] button[class$="_toBottom"],[data-composer-card] button:is([class*="_primary"],[class*="_add"]):not([aria-expanded],[aria-haspopup])):active:enabled {
      scale:.88;transition-duration:85ms;transition-timing-function:ease-out;
    }
    body[data-dxk-material] .dxkjailbreak-console .dxk-nav button:is([aria-selected=true],[aria-pressed=true]),
    body[data-dxk-material] .dxk-ap-mode > input:checked { animation:dxk-settle .32s var(--dxk-spring) }
    @keyframes dxk-settle { from {scale:.94} to {scale:1} }
    @media (hover:hover) {
      body[data-dxk-material] :is(.dxk-star,.dxk-ap-btn,.dxk-update,[data-composer-card] button[class*="_primary"],[data-conversation-content] button[class$="_toBottom"]):hover:not(:disabled,:active,[aria-disabled=true]) { scale:1.035 }
    }
  }
  @media (prefers-reduced-transparency:reduce), (forced-colors:active) {
    body:not([data-dxk-translucent])[data-dxk-material] {
      --dsw-specific-menu:var(--dxk-base);
      --dxk-lens:none;--dxk-modal-lens:none;--dxk-glint:linear-gradient(transparent,transparent);
      --dxk-field:var(--dxk-base);--dxk-face:var(--dxk-base);--dxk-raised:var(--dxk-base);
      --dxk-speckle:linear-gradient(transparent,transparent);
    }
  }
  /* One continuous selection lens, with a separate static layout for the wide vertical console. */
  @container (max-width:799px) {
    body[data-dxk-material] .dxkjailbreak-console .dxk-nav[role=group]:has(> button:nth-child(3):last-child) {
      position:relative;isolation:isolate;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));
      gap:3px;padding:4px;
      &::before {
        content:"";position:absolute;z-index:-1;pointer-events:none;top:4px;bottom:4px;left:4px;
        width:calc((100% - 14px)/3);border-radius:14px;
        background:var(--dxk-shine),var(--dxk-key-down);box-shadow:var(--dxk-key-edge);
      }
      &:has(> :nth-child(2)[aria-pressed=true])::before { transform:translateX(calc(100% + 3px)) }
      &:has(> :nth-child(3)[aria-pressed=true])::before { transform:translateX(calc(200% + 6px)) }
      & > button[aria-pressed=true] { animation:none;box-shadow:none;background:transparent }
      @media (prefers-reduced-motion:no-preference) {
        &::before { transition:transform .36s cubic-bezier(.26,1.12,.34,1),scale .2s ease; }
        &:has(> button:active)::before { scale:1.025 .95 }
      }
    }
  }
  body[data-dxk-material] [data-menu-material] {
    background:var(--dxk-speckle),var(--dxk-shine),var(--dsw-menu-surface-fill);
    box-shadow:var(--dxk-edge),0 0 0 .5px var(--dxk-hair),var(--dxk-depth);
    border-radius:17px;
  }
  body[data-dxk-material] [data-menu-material] [data-model-id][data-provider-id] { border-radius:11px }
  body[data-dxk-material] .dxkjailbreak-console .dxk-panel :is(select,textarea,input:not([type=checkbox],[type=color],[type=radio],[type=range],[type=file])) {
    border-radius:11px;box-shadow:inset 0 1px 2px #00000008;
  }
  body[data-dxk-material] .dxkjailbreak-console .dxk-panel :is(input[type=range],input[type=checkbox]) {
    accent-color:light-dark(#344258,#c7d1df);
  }
  body[data-dxk-material] .dxkjailbreak-console .dxk-panel button:not(.dxk-ap-btn) { border-radius:11px }
  body[data-dxk-material] .dxkjailbreak-console button:not(:disabled):active { transform:none }
  body[data-dxk-material] .dxkjailbreak-console .dxk-ap-color { box-shadow:inset 0 0 0 1px #ffffff36,0 2px 5px #0001 }
  @media (forced-colors:none) {
    body[data-dxk-material] .dxkjailbreak-console .dxk-ap-tint input[type=range] {
      appearance:none;cursor:pointer;height:28px;background:transparent;border:0;
    }
    body[data-dxk-material] .dxk-ap-tint input::-webkit-slider-runnable-track {
      height:6px;border-radius:6px;box-shadow:inset 0 1px 2px #0002;
      --dxk-stop:calc(13px + (100% - 26px) * var(--dxk-level,.5));
      background:linear-gradient(to right,light-dark(#545861,#e2e4e9) var(--dxk-stop),light-dark(#10131a29,#ffffff35) var(--dxk-stop));
    }
    body[data-dxk-material] .dxk-ap-tint input::-webkit-slider-thumb {
      appearance:none;width:26px;height:20px;border-radius:99px;margin-top:-7px;
      background:linear-gradient(140deg,#fff,#ffffffb5 48%,#fff);border:1px solid #ffffffae;
      box-shadow:0 1px 2px #0002,0 3px 8px #0002,inset 0 -1px 3px #0001;
    }
  }
  @media (prefers-reduced-motion:no-preference) and (forced-colors:none) {
    body[data-dxk-material] .dxk-ap-tint input::-webkit-slider-thumb { transition:scale .24s var(--dxk-spring) }
    body[data-dxk-material] .dxk-ap-tint input:active::-webkit-slider-thumb { scale:1.16 1.08 }
  }
  @media (prefers-reduced-motion:no-preference) {
    body[data-dxk-material] .dxkjailbreak-console .dxk-ap-color { transition:scale .28s var(--dxk-spring) }
    body[data-dxk-material] .dxkjailbreak-console .dxk-ap-color:active { scale:.87 }
    body[data-dxk-material] [data-menu-material] [data-model-id] { transition:background-color .14s ease }
    body[data-dxk-material] [data-shortcut-modal="settings"] nav button > [class$="_navIcon"] { transition:translate .26s var(--dxk-spring) }
    body[data-dxk-material] [data-shortcut-modal="settings"] nav button:hover > [class$="_navIcon"] { translate:1.5px 0 }
    body[data-dxk-material] .dxkjailbreak-console .dxk-ap-mode input:checked::before {
      animation:dxk-draw-tick .28s var(--dxk-spring);
    }
    @keyframes dxk-draw-tick { from { clip-path:inset(100% 0 0 0) } to { clip-path:inset(0) } }
  }

  /* Host portals can unmount immediately. Motion never changes their focus or geometry. */
  @media (prefers-reduced-motion:no-preference) and (forced-colors:none) {
    body[data-dxk-material] [data-shortcut-modal="settings"]:not([data-dxk-open]) {
      animation:dxk-window-in .28s cubic-bezier(.22,.94,.25,1.04);
    }
    body[data-dxk-material] [role="presentation"] > [class$="_mask"]:has(+ [data-shortcut-modal="settings"]:not([data-dxk-open])) {
      animation:dxk-dim-in .2s ease-out;
    }
    body[data-dxk-material] [data-menu-material]:not([hidden]) {
      animation:dxk-menu-in .175s cubic-bezier(.2,.8,.24,1);
    }
    body[data-dxk-material] .dxkjailbreak-console .dxk-history-entry[open] > .dxk-history-notes {
      animation:dxk-reveal .22s ease-out;
    }
    body[data-dxk-material] .dxkjailbreak-console .dxk-panel > :first-child:not(dialog,style,[hidden]) {
      animation:dxk-reveal .19s ease-out;
    }
    body[data-dxk-material] .dxkjailbreak-console dialog:is(.dxk-history,.dxk-session-confirm) {
      opacity:0;scale:.976;translate:0 6px;
      transition:opacity .135s ease,scale .16s ease,translate .16s ease,display .16s allow-discrete,overlay .16s allow-discrete;
    }
    body[data-dxk-material] .dxkjailbreak-console dialog:is(.dxk-history,.dxk-session-confirm)[open] {
      opacity:1;scale:1;translate:0;
      transition:opacity .17s ease,scale .26s var(--dxk-spring),translate .24s ease-out;
      @starting-style { opacity:0;scale:.96;translate:0 9px }
    }
    body[data-dxk-material] .dxkjailbreak-console dialog:not([open]),
    body[data-dxk-material] .dxkjailbreak-console dialog:not([open])::backdrop { pointer-events:none }
    body[data-dxk-material] .dxkjailbreak-console dialog[open]::backdrop { animation:dxk-dim-in .2s ease-out }
    @keyframes dxk-window-in { from { opacity:0;scale:.978;translate:0 10px } to { opacity:1;scale:1;translate:0 } }
    @keyframes dxk-menu-in { from { opacity:0;scale:.977 } to { opacity:1;scale:1 } }
    @keyframes dxk-dim-in { from {opacity:0} to {opacity:1} }
    @keyframes dxk-reveal { from { opacity:.45;translate:0 4px } to {opacity:1;translate:0} }
  }
  body[data-dxk-material] > [data-dxk-exit] {
    position:fixed;pointer-events:none;user-select:none;z-index:1101;contain:strict;
    border-radius:var(--dxk-round);background:var(--dxk-glint),var(--dxk-raised);
    box-shadow:var(--dxk-edge),var(--dxk-depth);
  }
  body[data-dxk-material] > [data-dxk-exit="menu"] {border-radius:17px}
  body[data-dxk-material] .dxkjailbreak-console dialog.dxk-session-confirm {
    background:var(--dxk-speckle),var(--dxk-glint),var(--dxk-raised);
    backdrop-filter:var(--dxk-modal-lens);border-radius:var(--dxk-round);box-shadow:var(--dxk-edge),var(--dxk-depth);
  }

  /* Transparent fills for repeated cards. Reserve live blur for floating surfaces. */
  body[data-dxk-material] {
    --dxk-sheet:light-dark(#ffffff6e,#fafaff0e);
    --dxk-soft:light-dark(#ffffff57,#ffffff09);
    --dxk-well:light-dark(#17182a08,#08080d26);
    --dxk-output:light-dark(#ffffff8c,#dfe4ff0c);
    --dxk-cap:linear-gradient(103deg,light-dark(#ffffffac,#ffffff14),light-dark(#ffffff47,#ffffff05) 50%,transparent 91%);
    --dxk-floating:color-mix(in srgb,var(--dxk-base) 84%,transparent);
    --dxk-veil:color-mix(in srgb,var(--dxk-base) 70%,transparent);
    --dxk-haze:blur(13px) saturate(138%);
    --dxk-rim:inset 0 1px light-dark(white,#ffffff26),inset 1px 0 #ffffff13,
      inset -1px 0 #ffffff0e,inset 0 -1px light-dark(#ffffff84,#ffffff0c),0 0 0 .5px light-dark(#0000001a,#ffffff0d);
    --dxk-shelf:var(--dxk-rim),0 4px 12px -7px light-dark(#0a0e242e,#0005);
    --dxk-gleam:linear-gradient(122deg,light-dark(#ffffff96,#ffffff10),transparent 22% 75%,light-dark(#ffffff42,#ffffff06));
    --dxk-hover:light-dark(#0208190a,#ffffff10);
    --dxk-mark:light-dark(#41638e,#b4d4ff);
    --dxk-focus-halo:color-mix(in srgb,var(--dxk-mark) 22%,transparent);
    --dxk-control-fill:light-dark(#ffffff94,#ffffff12);
    --dxk-press:light-dark(#0000000d,#ffffff1c);
    --dsw-alias-markdown-code-block:var(--dxk-output);
    --dsw-alias-markdown-code-block-banner:var(--dxk-soft);
    --dsw-alias-markdown-inline-code:var(--dxk-well);
    --dsw-alias-turn-trigger-bg:var(--dxk-sheet);
    --dsw-alias-turn-trigger-bg-hover:var(--dxk-hover);
    --dsw-alias-button-elevated-fill:var(--dxk-control-fill);
    --dsw-alias-button-tool-bar-fill:var(--dxk-key);
    --dsw-alias-button-tool-bar-hover:var(--dxk-key-down);
    --dsw-alias-interactive-bg-hover:var(--dxk-hover);
    --dsw-alias-interactive-bg-active:var(--dxk-press);
    --dsw-alias-menu-group-header-fill:var(--dxk-floating);
  }
  body[data-dxk-material="frosted"] {
    --dxk-sheet:light-dark(#ffffff91,#ffffff0c);
    --dxk-soft:light-dark(#ffffff75,#ffffff08);
    --dxk-output:light-dark(#f9f9fab0,#39393bb5);
    --dxk-cap:linear-gradient(99deg,light-dark(#ffffffbd,#ffffff11),light-dark(#ffffff50,#ffffff06));
    --dxk-floating:color-mix(in srgb,var(--dxk-base) 91%,transparent);
    --dxk-veil:color-mix(in srgb,var(--dxk-base) 82%,transparent);
    --dxk-gleam:linear-gradient(155deg,light-dark(#fff2,#ffffff04),transparent);
    --dxk-haze:blur(22px) saturate(108%);
    --dxk-rim:inset 0 0 0 1px light-dark(#1010180b,#ffffff0e),inset 0 1px 0 light-dark(#fff9,#ffffff0a);
    --dxk-shelf:var(--dxk-rim),0 5px 10px -9px #0002;
  }
  body[data-dxk-material][data-dxk-wallpaper] { --dxk-output:color-mix(in srgb,var(--dxk-base) 67%,var(--dxk-sheet)) }
  body[data-dxk-material] :is([data-shortcut-modal],[data-dockkit-pane],[data-plugin-panel],[data-document-preview],
    [data-sidebar-right-panel],[data-slot="conversation.view"],[data-conversation-content],.dxkjailbreak-console,.dsh-mcs,
    [role=dialog],[data-menu-material],.dsh-mcs-pop) {
    --dsw-alias-bg-layer-1:var(--dxk-sheet);
    --dsw-alias-bg-layer-2:var(--dxk-soft);
    --dsw-alias-bg-layer-3:var(--dxk-well);
    --dsw-alias-bg-document-preview:var(--dxk-soft);
    --dsw-alias-bg-module-platform:var(--dxk-well);
    --dsw-alias-settings-card-fill:var(--dxk-sheet);
    --dsw-alias-settings-card-stroke:var(--dxk-hair);
    --dsw-alias-interactive-bg-hover-solid:var(--dxk-floating);
    --dsw-specific-input-major:var(--dxk-control-fill);
    --dsh-scrollbar-thumb:light-dark(#21233138,#f8f9ff42);
    --dsh-scrollbar-thumb-hover:light-dark(#21233166,#f8f9ff72);
  }
  /* The native menu has its own backdrop node. Do not tint it twice. */
  body[data-dxk-material] [data-menu-material]:has(> [class*="_material_"]) { background:transparent }
  body[data-dxk-material] [data-menu-material] > [class*="_material_"] {
    background:var(--dxk-speckle),var(--dxk-glint),var(--dxk-raised);
    box-shadow:var(--dxk-rim);
  }
  body[data-dxk-material] [data-menu-material] :is([role=menuitem],[role=menuitemradio],[role=option]) { border-radius:11px }
  body[data-dxk-material] [data-menu-group-heading] { background-color:var(--dxk-floating) }

  /* Retain the native sticky offsets, virtual row dimensions, folding and scroll anchors. */
  body[data-dxk-material] [data-disclosure-header],
  body[data-dxk-material] [data-process-activity] {
    border-radius:10px;box-sizing:border-box;
  }
  body[data-dxk-material] [data-disclosure-row] { border-radius:inherit;box-sizing:border-box;padding-inline:6px }
  body[data-dxk-material] [data-process-activity] { padding-inline:7px;min-height:24px }
  body[data-dxk-material] [data-expanded] [data-open] [data-disclosure-header] {
    container-type:scroll-state;
  }
  @container scroll-state(stuck:top) {
    body[data-dxk-material] [data-disclosure-row] { background-color:var(--dxk-veil) }
  }
  body[data-dxk-material] [data-disclosure-row]:focus:not(:focus-visible) { outline:none }
  body[data-dxk-material] :is([data-disclosure-row],[data-process-activity]):focus-visible {
    outline:2px solid var(--dxk-mark);outline-offset:-2px;
  }
  body[data-dxk-material] [data-expanded] [data-open] [data-disclosure-header],
  body[data-dxk-material] [data-open] > [data-disclosure-header],
  body[data-dxk-material] [data-disclosure-header]:has(> [data-disclosure-row][aria-expanded=true]),
  body[data-dxk-material] [data-process-activity][aria-expanded=true],
  body[data-dxk-material] [data-chat-flow] [data-compaction-disclosure][aria-expanded=true] {
    background:var(--dxk-speckle),var(--dxk-cap);
    backdrop-filter:var(--dxk-haze);
    box-shadow:inset 0 1px light-dark(#ffffff91,#ffffff10);
    color:var(--dsw-alias-label-secondary);
    border-radius:10px;
  }
  body[data-dxk-material] [data-open] [data-disclosure-header] [data-disclosure-row] { color:var(--dsw-alias-label-secondary) }
  body[data-dxk-material] [data-tool] [class*="_inspectButton"] {
    border-radius:10px;background:var(--dxk-floating);
  }
  body[data-dxk-material] :is([data-terminal],[data-diff],[data-search],[data-system-prompt-body],[data-context-injection-body],
    [data-tool] [class*="_ioCard"],[data-tool] [class*="_readBody"],[data-tool] [class*="_webBody"],
    [data-tool] [class*="_codeBody"],[data-tool] [class*="_imageBody"],[data-chat-flow] [class$="_fileCard"],
    [data-code-preview],[data-document-frontmatter],[data-chat-flow] [data-turn-trigger]) {
    --dsl-terminal-radius:16px;--dsl-search-radius:16px;--dsl-web-radius:16px;
    background:var(--dxk-speckle),var(--dxk-gleam),var(--dxk-output);
    border-color:var(--dxk-hair);border-radius:16px;box-shadow:var(--dxk-shelf);
  }
  body[data-dxk-material] :is([data-terminal],[data-search],[data-diff]) > [class*="_header_"] {
    background:var(--dxk-soft);
    box-shadow:inset 0 -1px var(--dxk-hair);
    border-radius:16px 16px 0 0;
  }
  body[data-dxk-material] :is([data-terminal],[data-search],[data-diff],[data-tool]) [class*="_copyButton"] {
    background:var(--dxk-soft);border-radius:9px;
  }
  body[data-dxk-material] [data-terminal] [class*="_output_"] {
    background:transparent;scrollbar-width:thin;scrollbar-color:var(--dsh-scrollbar-thumb) transparent;
  }
  body[data-dxk-material] [data-terminal] {
    border-color:transparent;
    background:var(--dxk-speckle),var(--dxk-gleam),var(--dxk-output);
  }
  body[data-dxk-material="glass"] [data-terminal] {
    background:radial-gradient(ellipse 32% 34% at 12% 0%,#ffffff12,transparent),
      radial-gradient(ellipse 28% 40% at 91% 100%,#ffffff0d,transparent),var(--dxk-gleam),var(--dxk-output);
  }
  /* The terminal clips its own scrollport. Never transform the scrollport or sticky children. */
  body[data-dxk-material] [data-open] [data-terminal][data-body],
  body[data-dxk-material] [data-terminal][data-running] { backdrop-filter:var(--dxk-lens) }
  body[data-dxk-material="glass"]:has(> [data-dxk-optics]) [data-terminal][data-body]:is(:hover,:focus-within) {
    backdrop-filter:blur(7px) saturate(140%) url("#dxk-window-refraction");
  }
  body[data-dxk-material] :is([data-step-process-body],[data-turn-process],[data-markdown-variant],[data-chat-flow],[data-document-markdown]) {
    --dsl-code-block-background:transparent;
    --dsw-alias-markdown-code-block-banner:var(--dxk-soft);
  }
  body[data-dxk-material] [class*="_block_"]:has(> [class*="_bannerWrap_"]),
  body[data-dxk-material] [class*="_block_"]:has(> [data-code-block-content]) {
    --dsl-code-block-border-radius:16px;--dsl-code-block-background:transparent;
    --dsl-code-block-banner-background-color:transparent;
    background:var(--dxk-speckle),var(--dxk-gleam),var(--dxk-output);
    box-shadow:var(--dxk-shelf);border-radius:16px;
  }
  body[data-dxk-material] [class*="_bannerWrap_"]:has(> [data-code-block-banner]) {
    background:var(--dxk-cap),var(--dxk-soft);backdrop-filter:var(--dxk-haze);box-shadow:inset 0 -1px var(--dxk-hair);
  }
  body[data-dxk-material] :is([data-code-block-content],[data-terminal],[data-code-preview],
    [data-textpreview-line],[data-document-markdown],[data-context-text],[data-step-process-body]) {
    scrollbar-width:thin;scrollbar-color:var(--dsh-scrollbar-thumb) transparent;
  }
  body[data-dxk-material] :is([data-markdown-variant],[data-document-markdown],[data-chat-flow]) blockquote {
    border-radius:10px;background-color:var(--dxk-soft);
  }
  body[data-dxk-material] :is([data-markdown-variant],[data-document-markdown],[data-chat-flow]) :is(td,th) { border-color:var(--dxk-hair) }
  body[data-dxk-material] :is([data-markdown-variant],[data-document-markdown]) th { background:var(--dxk-well) }
  body[data-dxk-material] [data-document-preview] :is([class$="_textDocument"],[class$="_document"],[class$="_page"]) {
    background:var(--dxk-soft);box-shadow:var(--dxk-rim);border-radius:14px;
  }
  body[data-dxk-material] [data-document-preview] [class$="_header"] { background:var(--dxk-veil);border-color:var(--dxk-hair) }
  body[data-dxk-material] :is([data-rightbar-col],[data-dockkit-pane]) [class*="_tabHost_"]:not([class*="_float_"]) { background:var(--dxk-soft) }
  body[data-dxk-material] [data-dockkit-tab] { border-radius:10px }
  body[data-dxk-material] [data-dockkit-tab][aria-selected=true] { box-shadow:var(--dxk-rim);background:var(--dxk-key) }
  body[data-dxk-material] [data-approval-key] [class$="_card"] { background:var(--dxk-raised);border-radius:17px;box-shadow:var(--dxk-shelf) }

  /* Shared DSH controls. Keep native sizing, selection, validation and status colours. */
  body[data-dxk-material] :is([data-shortcut-modal],[role=dialog],[data-plugin-panel],[data-dockkit-pane]) {
    --dsw-radius-md:11px;--dsw-radius-lg:15px;--dsw-radius-xl:18px;
    --dsw-alias-onboarding-card-fill:var(--dxk-sheet);
    --dsw-alias-button-ghost-active-fill:var(--dxk-key);
    --dsw-alias-button-ghost-active-hover:var(--dxk-key-down);
  }
  body[data-dxk-material] [data-shortcut-modal]:not([data-shortcut-modal=settings]),
  body[data-dxk-material] [role=dialog][class$="_dialog"]:not(dialog) {
    background:var(--dxk-speckle),var(--dxk-glint),var(--dxk-raised);backdrop-filter:var(--dxk-modal-lens);
    box-shadow:var(--dxk-edge),var(--dxk-depth);border-radius:var(--dxk-round);
  }
  body[data-dxk-material] :is([data-shortcut-modal="settings"],[data-plugin-panel],[data-plugin-detail],[role=dialog])
    :is([class$="_card"],[class$="_rowCard"],[class$="_addCard"],[class$="_setupCard"],[class$="_editor"],
    [class$="_addPanel"],[class$="_searchField"]):not(input,textarea,button,[contenteditable]) {
    background:var(--dxk-speckle),var(--dxk-gleam),var(--dxk-sheet);
    border-color:var(--dxk-hair);box-shadow:var(--dxk-rim);border-radius:16px;min-width:0;
  }
  body[data-dxk-material] :is([data-shortcut-modal],[role=dialog]) :is([class$="_section"],[class$="_field"],[class$="_row"],[class$="_rowHead"],[class$="_rowIdentity"]) {
    min-width:0;border-color:var(--dxk-hair);
  }
  body[data-dxk-material] [data-shortcut-modal="settings"] :is([class$="_rowActions"],[class$="_editorActions"],[class$="_addActions"]) {
    flex-wrap:wrap;max-width:100%;
  }
  body[data-dxk-material] [data-shortcut-modal="settings"] [class$="_options"] {
    scrollbar-width:thin;scrollbar-color:var(--dsh-scrollbar-thumb) transparent;
    container-name:dxk-options;container-type:inline-size;
  }
  @container dxk-options (max-width:415px) {
    [class$="_rowCard"] [class$="_rowHead"],[class$="_editor"] [class$="_editorHeader"] { flex-wrap:wrap;gap:8px }
    [class$="_rowCard"] [class$="_rowName"] { overflow-wrap:anywhere;white-space:normal }
    [class$="_rowCard"] [class$="_rowActions"] { margin-inline-start:0 }
  }
  body[data-dxk-material] :is([data-shortcut-modal],[data-plugin-panel],[role=dialog],[data-menu-material],
    [data-sidebar-right-panel],.dxkjailbreak-console,.dsh-mcs,.dsh-mcs-pop)
    :is(input:not([type]),input:is([type=text],[type=search],[type=url],[type=number],[type=password],[type=email]),textarea,select):not(.dxk-lang,[hidden]) {
    background-color:var(--dxk-well);color:var(--dsw-alias-label-primary,CanvasText);caret-color:var(--dxk-mark);
    box-shadow:inset 0 1px 2px #0000000a,inset 0 0 0 1px var(--dxk-hair);
    border-radius:11px;max-width:100%;box-sizing:border-box;
  }
  body[data-dxk-material] :is([data-shortcut-modal],[data-plugin-panel],[role=dialog],[data-menu-material],.dsh-mcs,.dsh-mcs-pop)
    :is(input,textarea,select):not([type=radio],[type=checkbox],[type=range],[type=file],[type=color]):focus-visible {
    outline:1.5px solid var(--dxk-mark);outline-offset:1px;
    box-shadow:0 0 0 4px var(--dxk-focus-halo);
  }
  body[data-dxk-material] :is([data-shortcut-modal],[data-plugin-panel],[role=dialog],.dsh-mcs) :is(input,textarea)[aria-invalid=true] {
    outline-color:var(--dsw-alias-state-error-primary);
  }
  body[data-dxk-material] :is([data-shortcut-modal],[data-plugin-panel],[role=dialog],.dsh-mcs) select option { background:Canvas;color:CanvasText }
  body[data-dxk-material] :is([data-shortcut-modal],[role=dialog],[data-plugin-panel],.dsh-mcs) :is(input,textarea)::placeholder {
    color:color-mix(in srgb,var(--dsw-alias-label-primary) 62%,transparent);opacity:1;
  }
  body[data-dxk-material] :is(button[class*="_button_"][class*="_outline_"],button[class*="_button_"][class*="_toolbar_"],
    [data-shortcut-modal] button[class*="_secondaryButton"],[data-shortcut-modal] button[class$="_addButton"],[data-shortcut-modal] button[class$="_addModelButton"]) {
    background:var(--dxk-shine),var(--dxk-control-fill);border-color:var(--dxk-hair);
    box-shadow:var(--dxk-key-edge);border-radius:12px;
  }
  body[data-dxk-material] :is(button[class*="_button_"][class*="_primary_"],[data-shortcut-modal] button[class*="_primaryButton"],.dsh-mcs-btn--primary) {
    border-radius:12px;box-shadow:inset 0 1px 1px #fff5,inset 0 -1px 1px #0001,0 3px 7px -3px #0003;
  }
  body[data-dxk-material] :is(button[role=switch],button[class*="_switch_"],.dsh-mcs-switch i) {
    box-shadow:inset 0 1px 2px #0002,inset 0 0 0 .5px var(--dxk-hair);
  }
  body[data-dxk-material] [class*="_switch_"] [class*="_thumb_"] {
    box-shadow:inset 0 1px 1px #fff9,0 1px 3px #0004;
  }
  body[data-dxk-material] [style*="--dsh-segment-count"] {
    background:var(--dxk-well);border-radius:14px;box-shadow:inset 0 1px 2px #0001;
  }
  body[data-dxk-material] [style*="--dsh-segment-count"] > [class*="_indicator_"] {
    background:var(--dxk-shine),var(--dxk-key-down);border-radius:11px;box-shadow:var(--dxk-key-edge);
  }
  body[data-dxk-material] :is([class*="_sidebarCol"],[class*="_rightbarCol"]) :is([class*="_sessionRow"],[class*="_projectRow"],[class*="_searchResultRow"]) {
    border-radius:11px;
  }
  body[data-dxk-material] [class*="_sidebarCol"] [class*="_sessionRow"]:is([aria-current=true],[data-active=true],[aria-selected=true],[class*="_selected"]) {
    background:var(--dxk-gleam),var(--dxk-key);box-shadow:var(--dxk-rim);
  }
  body[data-dxk-material] .dxkjailbreak-console :is(.dxk-card,.dxk-session-filter,.dxk-history-entry) {
    background:var(--dxk-gleam),var(--dxk-sheet);border-color:var(--dxk-hair);box-shadow:var(--dxk-rim);
  }
  body[data-dxk-material] .dxkjailbreak-console .dxk-session-filter { padding:8px;border-radius:14px }
  body[data-dxk-material] .dxkjailbreak-console :is(.dxk-panel,.dxk-history,.dxk-session-confirm) button[style*="--dxk-control"] {
    box-shadow:var(--dxk-key-edge);background-image:var(--dxk-shine);
  }
  body[data-dxk-material] .dxkjailbreak-console :is(.dxk-panel,.dxk-history) pre {
    border-radius:14px!important;box-shadow:var(--dxk-shelf);padding:12px 14px!important;
    font:12px/1.65 var(--dsw-font-family-mono,ui-monospace,monospace);overflow-wrap:anywhere;scrollbar-width:thin;
  }
  body[data-dxk-material] .dxkjailbreak-console :is(th,td) { border-color:var(--dxk-hair)!important }
  body[data-dxk-material] .dxkjailbreak-console .dxk-panel th { background:var(--dxk-soft) }
  body[data-dxk-material] :is(.dxkjailbreak-console,.dsh-mcs) :is(td,th) { font-variant-numeric:tabular-nums }
  body[data-dxk-material] .dxkjailbreak-console :is(.dxk-history-head,.dxk-session-list thead) { background:var(--dxk-floating);backdrop-filter:var(--dxk-haze) }

  @media (max-width:680px) {
    body[data-dxk-material] [data-shortcut-modal="settings"] {
      flex-direction:column;max-width:calc(100vw - 16px);
      & > nav { width:100%;padding:8px 10px;gap:7px;flex-direction:row;align-items:center;box-shadow:inset 0 -1px var(--dxk-hair) }
      & > nav [class$="_navTitle"] { flex:none;font-size:14px;padding:0 4px }
      & > nav [class$="_navList"] { flex:1;flex-direction:row;min-width:0;overflow:auto;scrollbar-width:thin;scroll-padding:6px }
      & > nav [class*="_navCell"] { flex:none;white-space:nowrap;height:34px;padding:5px 10px }
      & > [class$="_content"] { min-height:0 }
      & > [class$="_content"] > [class$="_header"] { height:auto;min-height:34px;padding:2px 12px 4px }
      & > [class$="_content"] > [class$="_options"] { padding:0 10px 10px }
    }
  }

  /* MCP has its own stylesheet and a portal outside the settings subtree. */
  body[data-dxk-material] .dsh-mcs {
    container:dxk-studio / inline-size;min-width:0;max-width:100%;gap:17px;
    padding:18px clamp(12px,2.3vw,30px) 32px;
  }
  body[data-dxk-material] [data-shortcut-modal] .dsh-mcs { padding:6px 2px 24px }
  body[data-dxk-material] .dsh-mcs--compact { gap:10px;padding-block:12px 22px }
  body[data-dxk-material] .dsh-mcs-title { font-size:18px;font-weight:650;letter-spacing:-.025em }
  body[data-dxk-material] :is(.dsh-mcs-head,.dsh-mcs-toolbar,.dsh-mcs-filterbar,.dsh-mcs-exec-head,.dsh-mcs-exec-foot,.dsh-mcs-pager) {
    min-width:0;gap:8px;flex-wrap:wrap;
  }
  body[data-dxk-material] :is(.dsh-mcs-stat,.dsh-mcs-card,.dsh-mcs-drawer,.dsh-mcs-empty,.dsh-mcs-diag-cell) {
    min-width:0;border-radius:17px;border-color:var(--dxk-hair);
    background:var(--dxk-speckle),var(--dxk-gleam),var(--dxk-sheet);box-shadow:var(--dxk-shelf);
  }
  body[data-dxk-material] .dsh-mcs-stat { padding:13px 15px;font-variant-numeric:tabular-nums }
  body[data-dxk-material] .dsh-mcs-stat::after { inset:0 16px auto;width:auto;border-radius:4px;opacity:.72 }
  body[data-dxk-material] .dsh-mcs-card-head { min-width:0;border-radius:16px;gap:10px }
  body[data-dxk-material] .dsh-mcs-card.is-open { background:var(--dxk-speckle),var(--dxk-gleam),var(--dxk-sheet);border-color:var(--dxk-hair) }
  body[data-dxk-material] .dsh-mcs-card.is-open .dsh-mcs-card-head { background:var(--dxk-gleam),var(--dxk-soft);border-radius:16px 16px 0 0 }
  body[data-dxk-material] .dsh-mcs-card.is-open .dsh-mcs-body { border-color:var(--dxk-hair) }
  body[data-dxk-material] .dsh-mcs-grid { grid-template-columns:repeat(auto-fill,minmax(min(100%,212px),1fr));gap:13px 14px }
  body[data-dxk-material] .dsh-mcs-diag-grid { grid-template-columns:repeat(auto-fill,minmax(min(100%,145px),1fr)) }
  body[data-dxk-material] :is(.dsh-mcs-field small,.dsh-mcs-field > span,.dsh-mcs-tool,.dsh-mcs-sub,.dsh-mcs-diag-cell) { font-size:11.5px;line-height:1.55;overflow-wrap:anywhere }
  body[data-dxk-material] :is(.dsh-mcs-field,.dsh-mcs-name,.dsh-mcs-pairrow,.dsh-mcs-head > *,.dsh-mcs-body,.dsh-mcs-tool > *) { min-width:0 }
  body[data-dxk-material] .dsh-mcs-btn { min-height:31px;font-size:12px;line-height:1.45;border-radius:12px }
  body[data-dxk-material] :is(.dsh-mcs-btn--ghost,.dsh-mcs-preset,.dsh-mcs-seg button.is-on) {
    background:var(--dxk-shine),var(--dxk-control-fill);border-color:var(--dxk-hair);
    box-shadow:var(--dxk-key-edge);color:var(--dsw-alias-label-primary);
  }
  body[data-dxk-material] .dsh-mcs-seg {
    border-radius:13px;box-shadow:inset 0 1px 2px #00000012;background:var(--dxk-well);border-color:transparent;
    flex-wrap:wrap;max-width:100%;
  }
  body[data-dxk-material] .dsh-mcs-seg button { border-radius:10px;min-height:28px }
  body[data-dxk-material] .dsh-mcs-switch input:not(:checked) + i { background:light-dark(#16171e26,#ffffff26) }
  body[data-dxk-material] .dsh-mcs-switch i::after { box-shadow:inset 0 1px #fffd,0 1px 3px #0003 }
  body[data-dxk-material] .dsh-mcs-switch input:focus-visible + i { outline:2px solid var(--dxk-mark);outline-offset:2px }
  body[data-dxk-material] .dsh-mcs-pop {
    background:var(--dxk-speckle),var(--dxk-gleam),var(--dxk-raised);
    backdrop-filter:var(--dxk-modal-lens);box-shadow:var(--dxk-edge),var(--dxk-depth);border-color:var(--dxk-hair);border-radius:18px;
    max-width:calc(100vw - 20px);box-sizing:border-box;
  }
  body[data-dxk-material] .dsh-mcs-toollist { scrollbar-width:thin;background:var(--dxk-well);border-color:var(--dxk-hair);border-radius:12px }
  body[data-dxk-material] .dsh-mcs-exectable { background:var(--dxk-soft);border-color:var(--dxk-hair);border-collapse:separate;border-spacing:0;border-radius:14px }
  body[data-dxk-material] .dsh-mcs-exectable :is(td,th) { border-color:var(--dxk-hair);overflow-wrap:anywhere }
  body[data-dxk-material] .dsh-mcs-exectable th { font-weight:600;background:var(--dxk-well);color:var(--dsw-alias-label-secondary) }
  body[data-dxk-material] .dsh-mcs--compact :is(.dsh-mcs-card,.dsh-mcs-stat) { border-radius:13px }
  body[data-dxk-material] .dsh-mcs--compact :is(.dsh-mcs-card-head,.dsh-mcs-stat) { padding:8px 12px;gap:7px }
    body[data-dxk-material] .dsh-mcs-stat > span { font-size:11.5px;letter-spacing:.01em;color:var(--dsw-alias-label-secondary) }
  body[data-dxk-material] .dsh-mcs-stat > strong { font-size:21px;font-weight:620 }
  body[data-dxk-material] :is(.dsh-mcs-stat,.dsh-mcs-card,.dsh-mcs-drawer) { border-color:transparent }
  body[data-dxk-material] .dsh-mcs .dsh-mcs-search { min-height:32px }
  body[data-dxk-material] .dsh-mcs :is(.dsh-mcs-search,.dsh-mcs-field input,.dsh-mcs-field select,.dsh-mcs-field textarea) {
    border-color:transparent;background:var(--dxk-soft);
  }
  @container dxk-studio (min-width:485px) {
    .dsh-mcs-card-head .dsh-mcs-name { max-width:32% }
  }
  @container dxk-studio (max-width:484px) {
    .dsh-mcs-card-head { flex-wrap:wrap }
    .dsh-mcs-card-head .dsh-mcs-name { max-width:calc(100% - 120px) }
    .dsh-mcs-card-head .dsh-mcs-cmd { order:2;flex:1 0 100% }
    .dsh-mcs .dsh-mcs-stats { grid-template-columns:repeat(2,minmax(0,1fr)) }
    .dsh-mcs .dsh-mcs-pairrow { flex-wrap:wrap }
    .dsh-mcs-pairrow input { flex-basis:34% }
    .dsh-mcs-exec { min-width:0 }
    .dsh-mcs .dsh-mcs-exectable { display:block;overflow-x:auto;scrollbar-width:thin }
    .dsh-mcs .dsh-mcs-search { min-width:min(150px,100%) }
  }
  @container dxk-studio (max-width:340px) {
    .dsh-mcs .dsh-mcs-card-head { padding:10px;gap:7px }
    .dsh-mcs .dsh-mcs-body { padding:12px 10px }
    .dsh-mcs .dsh-mcs-pairrow input { flex:1 0 100% }
    .dsh-mcs .dsh-mcs-stat { padding:10px }
  }

  body[data-dxk-material] :is([data-session-schedule-tasks],[data-session-schedule-task],[data-trajectory-scroll],[data-files-root],
    [data-plugin-rows],[data-textpreview-plain],[data-goal-bar],[data-sidebar-right-guide]) {
    --dsw-alias-bg-layer-1:var(--dxk-sheet);
    --dsw-alias-bg-layer-2:var(--dxk-soft);
    --dsw-alias-bg-layer-3:var(--dxk-well);
    --dsw-alias-bg-module-platform:var(--dxk-well);
    --card-fill:var(--dxk-sheet);
    --dsh-scrollbar-thumb:light-dark(#21233138,#f8f9ff42);
    --dsh-scrollbar-thumb-hover:light-dark(#21233166,#f8f9ff72);
  }
  body[data-dxk-material] :is([data-files-row],[data-trajectory-row-key],[data-plugin-row],[data-plugin-entry],[data-install-guide]) {
    border-color:var(--dxk-hair);
  }
  body[data-dxk-material] :is([data-plugin-item],[data-session-schedule-task],[data-sidebar-right-guide-entry],
     [data-goal-bar],[data-textpreview-plain] > pre) {
    border-color:var(--dxk-hair);border-radius:14px;background:var(--dxk-gleam),var(--dxk-sheet);box-shadow:var(--dxk-rim);
  }
  body[data-dxk-material] :is([data-trajectory-scroll],[data-files-body],[data-textpreview-plain],[data-plugin-rows]) {
    scrollbar-width:thin;scrollbar-color:var(--dsh-scrollbar-thumb) transparent;
  }
  body[data-dxk-material] :is([data-trajectory-scroll],[data-files-root]) thead th { background-color:var(--dxk-floating) }
  body[data-dxk-material] [data-shortcut-modal="settings"] :is([class$="_rowCard"],[class$="_editor"],[class$="_card"]) {
    border-color:transparent;
  }
  body[data-dxk-material] [data-shortcut-modal="settings"] :is([class$="_rowActions"],[class$="_editorActions"]) { margin-inline-start:auto }
  body[data-dxk-material] [data-shortcut-modal="settings"] [class$="_options"] :is([class$="_description"],[class$="_intro"],[class$="_desc"]) {
    text-wrap:pretty;overflow-wrap:anywhere;
  }
  body[data-dxk-material] [data-shortcut-modal="settings"] > nav [class$="_navList"] { scrollbar-color:var(--dsh-scrollbar-thumb) transparent }
  body[data-dxk-material] [data-menu-material] > [class*="_material_"] { border-radius:inherit }
  @container dxk-studio (max-width:484px) {
    .dsh-mcs .dsh-mcs-card-head { display:grid;grid-template-columns:10px minmax(0,1fr) auto auto auto;gap:8px }
    .dsh-mcs-card-head .dsh-mcs-name { grid-area:1/2;max-width:100% }
    .dsh-mcs-card-head .dsh-mcs-dot { grid-area:1/1 }
    .dsh-mcs-card-head .dsh-mcs-switch { grid-area:1/3 }
    .dsh-mcs-card-head .dsh-mcs-iconbtn { grid-area:1/4 }
    .dsh-mcs-card-head .dsh-mcs-chevron { grid-area:1/5 }
    .dsh-mcs-card-head .dsh-mcs-cmd { grid-area:3/1/4/-1 }
    .dsh-mcs-card-head .dsh-mcs-chip { grid-area:2/1/3/3;justify-self:start }
    .dsh-mcs-card-head .dsh-mcs-state { grid-area:2/3;justify-self:end }
    .dsh-mcs-card-head .dsh-mcs-toolscount { grid-area:2/4/3/6;justify-self:end }
  }
  @media (hover:hover) {
    body[data-dxk-material] :is([data-files-row],[data-plugin-row],[data-trajectory-row-key]):hover { background-color:var(--dxk-hover) }
  }
  @media (prefers-reduced-motion:no-preference) {
    body[data-dxk-material] :is([data-files-row],[data-plugin-row],[data-trajectory-row-key],[data-sidebar-right-guide-entry]) {
      transition:background-color .16s ease,box-shadow .19s ease;
    }
    body[data-dxk-material] :is([data-plugin-config],[data-plugin-detail],[data-detail-tab],[data-plugin-item-detail]) {
      animation:dxk-pane-arrive .18s ease-out;
    }
  }

  /* Component-specific motion keeps the chat's virtual scroll heights unchanged. */
  @media (hover:hover) {
    body[data-dxk-material] :is(.dsh-mcs-btn--ghost,.dsh-mcs-preset,.dsh-mcs-seg button,[data-terminal] button,
      [data-code-block-banner] button,[data-shortcut-modal] button[class*="_secondaryButton"]):hover:not(:disabled,[aria-disabled=true]) {
      background:radial-gradient(ellipse 68px 30px at var(--dxk-spot,50% 0%),light-dark(#fffb,#ffffff21),transparent),var(--dxk-key-down);
    }
    body[data-dxk-material] :is([data-disclosure-row][data-expandable],[data-process-activity],.dsh-mcs-tool,.dsh-mcs-card-head,
      [data-shortcut-modal] [class$="_iconButton"],[data-dockkit-tab],.dxkjailbreak-console tbody tr):hover {
      background-color:var(--dxk-hover);
    }
    body[data-dxk-material] .dsh-mcs-card:focus-within,
    body[data-dxk-material] .dsh-mcs-card:hover { box-shadow:var(--dxk-rim),0 7px 17px -11px #0004 }
  }
  @media (prefers-reduced-motion:no-preference) {
    body[data-dxk-material] :where([data-shortcut-modal],[data-dockkit-pane],[data-menu-material],[role=dialog],
      [data-chat-flow],[data-terminal],[data-code-block-banner],[data-sidebar-right-panel],[class*="_sidebarCol"],.dsh-mcs,.dsh-mcs-pop)
      :where(button,[role=button],a[href],select,textarea,input) {
      transition:background-color .16s ease,border-color .18s ease,box-shadow .2s ease,color .14s ease,scale .29s var(--dxk-spring);
    }
    body[data-dxk-material] :is([data-disclosure-header],[data-disclosure-row],[data-process-activity],.dsh-mcs-card-head,
      .dsh-mcs-card,.dsh-mcs-tool,.dsh-mcs-stat,[data-dockkit-tab],[class*="_sidebarCol"] [class*="_sessionRow"]) {
      transition:box-shadow .26s ease,background-color .18s ease,border-color .22s ease,color .16s ease;
    }
    body[data-dxk-material] :is(.dsh-mcs-btn,.dsh-mcs-iconbtn,.dsh-mcs-preset,.dsh-mcs-toolscount--btn,.dsh-mcs-seg button,
      button[class*="_button_"],[data-shortcut-modal] button[class$="Button"],[data-terminal] button,
      [data-code-block-banner] button,[data-document-preview] button,[data-menu-material] button) {
      transition:scale .32s var(--dxk-spring),box-shadow .2s ease,background-color .16s ease,color .16s ease,border-color .17s ease;
    }
    body[data-dxk-material] :is(.dsh-mcs-btn,.dsh-mcs-iconbtn,.dsh-mcs-preset,.dsh-mcs-toolscount--btn,.dsh-mcs-seg button,
      button[class*="_button_"],[data-shortcut-modal] button[class$="Button"],[data-terminal] button,
      [data-code-block-banner] button,[data-document-preview] button,[data-menu-material] button):enabled:active:not([aria-disabled=true],[aria-haspopup]) {
      scale:.957;transition-duration:80ms;transition-timing-function:ease-out;
    }
    body[data-dxk-material] :is([data-disclosure-row],[data-process-activity]):active {
      background-color:var(--dxk-press);transition-duration:70ms;
    }
    body[data-dxk-material] [class*="_switch_"] [class*="_thumb_"],
    body[data-dxk-material] [style*="--dsh-segment-count"] > [class*="_indicator_"] {
      transition:transform .32s var(--dxk-spring),scale .23s var(--dxk-spring),background-color .16s ease;
    }
    body[data-dxk-material] .dsh-mcs-switch i::after {
      transition:left .28s var(--dxk-spring),scale .22s var(--dxk-spring);
    }
    body[data-dxk-material] [class*="_switch_"]:active [class*="_thumb_"],
    body[data-dxk-material] .dsh-mcs-switch:active i::after { scale:1.12 .95 }
    body[data-dxk-material] :is([data-shortcut-modal="settings"] [class$="_options"] > :first-child,.dsh-mcs-body,
      .dsh-mcs-drawer-inner,[data-step-process-content],[data-context-injection-body],[data-system-prompt-body],
      [data-open] > [data-disclosure-header] ~ :not(style,script,[hidden])) {
      animation:dxk-pane-arrive .215s cubic-bezier(.2,.8,.25,1);
    }
    body[data-dxk-material] .dsh-mcs-pop { animation:dxk-menu-in .18s cubic-bezier(.16,.85,.32,1) }
    body[data-dxk-material] :is([data-open] > [data-disclosure-header],[data-process-activity][aria-expanded=true]) {
      animation:dxk-header-light .28s ease-out;
    }
    @keyframes dxk-pane-arrive { from {opacity:.6;translate:0 3px} to {opacity:1;translate:0} }
    @keyframes dxk-header-light { from {background-color:var(--dxk-key)} to {background-color:transparent} }
  }
  @media (prefers-reduced-motion:reduce) {
    body[data-dxk-material] :is(.dsh-mcs,.dsh-mcs-pop,.dsh-mcs-body,.dsh-mcs-drawer-inner,.dsh-mcs-switch i::after),
    body[data-dxk-material] .dsh-mcs :is(button,.dsh-mcs-dot,.dsh-mcs-switch i,.dsh-mcs-chevron) {
      transition:none;animation:none;
    }
  }
  @media (prefers-reduced-transparency:reduce),(forced-colors:active) {
    body:not([data-dxk-translucent])[data-dxk-material] {
      --dxk-cap:linear-gradient(var(--dxk-base),var(--dxk-base));--dxk-sheet:var(--dxk-base);--dxk-output:var(--dxk-base);
      --dxk-floating:var(--dxk-base);--dxk-veil:var(--dxk-base);--dxk-haze:none;
      --dxk-gleam:linear-gradient(transparent,transparent);
    }
  }

  @media (prefers-reduced-transparency:reduce), (forced-colors:active) {
    /* A URL survives forced color adjustment even when the tint gradient does not. */
    body:not([data-dxk-translucent])[data-dxk-wallpaper],body:not([data-dxk-translucent])[data-dxk-material]:not([data-dxk-wallpaper]) {
      background-image:none;
      --dxk-field:var(--dxk-base);
    }
    body:not([data-dxk-translucent])[data-dxk-material][data-dxk-wallpaper] { --dxk-output:var(--dxk-base);--dxk-field:var(--dxk-base) }
    body:not([data-dxk-translucent]):is([data-dxk-material],[data-dxk-wallpaper]) :is([data-shortcut-modal],[data-menu-material],dialog.dxk-history,dialog.dxk-session-confirm) {
      background:var(--dxk-base)!important;backdrop-filter:none!important;
    }
  }
  @media (forced-colors:active) {
    body:is([data-dxk-material],[data-dxk-wallpaper]) :is([data-shortcut-modal],[data-menu-material],dialog.dxk-history,dialog.dxk-session-confirm) {
      background:Canvas!important;outline:1px solid CanvasText;outline-offset:-1px;
    }
  }
  body[data-dxk-ink] {
    color:var(--dxk-ink);
    --dsw-alias-label-primary:var(--dxk-ink);
    --dsw-alias-label-primary-bluish:var(--dxk-ink);
    --dsw-alias-label-secondary:color-mix(in srgb,var(--dxk-ink) 82%,light-dark(#555d6d,#bfc9db));
    --dsw-alias-label-tertiary:color-mix(in srgb,var(--dxk-ink) 66%,light-dark(#555d6d,#bfc9db));
  }
/* Native conversation controls remain reachable in compact and high-contrast layouts. */
body .dxk-dialog-mask {box-sizing:border-box;padding:max(12px,env(safe-area-inset-top)) 14px!important;overscroll-behavior:contain}
body .dxk-dialog-mask > div {overscroll-behavior:contain;scrollbar-gutter:stable}
body .dxk-dialog-mask > div > div:has(> button) {flex-wrap:wrap}
body .dxk-dialog-mask button {min-height:34px;border-radius:10px!important;border-color:light-dark(#27374338,#ffffff40)!important}
body .dxk-dialog-mask button[hidden] {display:none!important}
body .dxk-dialog-mask [role=status]:empty {margin:0!important;min-height:0!important}
body .dxk-dialog-mask [role=status]:focus {outline:none}
body .dxk-dialog-mask [role=status] {overflow-wrap:anywhere}
body .dxk-rewind-popup {overscroll-behavior:contain}
body .dxk-rewind-popup button {min-height:44px;gap:4px!important;line-height:1.5!important}
body .dxk-rewind-popup button span {opacity:.82!important}
body :is(.dxk-rewind-popup,.dxk-dialog-mask) button:focus-visible,body button.dxk-rewind-trigger:focus-visible {
  outline:2px solid var(--dxk-mark,Highlight);outline-offset:-2px
}
body button.dxk-rewind-trigger[aria-expanded="true"] {background:var(--dxk-key-down,light-dark(#13273514,#ffffff1a))!important}
body .dxk-dialog-mask button:enabled:hover {box-shadow:inset 0 0 0 1px currentColor}
body > .dxk-input-feedback {bottom:calc(clamp(28px,11vh,108px) + env(safe-area-inset-bottom,0px));line-height:1.6}
@media (pointer:coarse) {
  body .dxk-dialog-mask button,body .dxk-rewind-popup button {min-height:44px}
  body button.dxk-rewind-trigger {min-height:44px!important;min-width:44px}
}
@media (prefers-reduced-motion:no-preference) {
  body:not([data-dxk-eco]) .dxk-dialog-mask > div,
  body:not([data-dxk-eco]) .dxk-rewind-popup {animation:dxk-confirm-in 130ms cubic-bezier(.21,.77,.25,1)}
  @keyframes dxk-confirm-in {from {opacity:.5;translate:0 3px} to {opacity:1;translate:0}}
}
@media (forced-colors:active) {
  body .dxk-dialog-mask button,body .dxk-rewind-popup button {border:1px solid ButtonText!important}
  body[data-dxk-ink] {--dxk-ink:CanvasText!important}
}
@media (prefers-reduced-transparency:reduce),(forced-colors:active) {
  body[data-dxk-wallpaper]:not([data-dxk-material],[data-dxk-translucent]) {--dxk-face:var(--dxk-base);--dxk-field:var(--dxk-base)}
}
`;

const APPEARANCE_PANEL_STYLES = `
/* The sample uses local artwork, not screenshots of the user's conversations. */
.dxk-appearance {
  container:dxk-ap / inline-size;display:grid;grid-template-columns:minmax(0,1fr);gap:0;min-width:0;
  --ap-accent:light-dark(#12665f,#94e9db);--ap-quiet:light-dark(#4a5c67,#c1ced5);
  --ap-border:light-dark(#21384526,#ceecff29);--ap-field:light-dark(#ffffff99,#0c172136);
  --ap-tint:light-dark(#18756b12,#7df8de15);--ap-focus:light-dark(#006860,#83e1d1);
  --dxk-scenery:url("data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20viewBox=%220%200%20840%20202%22%20preserveAspectRatio=%22xMidYMid%20slice%22%3E%3Cdefs%3E%20%20%3ClinearGradient%20id=%22sky%22%20x2=%220%22%20y2=%221%22%3E%3Cstop%20stop-color=%22%2394c3d4%22/%3E%3Cstop%20offset=%22.53%22%20stop-color=%22%23dae9e1%22/%3E%3Cstop%20offset=%22.72%22%20stop-color=%22%23f5e8cc%22/%3E%3Cstop%20offset=%221%22%20stop-color=%22%23d6e2d2%22/%3E%3C/linearGradient%3E%20%20%3ClinearGradient%20id=%22water%22%20x2=%22.18%22%20y2=%221%22%3E%3Cstop%20stop-color=%22%23bfded6%22/%3E%3Cstop%20offset=%221%22%20stop-color=%22%23438999%22/%3E%3C/linearGradient%3E%20%20%3ClinearGradient%20id=%22hill%22%20x2=%22.08%22%20y2=%221%22%3E%3Cstop%20stop-color=%22%234e929d%22/%3E%3Cstop%20offset=%221%22%20stop-color=%22%2394c0bd%22/%3E%3C/linearGradient%3E%20%20%3ClinearGradient%20id=%22pine%22%20x2=%22.42%22%20y2=%221%22%3E%3Cstop%20stop-color=%22%23256573%22/%3E%3Cstop%20offset=%221%22%20stop-color=%22%23163f54%22/%3E%3C/linearGradient%3E%20%20%3ClinearGradient%20id=%22mist%22%3E%3Cstop%20stop-color=%22%23fff%22%20stop-opacity=%220%22/%3E%3Cstop%20offset=%22.44%22%20stop-color=%22%23fff%22%20stop-opacity=%22.74%22/%3E%3Cstop%20offset=%221%22%20stop-color=%22%23fff%22%20stop-opacity=%220%22/%3E%3C/linearGradient%3E%3C/defs%3E%3Cpath%20fill=%22url%28%23sky%29%22%20d=%22M0%200h840v202H0z%22/%3E%3Ccircle%20fill=%22%23fff6d7%22%20cx=%22664%22%20cy=%2244%22%20r=%2221%22/%3E%3Cpath%20fill=%22url%28%23mist%29%22%20d=%22M456%2074q115-15%20254-2l58%205-311%202zM155%2049l198-9%20102%205-65%203z%22/%3E%3Cpath%20fill=%22%23a1c3c1%22%20d=%22M0%2086L66%2055l52%2014%2036-13%2022%203%2036%2024%2022-4%2055%2016%2052-23%2014%201%2023-11%2026-1%209-5%2047%2013%2060%2029%2056-4%2078-24%2028-15%209%201%2050-27%2066%2030%2053-19v98H0z%22/%3E%3Cpath%20fill=%22url%28%23hill%29%22%20d=%22M0%2038L29%2024l29%2017%2013%202%2021%2017%2013%206%2089%2031%2038%2010%20105-11%20103%2027%20117-17%2032-9%2045-2%2042-17%2028-8%2039-23%2014-4%2022-18%2011-1%209-6%2013%201%2028-10v124H0z%22/%3E%3Crect%20y=%22128%22%20width=%22840%22%20height=%2274%22%20fill=%22url%28%23water%29%22/%3E%3Cpath%20fill=%22%23367780%22%20d=%22M0%2059q16-1%2032%207l56%2025%2025%2011%208%206%20100%2027%2036%205H0zM840%2064l-32%2011-18%2010-24%207-20%2010-58%209-30%2012-88%207h270z%22/%3E%3Cpath%20fill=%22%23fefce5%22%20opacity=%22.65%22%20d=%22M587%20132h79l-39%202h-28zM591%20139l68-1-23%203h-33zM605%20147l28-1%209%202h-36zM586%20152h65l-16%202h-39zM576%20159l86%201-62%202zM638%20170h-59l46-2zM566%20183h84l-58-2zM144%20155l74-1-39%203zM201%20166h63l-42-2zM267%20140l56-1%2012%202zM470%20192l105-2-37%203z%22/%3E%3Cpath%20fill=%22url%28%23pine%29%22%20d=%22M0%2087l39%2017%208-1%2045%2023%2017%209%2041%207%2028%2011-65%202-71%2012-42%2014zM840%2099l-49%206-45%2017-57%2026%2034%202%2045%208%2072%2028z%22/%3E%3Cpath%20fill=%22%23102f42%22%20d=%22M0%20152l81%2013%2032%2014%2033%204%2046%2019H0zM840%20140l-28%209-15%208-29%209-39%202-26%209-34%2010-67%2015h238z%22/%3E%3Cpath%20stroke=%22%23214d62%22%20stroke-linecap=%22round%22%20stroke-width=%221.45%22%20fill=%22none%22%20d=%22M180%2039q7-1%2011%204%202-6%209-7M212%2026q5-1%209%203%201-4%206-5M224%2045q4-1%207%202%202-4%205-4%22/%3E%3C/svg%3E");
  --dxk-paper-grain:url("data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%22112%22%20height=%22112%22%20fill=%22none%22%3E%3Cpath%20d=%22M72%2045l4%200M40%2080l6%20-1M102%2074l3%201M90%2054l3%201M21%2088l4%20-1M45%2069l4%201M16%2077l4%200M91%2060l2%20-1M49%2042l4%200M31%2048l8%201M13%2084l5%200M105%200l5%20-1M24%2034l4%20-1M92%2052l5%20-1M6%2035l7%201M61%2031l5%201M20%2045l8%201M87%2082l2%201M31%2087l4%201M8%2062l1%201M98%2050l6%20-1M65%2035l4%20-1M92%2097l6%20-1M33%2015l7%200M105%200l4%201M74%2061l5%200M32%20111l5%200M13%20101l3%200M25%2027l8%200M57%2070l5%20-1M48%2043l6%20-1M33%20103l6%20-1M0%2081l2%200M47%2084l7%201M39%2098l2%201M59%2075l3%201M77%2058l4%200M76%2056l7%20-1M47%2088l3%200M4%2081l6%201M107%20107l7%200M13%2020l2%201M35%2068l2%20-1M17%205l3%201M31%2059l2%20-1M21%2074l8%201M100%2026l5%200M28%2062l8%20-1M51%2085l1%20-1M3%2096l7%201M88%2072l5%200M50%2028l8%20-1M0%2018l1%20-1M97%2026l4%20-1M91%2010l1%20-1M100%2073l7%20-1M40%2045l4%200M15%2097l8%200M95%2038l5%201M14%205l5%201M76%2026l6%201M51%2022l8%20-1M0%2056l8%201M34%2090l5%20-1M54%2083l5%201M49%20107l3%20-1M33%2044l5%200M21%2080l2%200M68%2069l2%200M32%20107l2%200M28%2014l6%200M20%2042l4%20-1M107%2068l2%200M61%2079l8%201M50%2058l2%200M49%2060l6%200M31%2056l1%201M61%2082l1%20-1M93%20106l1%201M94%2079l3%201M74%2099l4%20-1M16%20104l8%201M93%2070l6%200M63%2046l2%201M79%2021l7%200M17%2083l8%200M53%207l1%201M49%2070l6%20-1M47%2011l3%200M107%2086l3%200M31%2088l8%201M65%2046l8%200M70%2033l6%200M80%2051l7%20-1M110%2052l2%201M26%2022l6%200M35%2022l6%20-1M67%2027l5%200M20%20101l2%200M63%2022l3%200M103%2027l1%201M102%2032l4%201M45%2021l2%200M109%2073l5%200M99%2044l1%200M35%2019l1%20-1M100%2011l4%200M37%2058l6%200M14%2026l6%201M39%2082l4%201M83%2025l6%20-1M101%202l2%20-1M20%2061l6%20-1M100%2073l7%201M65%2039l4%200M96%2027l7%201M89%2055l4%200M33%2088l3%201M108%2026l2%200M47%20101l4%200M18%2042l5%200M28%20109l5%201M76%2081l8%200M20%2036l8%200M100%2055l1%20-1M73%2061l5%201M85%2055l5%20-1M79%2074l4%20-1M73%2089l1%20-1M85%2040l8%201M49%2036l1%20-1M7%2023l6%20-1M4%2090l3%201M81%2040l4%201M92%2096l7%20-1M67%2066l3%20-1M71%2041l3%200M55%2094l3%201M17%2044l2%201M38%2056l4%20-1M24%2049l8%201M35%2071l7%20-1M6%2044l8%201M100%2015l7%20-1M33%2099l2%20-1%22%20stroke=%22%2357513c%22%20stroke-opacity=%22.049%22%20stroke-width=%22.7%22/%3E%3Cpath%20d=%22M111%20107l3%200M81%2016l4%201M34%20107l6%20-1M73%2047l7%20-1M30%2088l2%200M48%203l1%201M87%2051l6%200M1%2094l3%20-1M78%2019l2%200M13%2082l6%200M31%2081l2%20-1M86%2038l5%200M66%20109l7%20-1M62%2047l2%20-1M11%2055l4%200M47%2086l2%20-1M106%2029l8%201M39%2020l7%200M86%2052l7%200M20%205l4%201M40%2059l7%200M67%202l7%201M62%2016l7%200M25%20104l4%20-1M4%20109l2%201M49%2058l4%200M12%208l7%201M85%207l2%20-1M83%2080l5%20-1M107%2074l3%200M46%2029l5%201M104%2060l3%20-1M7%2024l6%201M48%2049l4%201M82%2043l6%200M72%2089l5%200M60%2018l8%200M65%2014l5%200M94%2010l8%200M71%2060l4%201M67%20102l6%20-1M67%20106l3%20-1M34%2041l1%200M100%2098l2%20-1M82%2086l3%201M63%2078l5%20-1M19%2070l4%20-1M78%2068l6%20-1M109%2018l8%200M1%20108l6%201M80%20108l5%200M89%2095l2%201M4%2038l1%20-1M34%2068l3%200M96%2028l6%200M80%2089l3%200M45%2039l2%201M102%2096l2%20-1M65%2035l2%201M27%2059l5%201M55%20111l5%20-1M50%20111l2%201M57%2022l3%201M23%2079l8%20-1M58%2054l8%201M7%2092l5%200M19%2013l6%200M107%2024l5%20-1M60%2083l3%200M68%2033l6%201M69%2048l6%200M55%205l4%201M90%200l2%200M64%2042l7%200M31%20104l8%200M65%2024l8%200M92%2013l5%200M2%2093l3%200M94%2065l7%200M85%2030l1%201M84%2080l4%20-1M54%2093l8%20-1M59%2057l7%200M49%2093l4%200M8%2064l6%200M18%207l5%201M93%2016l8%20-1M87%2029l3%200M29%2099l8%201M30%2030l7%20-1M77%2080l2%201M100%20105l8%20-1M33%201l7%200M27%20109l3%201M11%2086l2%20-1M41%2037l5%201M41%2046l1%200M26%20111l3%20-1M77%2039l6%20-1M100%2061l2%20-1M48%2050l2%200M43%2076l7%20-1M54%2069l6%201M103%20111l1%201M103%2099l7%20-1M86%20102l6%200M14%202l3%20-1M86%2073l1%200M81%20104l7%20-1M39%2054l7%200M10%20104l3%20-1M26%2010l8%201M100%2019l1%201M47%2050l8%20-1M35%2079l1%201M48%2022l2%201M17%2034l4%201M82%20109l5%200M55%2079l1%200M27%2067l2%20-1M15%2036l7%201M51%2063l4%200M86%202l1%200M98%2058l5%200M30%2027l2%201M62%2016l3%200M49%2059l2%200M99%2075l4%20-1M25%2047l7%201M101%2041l5%20-1M43%2066l3%200M85%2094l8%20-1M26%2085l7%20-1M31%2053l6%200M20%2028l5%201M58%2044l1%200M38%2071l1%20-1M38%2097l3%200M12%2088l1%20-1M44%2094l6%200M97%2083l5%201M57%2024l1%201M81%2013l5%201M74%2021l3%20-1M80%2065l1%20-1%22%20stroke=%22%23ffffff%22%20stroke-opacity=%22.095%22%20stroke-width=%22.7%22/%3E%3C/svg%3E");
  line-height:1.5;font-size:13px;overflow-wrap:anywhere;
}
.dxk-appearance *, .dxk-conversations * { box-sizing:border-box }
.dxk-appearance :is(h3,h4,p) { margin:0 }
.dxk-appearance h3 { font-size:18px;font-weight:650;letter-spacing:-.01em }
.dxk-appearance h4 { font-size:14px;font-weight:620 }
.dxk-ap-heading { display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:13px }
.dxk-appearance .dxk-ap-landscape {
  position:relative;isolation:isolate;display:grid;place-items:center;min-width:0;overflow:hidden;
  height:clamp(138px,27cqi,198px);border-radius:16px;
  background:light-dark(#d9e9e9,#203646);
  box-shadow:inset 0 0 0 1px var(--ap-border);
}
.dxk-ap-landscape::before {
  content:"";position:absolute;pointer-events:none;inset:0;z-index:-1;
  background-image:var(--dxk-scenery);background-size:cover;background-position:center;
}
.dxk-ap-landscape::after {
  content:"";position:absolute;inset:0;pointer-events:none;z-index:-1;
  background:light-dark(transparent,#0e202e60)
}
.dxk-ap-landscape[data-style=paper]::after { background:var(--dxk-paper-grain),light-dark(#fceecd38,#25230e65) }
.dxk-ap-landscape[data-style=celadon]::after { background:light-dark(#99fce02e,#04282670) }
.dxk-ap-landscape[data-has-image]::before {
  background-image:linear-gradient(var(--ap-wash),var(--ap-wash)),var(--dxk-sample);
  background-position:var(--ap-position,center);filter:none
}
.dxk-appearance .dxk-ap-landscape[data-has-image]::after { background:transparent }
.dxk-ap-live {
  width:min(69%,380px);min-height:92px;display:flex;gap:14px;flex-direction:column;justify-content:space-between;
  background:var(--dsw-alias-bg-base,Canvas);color:var(--dsw-alias-label-primary,CanvasText);
  border-radius:16px;box-shadow:0 7px 18px -8px #0d243672;
  padding:14px 15px 11px;
}
.dxk-ap-live strong { font-size:14px;font-weight:550;line-height:1.45 }
.dxk-ap-landscape[data-style=glass] .dxk-ap-live {
  background:linear-gradient(134deg,#ffffff78,transparent 36% 74%,#ffffff24),light-dark(#f4fcff88,#102632a8);
  backdrop-filter:blur(5px) saturate(140%);
  box-shadow:inset 1px 1px 1px #fffffff7,inset -1px -1px 1px #ffffffbd,inset 0 -4px 8px #edffff2b,0 10px 20px -9px #081e3399;
}
.dxk-ap-landscape[data-style=frosted] .dxk-ap-live {
  background:var(--dxk-speckle,linear-gradient(transparent,transparent)),light-dark(#f4f9f9d4,#212b33dc);
  backdrop-filter:blur(16px);box-shadow:inset 0 1px 0 #ffffff61,0 7px 18px -10px #081e3359;
}
.dxk-ap-landscape[data-style=celadon] .dxk-ap-live {
  background:linear-gradient(140deg,light-dark(#fff9,#dafff611),transparent 46%),light-dark(#e3f3ef,#173538);
  box-shadow:inset 0 2px 2px #ffffff63,inset 0 -2px 2px #326a6647,0 8px 17px -8px #082e35a1;
}
.dxk-ap-landscape[data-style=paper] .dxk-ap-live {
  border-radius:9px;background:var(--dxk-paper-grain),light-dark(#faf9f2,#272722);
  box-shadow:0 0 0 1px #403f2529,2px 3px light-dark(#edece2,#33342b),0 7px 14px -8px #3333228f;
}
.dxk-ap-live-tools { display:flex;align-items:center;gap:10px;line-height:1 }
.dxk-ap-live-tools i { display:grid;width:22px;height:22px;place-items:center;border-radius:50%;font-style:normal;font-size:15px }
.dxk-ap-live-tools i:first-child { box-shadow:inset 0 0 0 1px currentColor }
.dxk-ap-live-tools i:last-child { margin-inline-start:auto;background:light-dark(#143946,#cae9ef);color:light-dark(white,#123141);font-weight:600 }
.dxk-ap-live-tools span { font-size:11px;font-weight:550 }
.dxk-appearance .dxk-ap-modes {
  display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;margin:11px 0 14px;
}
.dxk-appearance .dxk-ap-modes .dxk-ap-mode {
  position:relative;display:grid;grid-template-rows:auto 1fr;align-items:center;
  grid-template-columns:minmax(0,1fr);min-width:0;gap:6px;padding:4px 4px 7px;text-align:center;
  border-radius:12px;cursor:pointer;background:var(--ap-field);box-shadow:inset 0 0 0 1px var(--ap-border);
}
.dxk-ap-mode strong { font-size:12px;line-height:1.35;font-weight:560;overflow-wrap:anywhere }
.dxk-appearance .dxk-ap-modes .dxk-ap-mode:has(input:checked) {
  color:var(--ap-accent);box-shadow:inset 0 0 0 2px var(--ap-accent);background:var(--ap-tint)
}
.dxk-ap-mode > input {
  appearance:none;position:absolute;z-index:1;top:8px;right:8px;width:16px;height:16px;
  border-radius:50%;cursor:pointer;color:inherit;display:grid;place-items:center;margin:0;
  background:transparent;border:none;
}
.dxk-appearance .dxk-ap-mode > input:checked { background:#11685d;box-shadow:0 0 0 1.5px #fff }
.dxk-ap-mode > input:checked::before {
  content:"";width:4px;height:8px;border:solid #fff;border-width:0 1.7px 1.7px 0;transform:translateY(-1px) rotate(45deg)
}
.dxk-ap-surface { position:relative;display:block;height:clamp(34px,7cqi,54px);overflow:hidden;isolation:isolate;border-radius:8px }
.dxk-ap-surface-default { background:linear-gradient(125deg,#b4c3d5 33%,#e7edf6 33%) }
.dxk-ap-surface-default::after { content:"";position:absolute;left:27%;width:46%;height:65%;top:18%;border-radius:5px;
  background:linear-gradient(90deg,#d4dce8 27%,#fff 27%);box-shadow:0 2px 7px #1b35522b }
.dxk-ap-surface-glass {
  background:radial-gradient(ellipse 75% 152% at 75% 139%,#194d74 28%,#6cacc4 55%,#e2ffff 56%,transparent 59%),
    radial-gradient(ellipse 90% 160% at -2% -70%,#659fb6 49%,white 68%,transparent 69%),#a6cdd9
}
.dxk-ap-surface-glass::before {
  content:"";position:absolute;inset:10% 23%;border-radius:50px;
  background:linear-gradient(138deg,#ffffffa8,transparent 40% 68%,#c0ecff8a);
  box-shadow:inset 1px 1px 1px white,inset -1px -1px 1px #fff9,inset 0 -3px 3px #025a6640,0 4px 6px #00284539
}
.dxk-ap-surface-frosted {background:radial-gradient(ellipse 85% 123% at 94% 105%,#8496b2,transparent 85%),
  radial-gradient(ellipse 100% 115% at -6% -15%,#c6babb,transparent 86%),#e7eaf1 }
.dxk-ap-surface-frosted::after {content:"";position:absolute;inset:0;background:var(--dxk-paper-grain);opacity:.65}
.dxk-ap-surface-celadon {background:radial-gradient(ellipse 95% 164% at 68% -68%,#bcf4df,#78b8b0 68%,#def6e9 70%,transparent 74%),
  linear-gradient(120deg,#519a98,#c1ebdf 57%,#82bdb2)}
.dxk-ap-surface-paper {background:var(--dxk-paper-grain),linear-gradient(145deg,#f2efe6 51%,#d7d0c0 52%,#e8e3d6 57%)}
.dxk-appearance .dxk-ap-setting {
  display:grid;grid-template-columns:minmax(9em,1fr) minmax(0,auto);align-items:center;gap:7px 14px;
  padding:14px 0;border-top:1px solid var(--ap-border);min-width:0;
}
.dxk-appearance .dxk-ap-note { font-size:12px;line-height:1.55;color:var(--ap-quiet);margin-top:3px;max-width:44em }
.dxk-ap-setting :is(h4,p) { overflow-wrap:anywhere }
.dxk-ap-row { display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:flex-end;min-width:0 }
.dxk-appearance .dxk-ap-row > * {min-width:0}
.dxk-appearance .dxk-ap-btn,.dxk-appearance .dxk-ap-select,.dxk-appearance .dxk-ap-hex {
  display:inline-flex;align-items:center;justify-content:center;min-height:34px;padding:5px 12px;min-width:0;
  border:1px solid var(--ap-border);border-radius:10px;font:inherit;font-size:12px;
  background:var(--ap-field);color:inherit;cursor:pointer;line-height:1.45;max-width:100%;text-align:center;
}
.dxk-appearance .dxk-ap-select {text-align:start;padding-inline:9px;font-size:13px}
.dxk-appearance .dxk-ap-hex {width:8em;letter-spacing:.02em;padding-inline:6px;font-variant-numeric:tabular-nums;cursor:text}
.dxk-ap-hex[aria-invalid=true] { outline:2px solid var(--dxk-bad) }
.dxk-appearance .dxk-ap-hex::placeholder { opacity:1;color:var(--ap-quiet) }
.dxk-appearance .dxk-ap-btn {position:relative}
.dxk-appearance .dxk-ap-btn[data-undo] {background:var(--ap-tint);color:var(--ap-accent);border-color:var(--ap-accent)}
.dxk-appearance .dxk-ap-hex-error {grid-column:1/-1;color:var(--dxk-bad);margin:0;font-size:13px;line-height:1.55}
.dxk-appearance .dxk-ap-btn:disabled {cursor:default;opacity:.56}
.dxk-appearance .dxk-ap-color {width:33px;height:33px;padding:3px;border:1px solid var(--ap-border);border-radius:50%;background:var(--ap-field);cursor:pointer}
.dxk-appearance .dxk-ap-color::-webkit-color-swatch-wrapper { padding:0 }
.dxk-appearance .dxk-ap-color::-webkit-color-swatch { border:1px solid var(--ap-border);border-radius:50% }
.dxk-appearance .dxk-ap-color[data-auto]::-webkit-color-swatch { background:currentColor!important }
.dxk-appearance .dxk-ap-file {position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;overflow:hidden}
.dxk-ap-choice { display:inline-flex;gap:3px;padding:3px;border-radius:12px;box-shadow:inset 0 0 0 1px var(--ap-border);background:light-dark(#14273909,#0001) }
.dxk-ap-choice label {flex:1;display:grid;place-items:center;padding:5px 13px;min-width:0;position:relative;cursor:pointer;border-radius:9px;font-size:12px;text-align:center}
.dxk-ap-choice input {position:absolute;opacity:0;width:1px;height:1px}
.dxk-ap-choice label:has(:checked) {background:light-dark(white,#364347);color:var(--ap-accent);font-weight:650;box-shadow:0 1px 4px #06141821}
.dxk-ap-wall-controls {grid-column:1/-1;display:grid;gap:9px;margin-top:6px}
.dxk-ap-tint,.dxk-ap-align {display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:13px}
.dxk-ap-tint input {flex:1;min-width:60px;min-height:28px;accent-color:var(--ap-accent);margin:0}
.dxk-ap-tint output {min-width:3.5em;text-align:end;font-variant-numeric:tabular-nums}
.dxk-ap-align {justify-content:space-between}
.dxk-appearance .dxk-ap-status:not(:empty) {padding:8px 10px;background:var(--ap-tint);border-radius:9px;font-size:13px;grid-column:1/-1}
.dxk-appearance .dxk-ap-status[data-error] {color:var(--dxk-bad)}
.dxk-ap-status:empty,.dxk-appearance [hidden],.dxk-conversations [hidden] {display:none!important}
.dxk-appearance .dxk-ap-paused {display:none}
.dxk-appearance .dxk-ap-transparency {display:none}
.dxk-ap-allow {display:flex;align-items:center;gap:7px;font-size:12px;cursor:pointer;min-height:35px}
.dxk-ap-allow input {flex:none;width:17px;height:17px;margin:0;accent-color:var(--ap-accent)}
@media (prefers-reduced-transparency:reduce) and (forced-colors:none) {
  .dxk-appearance .dxk-ap-transparency {display:grid}
}
.dxk-appearance .dxk-ap-mode:has(:focus-visible),.dxk-appearance .dxk-ap-choice label:has(:focus-visible),
.dxk-appearance .dxk-ap-btn:has(:focus-visible),.dxk-appearance :is(.dxk-ap-btn,.dxk-ap-select,.dxk-ap-color,.dxk-ap-hex):focus-visible {
  outline:2px solid var(--ap-focus);outline-offset:3px
}
.dxk-appearance :is(.dxk-ap-mode,.dxk-ap-choice,.dxk-ap-btn) > input:focus-visible {outline:none}
@container dxk-ap (max-width:490px) {
  .dxk-appearance .dxk-ap-setting {grid-template-columns:minmax(0,1fr);gap:10px}
  .dxk-appearance .dxk-ap-row {justify-content:flex-start}
  .dxk-appearance .dxk-ap-modes {gap:5px}
  .dxk-ap-live {width:min(76%,290px);min-height:84px}
  .dxk-ap-mode > input {right:6px;top:6px;width:14px;height:14px}
  .dxk-ap-choice {width:100%}
}
@container dxk-ap (max-width:360px) {
  .dxk-appearance .dxk-ap-modes {grid-template-columns:repeat(6,minmax(0,1fr));gap:6px;margin-bottom:12px}
  .dxk-appearance .dxk-ap-mode {grid-column:span 2}
  .dxk-appearance .dxk-ap-mode:nth-last-child(-n+2) {grid-column:span 3}
  .dxk-appearance .dxk-ap-landscape {height:123px}
  .dxk-appearance .dxk-ap-heading h3 {font-size:16px}
  .dxk-ap-mode strong {font-size:12px}
}
@container dxk-ap (max-width:230px) {
  .dxk-appearance .dxk-ap-modes {display:flex;flex-direction:column}
  .dxk-appearance .dxk-ap-modes .dxk-ap-mode {grid-template-columns:36px minmax(0,1fr);grid-template-rows:auto;padding:4px 28px 4px 4px;text-align:start}
  .dxk-ap-mode > input {top:calc(50% - 7px);right:8px}
  .dxk-appearance .dxk-ap-live {width:89%;padding:9px}
  .dxk-appearance .dxk-ap-choice label {padding-inline:4px}
  .dxk-ap-live-tools span {display:none}
}
@media (hover:hover) {
  .dxk-appearance .dxk-ap-btn:enabled:hover,.dxk-appearance label.dxk-ap-btn:hover,.dxk-appearance .dxk-ap-mode:hover {background-color:var(--ap-tint)}
}
@media (pointer:coarse) {
  .dxk-appearance .dxk-ap-btn,.dxk-appearance .dxk-ap-select,.dxk-appearance .dxk-ap-choice label,.dxk-appearance .dxk-ap-hex,
  .dxk-appearance :is(.dxk-ap-allow,.dxk-ap-tint input,.dxk-ap-mode) {min-height:44px!important}
  .dxk-appearance .dxk-ap-color {width:44px;height:44px;padding:6px}
  .dxk-appearance .dxk-ap-tint input {touch-action:pan-y}
}
body[data-dxk-eco] .dxk-appearance .dxk-ap-landscape .dxk-ap-live { backdrop-filter:none }
@media (prefers-reduced-transparency:reduce),(forced-colors:active) {
  body:not([data-dxk-translucent]) .dxk-appearance .dxk-ap-landscape[data-has-image]::before {background-image:var(--dxk-scenery)}
  body:not([data-dxk-translucent]) .dxk-appearance .dxk-ap-landscape .dxk-ap-live {background:var(--dxk-face,Canvas);backdrop-filter:none}
  body:not([data-dxk-translucent]) .dxk-appearance .dxk-ap-wall-controls {display:none}
  body:not([data-dxk-translucent]) .dxk-appearance .dxk-ap-paused {display:block;grid-column:1/-1}
}
@media (forced-colors:active) {
  .dxk-appearance .dxk-ap-modes,.dxk-appearance .dxk-ap-choice {display:flex;flex-wrap:wrap}
  .dxk-appearance .dxk-ap-modes .dxk-ap-mode,.dxk-appearance .dxk-ap-choice label {
    display:flex;align-items:center;gap:5px;justify-content:center;padding:6px 8px;border:1px solid ButtonText;border-radius:6px
  }
  .dxk-appearance .dxk-ap-mode input,.dxk-appearance .dxk-ap-choice input {appearance:auto;position:static;width:16px;height:16px;opacity:1}
  .dxk-ap-mode > input:checked::before {content:none}
  .dxk-appearance :is(.dxk-ap-landscape,.dxk-ap-surface) {display:none}
  .dxk-appearance .dxk-ap-color {border:1px solid ButtonText}
}
`;

let lastAppearanceRaw, lastAppearancePrefs;
function readAppearance(requireStorage = false) {
  let raw;
  try { raw = localStorage.getItem(APPEARANCE_KEY); }
  catch {
    if (requireStorage === true) return null;
    return { ...(lastAppearancePrefs || APPEARANCE_DEFAULTS) };
  }
  try {
    if (lastAppearancePrefs && raw === lastAppearanceRaw) return {...lastAppearancePrefs};
    const stored = raw && raw.length < 860000 ? JSON.parse(raw) : null;
    const valid = stored && typeof stored === "object" && !Array.isArray(stored);
    const next = valid ? {
      material:["glass","frosted","celadon","paper"].includes(stored.material) ? stored.material : "default",
      ink:typeof stored.ink === "string" && /^#[a-f\d]{6}$/i.test(stored.ink) ? stored.ink : "",
      image:typeof stored.image === "string" && stored.image.length <= 850000 &&
        /^data:image\/webp;base64,[a-z0-9+/]+={0,2}$/i.test(stored.image) ? stored.image : "",
      tint:Number.isInteger(stored.tint) ? Math.max(40,Math.min(90,stored.tint)) : APPEARANCE_DEFAULTS.tint,
      position:["top","bottom","left","right"].includes(stored.position) ? stored.position : "center",
      eco:stored.eco === true,
      transparency:stored.transparency === true,
    } : {...APPEARANCE_DEFAULTS};
    lastAppearanceRaw = raw;
    lastAppearancePrefs = next;
    return {...next};
  } catch { return {...APPEARANCE_DEFAULTS}; }
}

function readableAppearanceInk(hex, dark) {
  const chosen = hex.slice(1).match(/../g).map(pair => parseInt(pair, 16));
  const background = dark ? [110, 113, 122] : [151, 154, 163];
  const luminance = rgb => rgb.reduce((sum, value, index) => {
    const srgb = value / 255;
    return sum + [0.2126, 0.7152, 0.0722][index] * (srgb <= .04045 ? srgb / 12.92 : ((srgb + .055) / 1.055) ** 2.4);
  }, 0);
  const surface = luminance(background);
  const pole = dark ? 255 : 0;
  for (let mix = 0; mix <= 20; mix++) {
    const rgb = chosen.map(value => Math.round(value + (pole - value) * mix / 20));
    const ink = luminance(rgb);
    const contrast = dark ? (ink + .05) / (surface + .05) : (surface + .05) / (ink + .05);
    if (contrast >= 4.5) return "#" + rgb.map(value => value.toString(16).padStart(2, "0")).join("");
  }
  return dark ? "#ffffff" : "#000000";
}

function applyAppearanceInk(body, ink) {
  body.toggleAttribute("data-dxk-ink", Boolean(ink));
  if (!ink) {
    body.style.removeProperty("--dxk-ink");
    return;
  }
  const light = readableAppearanceInk(ink, false);
  const dark = readableAppearanceInk(ink, true);
  body.style.setProperty("--dxk-ink", `light-dark(${light},${dark})`);
}

// React removes settings and menu portals synchronously. Retire only a blank,
// inert glass silhouette. No UI snapshots, duplicate controls or delayed close.
let releasePortalMotion;
function setPortalMotion(enabled) {
  if (!enabled) {
    releasePortalMotion?.();
    releasePortalMotion = undefined;
    return;
  }
  if (releasePortalMotion || !window.MutationObserver || !window.matchMedia || !document.body.animate) return;
  const body = document.body;
  // Don't replay the entrance when changing materials inside an open window.
  body.querySelector('[data-shortcut-modal="settings"]')?.setAttribute("data-dxk-open","");
  const reduced = window.matchMedia("(prefers-reduced-motion:reduce), (forced-colors:active)");
  // Move only the horizontal rail, never the scroll position of the settings page.
  let railFrame = 0;
  const revealNav = event => {
    if (window.innerWidth > 680 || railFrame ||
        (event && !event.target?.closest?.('[data-shortcut-modal="settings"] > nav'))) return;
    railFrame = window.requestAnimationFrame(() => {
      railFrame = 0;
      const current = body.querySelector('[data-shortcut-modal="settings"] > nav button[aria-current="true"]');
      const rail = current?.parentElement;
      if (!rail || rail.scrollWidth <= rail.clientWidth) return;
      const item = current.getBoundingClientRect(), bounds = rail.getBoundingClientRect();
      if (item.left < bounds.left || item.right > bounds.right) {
        rail.scrollBy({left:item.left - bounds.left + (item.width - bounds.width)/2,
          behavior:event && !reduced.matches ? "smooth" : "instant"});
      }
    });
  };
  body.addEventListener("click",revealNav,true);
  body.addEventListener("focusin",revealNav);

  const tracked = new Map(), ghosts = new Set();
  let pending = 0;
  const clear = () => {
    if (pending) window.cancelAnimationFrame(pending);
    pending = 0;
    observer.disconnect();
    tracked.clear();
    for (const item of ghosts) item.remove();
    ghosts.clear();
  };
  const observer = new MutationObserver(() => {
    for (const [portal, record] of tracked) {
      if (portal.isConnected) continue;
      tracked.delete(portal);
      portal.querySelector("[data-dxk-open]")?.removeAttribute("data-dxk-open");
      const {x,y,width,height,kind} = record;
      if (body.hasAttribute("data-dxk-eco") || reduced.matches || document.hidden || width < 2 || height < 2 || ghosts.size >= 2) continue;
      const ghost = document.createElement("div");
      ghost.setAttribute("data-dxk-exit",kind);
      ghost.setAttribute("aria-hidden","true");
      ghost.inert = true;
      Object.assign(ghost.style,{left:x+"px",top:y+"px",width:width+"px",height:height+"px"});
      body.append(ghost);
      ghosts.add(ghost);
      const done = () => { ghost.remove(); ghosts.delete(ghost); };
      const fade = ghost.animate([
        {opacity:.44,transform:"none"},
        {opacity:0,transform:kind==="menu" ? "scale(.95)" : "translateY(9px) scale(.973)"}
      ],{duration:kind==="menu" ? 108 : 155,easing:"cubic-bezier(.3,0,.55,1)",fill:"forwards"});
      fade.onfinish = fade.oncancel = done;
    }
    if (!tracked.size) observer.disconnect();
  });
  const remember = (target,modal) => {
    if (body.hasAttribute("data-dxk-eco") || reduced.matches || !target?.isConnected) return;
    const portal = modal ? target.parentElement : target;
    if (portal?.parentElement !== body) return;
    const box = target.getBoundingClientRect();
    if (!box.width || !box.height) return;
    tracked.set(portal,{kind:modal ? "window" : "menu",x:box.x,y:box.y,width:box.width,height:box.height});
    observer.observe(body,{childList:true});
  };
  const watch = e => {
    if (e.animationName === "dxk-window-in") { revealNav(); remember(e.target,true); }
    if (e.animationName === "dxk-menu-in") remember(e.target,false);
  };
  // The user can turn effects on or resize the app while Settings is already open.
  const refresh = () => {
    clear();
    revealNav();
    if (reduced.matches) return;
    pending = window.requestAnimationFrame(() => {
      pending = 0;
      remember(body.querySelector('[data-shortcut-modal="settings"]'),true);
    });
  };
  body.addEventListener("animationend",watch);
  window.addEventListener("resize",refresh);
  reduced.addEventListener("change",refresh);
  refresh();
  releasePortalMotion = () => {
    body.removeEventListener("click",revealNav,true);
    body.removeEventListener("focusin",revealNav);
    if (railFrame) window.cancelAnimationFrame(railFrame);
    clear();
    body.querySelector('[data-dxk-open]')?.removeAttribute("data-dxk-open");
    body.removeEventListener("animationend",watch);
    window.removeEventListener("resize",refresh);
    reduced.removeEventListener("change",refresh);
  };
}


// Optical layer only. The editor, selection, hit targets and popover anchors stay unfiltered.
// DSH ships CSS modules independently. Resolve only its marked style tags, including lazy views.
const shellModules = {
  "@deepseek-ai/dsh-client-ui-settings-account/AccountSection.module.css": "_8RVnMG",
  "@deepseek-ai/dsh-client-ui-settings-plugins/PluginsSettingsSection.module.css": "amjGKq",
  "@deepseek-ai/dsh-client-ui-theme/AppearanceRow.module.css": "v01cdW",
  "@deepseek-ai/dsh-client-ui-theme/FontSizeRow.module.css": "_0Fr0Ha",
  "@deepseek-ai/dsh-client-ui-theme/FontFamilyRow.module.css": "Zgph_G",
  "@deepseek-ai/dsh-client-ui-shortcuts/Reference.module.css": "_3Y3Nma",
  "@deepseek-ai/dsh-client-ui-conversation/ContextMeter.module.css": "_2WTFBq",
  "@deepseek-ai/dsh-client-ui-chat/TurnNavigator.module.css": "xpvNua",
  "@deepseek-ai/dsh-client-ui-layout/AppFrame.module.css": "BynINW",
  "@deepseek-ai/dsh-client-ui-sidebar-right/SidebarRight.module.css": "OUqwTW",
  "@deepseek-ai/dsh-client-ui-sidebar-browser/Browser.module.css": "qWvkEq",
  "@deepseek-ai/dsh-client-ui-subagent/SubagentHeaderLineage.module.css": "oXE0lW",
  "@deepseek-ai/dsh-client-ui-subagent/SidebarChat.module.css": "wrucma",
  "@deepseek-ai/dsh-client-ui-trajectory/TrajectoryTable.module.css": "haSm5q",
  "@deepseek-ai/dsh-client-ui-schedule/TaskManagerPage.module.css": "S0jZwq",
  "@deepseek-ai/dsh-client-ui-directory-picker-browse/DirectoryBrowser.module.css": "Fv-y6W",
  "@deepseek-ai/dsh-client-ui-sidebar-files/FilesBody.module.css": "Woyo-G",
  "@deepseek-ai/dsh-client-ui-settings-general/SettingsRoot.module.css": "wCInkW",
  "@deepseek-ai/dsh-client-ui-agent-preset/AgentPresetSection.module.css": "KZf9OG",
  "@deepseek-ai/dsh-client-ui-plugin-manager/PluginManagerPage.module.css": "fO69Vq",
  "@deepseek-ai/dsh-client-ui-jobs/JobListAction.module.css": "foD-wG",
  "@deepseek-ai/dsh-client-ui-subagent/SubagentReadOnlyComposer.module.css": "jIHOOq",
  "@deepseek-ai/dsh-client-ui-plan/PlanPreview.module.css": "KuQXFq",
  "@deepseek-ai/dsh-client-ui-model-selection/ModelSelect.module.css": "wq12jW",
  "@deepseek-ai/dsh-client-ui-workspace/WorkspaceBrowser.module.css": "_9lTDKa",
  "@deepseek-ai/dsh-client-ui-workspace/Rows.module.css": "hIlkoa",
  "@deepseek-ai/dsh-client-ui-input-trigger/MenuView.module.css": "Z9Jnlq",
  "@deepseek-ai/dsh-client-ui-user-questions/QuestionComposer.module.css": "mAtvLq",
  "@deepseek-ai/dsh-client-ui-schedule/ClockPicker.module.css": "_DSe8a",
  "@deepseek-ai/dsh-client-ui-message-feedback/FeedbackDialog.module.css": "FDoH3G",
  "@deepseek-ai/dsh-client-ui-trajectory/TrajectoryToolbar.module.css": "QnvEwG",
  "@deepseek-ai/dsh-client-ui-settings-plugin-inventory/PluginInventorySettingsTab.module.css": "RotMhW",
  "@deepseek-ai/dsh-client-ui-schedule/ScheduleCreateCard.module.css": "QSKnSa",
  "@deepseek-ai/dsh-client-ui-user-questions/PlanReviewPanel.module.css": "P2izSq",
  "@deepseek-ai/dsh-client-ui-approval/ApprovalPanel.module.css": "j_8BDW",
  "@deepseek-ai/dsh-client-ui-tool/AskQuestionCard.module.css": "LqhxcW",
  "@deepseek-ai/dsh-client-ui-deliverables/ChangedFiles.module.css": "kuvljq",
  "@deepseek-ai/dsh-client-ui-attachment/FileCard.module.css": "GjTS2W",
  "@deepseek-ai/dsh-client-ui-settings-account/AccountNotice.module.css": "KrzJGG",
  "@deepseek-ai/dsh-client-ui-tool/ToolDetails.module.css": "pmht6G",
  "@deepseek-ai/dsh-client-ui-conversation/TodoPanel.module.css": "aSus8q",
  "@deepseek-ai/dsh-client-ui-user-questions/QuestionReplyView.module.css": "v1fjQa",
  "@deepseek-ai/dsh-client-ui-conversation/QueueDock.module.css": "v1kfCW",
  "@deepseek-ai/dsh-client-ui-schedule/PickerPopover.module.css": "CVUQCW",
  "@deepseek-ai/dsh-client-ui-goal/GoalBar.module.css": "nJdiTq",
  "@deepseek-ai/dsh-client-ui-workflow-run/WorkflowRunPanel.module.css": "_2Oss8W",
  "@deepseek-ai/dsh-client-ui-attachment/AttachmentRail.module.css": "Mrat-G",
  "@deepseek-ai/dsh-client-ui-attachment/ComposerAttachments.module.css": "srf2qa",
  "@deepseek-ai/dsh-client-ui-settings-models/ModelsSection.module.css": "_3nPmjq",
  "@deepseek-ai/dsh-client-ui-agent-preset/AgentPresetSeat.module.css": "_oGoKq",
  "@deepseek-ai/dsh-client-ui-chat/ChatView.module.css": "xz4KEq",
  "@deepseek-ai/dsh-client-ui-sidebar-terminal/TerminalGuide.module.css": "zpy3TW",
  "@deepseek-ai/dsh-client-ui-deliverables/ReviewTab.module.css": "LFNH1G",
  "@deepseek-ai/dsh-client-ui-permission-presets/PermissionRow.module.css": "_3HsggG",
  "@deepseek-ai/dsh-client-ui-conversation/EnterBehaviorRow.module.css": "mP3ANa",
  "@deepseek-ai/dsh-client-ui-chat/MessageIconActions.module.css": "xD_KDq",
  "@deepseek-ai/dsh-client-ui-schedule/DatePicker.module.css": "LOs-Za",
  "@deepseek-ai/dsh-client-ui-trajectory/TrajectoryTimeline.module.css": "ZNyiNW",
  "@deepseek-ai/dsh-client-ui-sidebar/HeaderLeadingControls.module.css": "DuqLHW",
  "@deepseek-ai/dsh-client-ui-sidebar/SidebarRoot.module.css": "_2H3hWW",
  "@deepseek-ai/dsh-client-ui-conversation/ConversationRoot.module.css": "Dc7zOa",
  // The 0.3 renderer split the file tree and session activity out of their old panes.
  "@deepseek-ai/dsh-client-ui-subagent/SubagentCatalog.module.css": "oXE0lW",
  "@deepseek-ai/dsh-client-ui-jobs/JobActivityViews.module.css": "foD-wG",
  "@deepseek-ai/dsh-client-ui-account-notifications/AccountNotifications.module.css": "KrzJGG",
  "@deepseek-ai/dsh-client-ui-sidebar-files/FileTree.module.css": "dxkTree",
  "@deepseek-ai/dsh-client-ui-session-panel/SessionPanel.module.css": "dxkPanel",
  "@deepseek-ai/dsh-client-ui-session-panel/ActivitySection.module.css": "dxkActivity",
  "@deepseek-ai/dsh-client-ui-session-panel/SessionPanelToggle.module.css": "dxkToggle"
};
const shellFinishCSS = `
/* Keep stationary surfaces passive. Refraction is reserved for the moving lens and popovers. */
body[data-dxk-material] {
  --dxk-rail-fill:light-dark(#ffffff43,#1010142e);
  --dxk-card-sheen:linear-gradient(133deg,light-dark(#ffffff82,#ffffff0d),transparent 33%,transparent 75%,light-dark(#ffffff5e,#ffffff07));
  --dxk-key-light:linear-gradient(150deg,#ffffff4a,transparent 34% 72%,#ffffff0d);
  --dxk-key-drop:inset 0 1px 0 light-dark(#ffffffef,#ffffff57),inset 0 -1px 1px #ffffff24,
    inset 1px 0 1px #ffffff26,inset -1px 0 1px #ffffff16,0 2px 5px -2px #0002,0 5px 12px -7px #0003;
  --dxk-card-edge:inset 0 1px light-dark(#ffffffe0,#ffffff1f),inset 0 0 0 1px light-dark(#ffffff40,#ffffff08),
    0 0 0 .5px #0000000c,0 6px 13px -9px #0002;
  --dxk-caustic:linear-gradient(116deg,#ffffffba,#ffffff1a 16%,#fff0 33%,#ffffff30 59%,#fff0 70%,#ffffffbd);
  --dxk-active-slab:light-dark(#ffffff89,#ffffff1a);
  --dxk-hover-light:light-dark(#ffffffc2,#ffffff19);
  --dxk-pressed:light-dark(#0000000b,#ffffff19);
  --dxk-snap:cubic-bezier(.18,.88,.28,1.18);
  --dxk-key-edge:var(--dxk-key-drop);
  --dxk-cut-line:light-dark(#10101813,#ffffff13);
  --dxk-label-on-glass:light-dark(#41434b,#d3d4d8);
  --dxk-menu-solid:color-mix(in srgb,var(--dxk-base) 88%,transparent);
}
body[data-dxk-material="glass"] {
  --dxk-glint:radial-gradient(ellipse 57% 128% at -3% -14%,light-dark(#fff9,#ffffff14),transparent 76%),
    linear-gradient(132deg,#ffffff07,transparent 46%,transparent 70%,light-dark(#fff5,#ffffff08));
  --dxk-raised:light-dark(#fcfcfdb8,#1a1b20ae);
  --dxk-capsule:radial-gradient(ellipse 59% 56% at 43% -23%,#ffffff37,transparent),
    linear-gradient(148deg,#ffffff26,transparent 34%,transparent 76%,#ffffff14);
}
body[data-dxk-material="frosted"] {
  --dxk-rail-fill:light-dark(#f2f2f6ac,#202024a6);
  --dxk-card-sheen:linear-gradient(160deg,light-dark(#fff4,#ffffff07),transparent 85%);
  --dxk-key-light:linear-gradient(165deg,#ffffff0d,transparent 58%);
  --dxk-active-slab:light-dark(#ffffffe0,#ffffff24);
  --dxk-card-edge:inset 0 0 0 1px light-dark(#00000009,#ffffff0b),0 5px 14px -9px #0002;
  --dxk-key-drop:inset 0 1px 0 light-dark(#fffc,#ffffff18),inset 0 0 0 1px light-dark(#00000009,#ffffff0d),0 1px 4px #00000010;
  --dxk-key-edge:var(--dxk-key-drop);
  --dxk-capsule:var(--dxk-key-light);
  --dxk-hover-light:light-dark(#ffffff80,#ffffff10);
  --dxk-snap:cubic-bezier(.18,.78,.23,1);
  --dxk-lens:blur(28px) saturate(116%);
}
body[data-dxk-ink][data-dxk-material] { --dxk-label-on-glass:var(--dsw-alias-label-secondary) }
body[data-dxk-material] :is([data-menu-material],[role=dialog],._3Y3Nma_dialog,.dsh-mcs-pop) {
  --dsw-alias-menu-group-header-fill:var(--dxk-menu-solid);
}
body[data-dxk-material] [data-menu-material] > [class*="_material_"] {
  background:var(--dxk-speckle),var(--dxk-card-sheen),var(--dxk-raised);
  box-shadow:var(--dxk-key-drop);
}
body[data-dxk-material="glass"]:has(> [data-dxk-optics]) [data-menu-material] > [class*="_material_"],
body[data-dxk-material="glass"]:has(> [data-dxk-optics]) :is(.dsh-mcs-pop,._2WTFBq_panel,.xpvNua_preview) {
  backdrop-filter:blur(17px) saturate(148%) url("#dxk-popover-lens");
}
body[data-dxk-material="glass"] [data-menu-material] > [class*="_material_"]::before,
body[data-dxk-material="glass"] :is(.dsh-mcs-pop,.xpvNua_preview)::after {
  content:"";position:absolute;inset:0;pointer-events:none;border-radius:inherit;
  background:var(--dxk-caustic);padding:1px;opacity:.68;
  mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);
  mask-composite:exclude;
}
body[data-dxk-material] [data-menu-material] :is([role=menuitem],[role=menuitemradio],[role=option]):not([aria-disabled=true]):is(:hover,[data-highlighted],[data-selection-focus]) {
  box-shadow:var(--dxk-rim);background:var(--dxk-card-sheen),var(--dxk-active-slab);
}
body[data-dxk-material] [data-shortcut-modal="settings"] > nav {
  background:var(--dxk-speckle),var(--dxk-card-sheen),var(--dxk-rail-fill);
}
body[data-dxk-material] [data-shortcut-modal="settings"] > nav button,
body[data-dxk-material] .dxkjailbreak-console .dxk-nav[role=tablist] button {
  isolation:isolate;position:relative;overflow:visible;
}
body[data-dxk-material] [data-shortcut-modal="settings"] > nav button[aria-current="true"],
body[data-dxk-material] .dxkjailbreak-console .dxk-nav[role=tablist] button[aria-selected=true] {
  box-shadow:none;background:transparent;animation:none;
  color:var(--dsw-alias-label-primary);font-weight:600;
}
body[data-dxk-material] [data-shortcut-modal="settings"] > nav button[aria-current="true"]::before,
body[data-dxk-material] .dxkjailbreak-console .dxk-nav[role=tablist] button[aria-selected=true]::before {
  content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;border-radius:inherit;
  background:var(--dxk-speckle),var(--dxk-capsule),var(--dxk-active-slab);
  box-shadow:var(--dxk-key-drop);
}
body[data-dxk-material="glass"]:has(> [data-dxk-optics]) [data-shortcut-modal="settings"] > nav button[aria-current="true"]::before,
body[data-dxk-material="glass"]:has(> [data-dxk-optics]) .dxkjailbreak-console .dxk-nav[role=tablist] button[aria-selected=true]::before {
  backdrop-filter:blur(5px) saturate(144%) url("#dxk-pill-lens");
}
body[data-dxk-material] .dxkjailbreak-console .dxk-nav[role=group] { border-radius:21px }
body[data-dxk-material] .dxkjailbreak-console .dxk-nav[role=tablist] {
  overflow:clip;overflow-clip-margin:5px;
}
body[data-dxk-material] .dxkjailbreak-console .dxk-nav[role=group]::before { border-radius:17px }
body[data-dxk-material] .dxkjailbreak-console :is(.dxk-ap-mode,.dxk-ap-block,.dxk-session-filter,.dxk-card,.dxk-history-entry),
body[data-dxk-material] :is(.dsh-mcs-stat,.dsh-mcs-card,.dsh-mcs-drawer) {
  background:var(--dxk-speckle),var(--dxk-card-sheen),var(--dxk-sheet);
  box-shadow:var(--dxk-card-edge);
}
body[data-dxk-material] .dxkjailbreak-console .dxk-ap-mode:has(input:checked) {
  background:var(--dxk-speckle),var(--dxk-key-light),var(--dxk-key);
  box-shadow:inset 0 0 0 1.5px light-dark(#252630a6,#ffffffad),0 4px 14px -7px #0003;
}
body[data-dxk-material] .dxkjailbreak-console .dxk-ap-note { opacity:1;color:var(--dxk-label-on-glass) }
body[data-dxk-material] .dxkjailbreak-console .dxk-ap-btn:disabled { opacity:.70 }
body[data-dxk-material] :is(.dsh-mcs-head,.dxk-ap-heading) { letter-spacing:-.01em }
body[data-dxk-material] :is(.dsh-mcs-stat > strong,.dxk-card,.dxk-version,.dxk-session-time) { font-variant-numeric:tabular-nums }
body[data-dxk-material] .dsh-mcs-card.is-open { box-shadow:var(--dxk-card-edge) }
body[data-dxk-material] .dsh-mcs-card.is-open .dsh-mcs-card-head { background:var(--dxk-cap),var(--dxk-soft) }

/* DSH shell and side panes. Leave hosted web pages and document pixels untouched. */
body[data-dxk-material] :is(.BynINW_centerCol,.OUqwTW_panelBody,.qWvkEq_root,.wrucma_root,
  .haSm5q_split,.S0jZwq_page,.Fv-y6W_dialog,.Woyo-G_root,.Woyo-G_page,.dxkPanel_panel,._3Y3Nma_dialog,
  .wCInkW_panel,.KZf9OG_section,.fO69Vq_page,.foD-wG_menu) {
  --dsw-alias-bg-layer-1:var(--dxk-sheet);
  --dsw-alias-bg-layer-2:var(--dxk-soft);
  --dsw-alias-bg-layer-3:var(--dxk-well);
  --dsw-alias-bg-module-platform:var(--dxk-well);
  --dsw-alias-settings-card-fill:var(--dxk-sheet);
  --dsw-alias-settings-card-stroke:var(--dxk-cut-line);
  --dsw-alias-interactive-bg-hover:var(--dxk-hover);
  --dsw-alias-button-floating-fill:var(--dxk-active-slab);
  --dsh-scrollbar-thumb:light-dark(#20212635,#ffffff39);
  --dsh-scrollbar-thumb-hover:light-dark(#20212660,#ffffff65);
}
body[data-dxk-material] :is(.S0jZwq_page,.S0jZwq_detail,.qWvkEq_root,.haSm5q_split,
  .haSm5q_table,.OUqwTW_panelBody,.jIHOOq_frame,.KuQXFq_document) {
  background:transparent;
}
body[data-dxk-material] .BynINW_frame > :is(.BynINW_sidebarCol,.BynINW_bottomRow,.BynINW_rightbarCol) {
  background:var(--dxk-speckle),var(--dxk-card-sheen),var(--dxk-rail-fill);
  border-color:var(--dxk-cut-line);
}
body[data-dxk-material] :is(.Woyo-G_header,.qWvkEq_toolbar,.S0jZwq_detailTabsBar,
  .Fv-y6W_footerBar,.Fv-y6W_header,._3Y3Nma_footer,.S0jZwq_saveFooter) {
  background:var(--dxk-card-sheen),var(--dxk-soft);border-color:var(--dxk-cut-line);
}
body[data-dxk-material] :is(.S0jZwq_detailNotice,.S0jZwq_saveFailure,.S0jZwq_saveFooter,
  .haSm5q_eventHeader,.haSm5q_overviewHeading) {
  background:var(--dxk-card-sheen),var(--dxk-floating);
}
body[data-dxk-material] :is(.Fv-y6W_column,.Woyo-G_body,._3Y3Nma_list,.S0jZwq_detailScroll,
  .S0jZwq_pageScroll,.haSm5q_tablePane,.wq12jW_groups,.foD-wG_menuBody,._9lTDKa_listArea) {
  scrollbar-color:var(--dsh-scrollbar-thumb) transparent;scrollbar-width:thin;
}
body[data-dxk-material] :is(.Fv-y6W_row,.Woyo-G_row,.dxkTree_row,.hIlkoa_projectRow,.hIlkoa_sessionRow,
  .hIlkoa_searchResultRow,.S0jZwq_row,.foD-wG_rowLine,.dxkActivity_rowLine,.Z9Jnlq_item,._3Y3Nma_rowButton,
  .wq12jW_option,.mAtvLq_option,.Z9Jnlq_crumb) {
  border-radius:11px;
}
body[data-dxk-material] :is(.hIlkoa_sessionRow.hIlkoa_selected,.hIlkoa_sessionRow.hIlkoa_menuOpen,
  .Fv-y6W_rowSelected,.S0jZwq_selectedRow,.S0jZwq_filterTabActive,
  .Z9Jnlq_active,.wq12jW_optionActive,.mAtvLq_optionSelected,.KZf9OG_cardActive,
  ._DSe8a_selected,.FDoH3G_chipActive) {
  background:var(--dxk-capsule),var(--dxk-active-slab);box-shadow:var(--dxk-card-edge);
}
body[data-dxk-material] :is(._9lTDKa_searchExpanded,.hIlkoa_renameInput,.qWvkEq_address,.S0jZwq_searchField,
  .S0jZwq_instruction,.S0jZwq_zoneSearch,.QnvEwG_search,._3Y3Nma_searchField,
  .Fv-y6W_pathInput,.Fv-y6W_createInput,.wq12jW_searchRow,.RotMhW_search,
  .FDoH3G_detail,.mAtvLq_customBlock) {
  border-radius:12px;border-color:var(--dxk-hair);
  background:var(--dxk-well);box-shadow:inset 0 1px 3px #0000000d,inset 0 0 0 1px var(--dxk-cut-line);
}
body[data-dxk-material] :is(.wq12jW_searchRow,.RotMhW_search,._3Y3Nma_searchField,
  .S0jZwq_searchField,.QnvEwG_search) :is(input,input:focus){
  background-color:transparent;box-shadow:none;border-color:transparent;
}
body[data-dxk-material] :is(.wq12jW_searchRow,.RotMhW_search,._3Y3Nma_searchField,
  .S0jZwq_searchField,.QnvEwG_search,.qWvkEq_addressBox,._9lTDKa_search):focus-within {
  border-radius:12px;box-shadow:0 0 0 1px var(--dxk-mark),0 0 0 3px var(--dxk-focus-halo);
}
body[data-dxk-material] :is(.S0jZwq_ruleCard,.S0jZwq_ruleRows,.S0jZwq_retentionRule,.S0jZwq_notice,
  .S0jZwq_recordsPanel,.S0jZwq_delivery,.QSKnSa_card,.P2izSq_card,
  .j_8BDW_card,.mAtvLq_card,.LqhxcW_card,.KuQXFq_card,.kuvljq_card,
  .GjTS2W_card:not(.GjTS2W_failed),.KrzJGG_card,.pmht6G_root,.aSus8q_root,
  .KZf9OG_viewerCode,.haSm5q_promptDiff,.haSm5q_programPanel,
  .haSm5q_assistantOutput,.haSm5q_schema,._3Y3Nma_inlineEditor,.foD-wG_panel,
  .v1fjQa_details,.v1kfCW_file,.RotMhW_cardDetails) {
  border-radius:15px;border-color:var(--dxk-cut-line);
  background:var(--dxk-speckle),var(--dxk-card-sheen),var(--dxk-sheet);
  box-shadow:var(--dxk-card-edge);
}
body[data-dxk-material] :is(.mAtvLq_card,.P2izSq_card,.j_8BDW_card,
  .aSus8q_root,.Fv-y6W_loadingFloat,.kuvljq_preview,.xpvNua_preview,
  ._2WTFBq_panel,.CVUQCW_panel,.S0jZwq_zoneMenu) {
  background:var(--dxk-speckle),var(--dxk-card-sheen),var(--dxk-raised);
  box-shadow:var(--dxk-key-drop),var(--dxk-depth);border-radius:18px;
}
body[data-dxk-material] :is(.Fv-y6W_loadingFloat,.kuvljq_preview,.xpvNua_preview,
  ._2WTFBq_panel,.CVUQCW_panel,.S0jZwq_zoneMenu):not([data-menu-material]) {
  backdrop-filter:var(--dxk-haze);
}
body[data-dxk-material] :is(.v1kfCW_panel,.nJdiTq_bar)::before { background:var(--dxk-speckle),var(--dxk-cap),var(--dxk-raised);box-shadow:var(--dxk-rim) }
body[data-dxk-material] :is(.v1kfCW_header,.aSus8q_header,._2Oss8W_runHeader,
  .mAtvLq_header,.kuvljq_header,.haSm5q_overviewPreview) {
  background:var(--dxk-cap);border-radius:12px;
}
body[data-dxk-material] :is(.v1kfCW_thumb,.Mrat-G_thumbnail,.GjTS2W_icon,.srf2qa_thumbnail) {
  border-radius:10px;box-shadow:var(--dxk-rim);
}
body[data-dxk-material] :is(.KZf9OG_card:not(.KZf9OG_cardBroken),._3nPmjq_rowCard,
  .RotMhW_card,.fO69Vq_card,._3nPmjq_addCard,._3nPmjq_setupCard) {
  background:var(--dxk-speckle),var(--dxk-card-sheen),var(--dxk-sheet);box-shadow:var(--dxk-card-edge);
}
/* Plugin manager. A group supplies spacing only, each package owns one surface. */
body[data-dxk-material] [data-plugin-panel] {
  container:dxk-plugins / inline-size;
  gap:26px;
  & > :is(.fO69Vq_pageHead,.fO69Vq_installedPanel) { min-width:0;box-sizing:border-box;flex-shrink:0 }
  & .fO69Vq_installedPanel { gap:26px }
  & [data-plugin-group] {
    background:none;box-shadow:none;border:0;border-radius:0;gap:10px;min-width:0;
  }
  & .fO69Vq_groupHead { min-height:24px;justify-content:space-between }
  & .fO69Vq_groupTitle { font-weight:600;min-width:0;overflow-wrap:anywhere }
  & .fO69Vq_groupMore { color:var(--dxk-label-on-glass);border-radius:9px;padding-inline:8px 4px }
  & .fO69Vq_cards { gap:9px;min-width:0 }
  & .fO69Vq_cards > .fO69Vq_card {
    box-sizing:border-box;margin:0;min-width:0;border-radius:16px;
    background:var(--dxk-speckle),var(--dxk-card-sheen),var(--dxk-sheet);
    box-shadow:inset 0 0 0 1px var(--dxk-cut-line),var(--dxk-card-edge);
  }
  & .fO69Vq_cardHead { min-width:0;gap:14px;padding:12px 16px 12px 14px }
  & .fO69Vq_cardIcon {
    box-sizing:border-box;width:44px;height:44px;border:0;border-radius:13px;
    background:var(--dxk-key-light),var(--dxk-soft);box-shadow:var(--dxk-rim);
  }
  & .fO69Vq_cardIcon > :is(img,svg) { max-width:100%;max-height:100% }
  & .fO69Vq_titleRow { gap:4px 8px }
  & .fO69Vq_cardTitle { min-width:0;font-weight:600 }
  & .fO69Vq_cardOpen::after { border-radius:16px }
  & .fO69Vq_cardDesc { color:var(--dxk-label-on-glass);overflow-wrap:anywhere;text-wrap:pretty;-webkit-line-clamp:2 }
  & .fO69Vq_cardEnd { align-self:center }
  & .fO69Vq_toolbar { gap:10px;max-width:100%;-webkit-app-region:no-drag }
  & .fO69Vq_toolbar .fO69Vq_iconButton { width:32px;height:32px;border-radius:10px;color:var(--dxk-label-on-glass) }
  & .fO69Vq_addGroup {
    display:inline-flex;gap:0;align-items:stretch;min-width:0;max-width:100%;
    background:var(--dxk-speckle),var(--dxk-key-light),var(--dxk-active-slab);
    color:var(--dsw-alias-label-primary);border-radius:12px;box-shadow:var(--dxk-key-drop),inset 0 0 0 1px var(--dxk-hair);
  }
  & .fO69Vq_addGroup button:is(.fO69Vq_addPrimary,.fO69Vq_addMore) {
    box-sizing:border-box;height:34px;min-height:34px;min-width:0;margin:0;border:0;
    color:inherit;background:transparent;box-shadow:none;scale:1;
    -webkit-app-region:no-drag;touch-action:manipulation;
  }
  & .fO69Vq_addGroup button.fO69Vq_addPrimary { padding:0 13px;gap:6px;border-radius:12px 0 0 12px;font-weight:550 }
  & .fO69Vq_addGroup button.fO69Vq_addMore {
    width:34px;flex:none;padding:0;border-radius:0 12px 12px 0;position:relative;
  }
  & .fO69Vq_addGroup .fO69Vq_addMore::before {
    content:"";position:absolute;inset:8px auto 8px 0;width:1px;
    background:var(--dxk-hair);pointer-events:none;
  }
  & .fO69Vq_addGroup button:enabled:is(:hover,[aria-expanded=true]) { background:var(--dxk-hover-light) }
  & .fO69Vq_addGroup button:enabled:active { background:var(--dxk-pressed) }
  & .fO69Vq_addGroup button:focus-visible,
  & .fO69Vq_cardOpen:focus-visible::after { outline:2px solid var(--dsw-focus-ring-color,Highlight);outline-offset:-3px }
  & .fO69Vq_cards > .fO69Vq_card[data-plugin-highlight] { outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px }
  @media (hover:hover) {
    & .fO69Vq_cards > .fO69Vq_cardLink:hover { background-color:var(--dxk-hover-light) }
  }
  @media (prefers-reduced-motion:no-preference) {
    & .fO69Vq_cardLink,& .fO69Vq_addGroup button { transition:background-color .14s ease }
  }
}
@media (prefers-reduced-transparency:no-preference) and (forced-colors:none) {
  body[data-dxk-material="glass"] [data-plugin-group] .fO69Vq_cardLink { backdrop-filter:blur(6px) saturate(120%) }
  body[data-dxk-material="frosted"] [data-plugin-group] .fO69Vq_cardLink { backdrop-filter:blur(14px) saturate(108%) }
  body[data-dxk-material] .BynINW_frame:is([data-animating],[data-dragging]) [data-plugin-group] .fO69Vq_cardLink { backdrop-filter:none }
}
@container dxk-plugins (max-width:460px) {
  body[data-dxk-material] [data-plugin-panel] {
    & .fO69Vq_pageHead { gap:10px;align-items:center }
    & .fO69Vq_toolbar { flex-wrap:wrap;gap:8px }
    & .fO69Vq_cardHead { padding:11px;gap:10px }
    & .fO69Vq_cardIcon { width:36px;height:36px;border-radius:11px }
    & .fO69Vq_cardDesc { font-size:12px;line-height:18px;-webkit-line-clamp:3 }
    & .fO69Vq_cardTitle { white-space:normal;overflow-wrap:anywhere }
    & .fO69Vq_statusTag { max-width:100%;height:auto;min-height:18px;white-space:normal;overflow-wrap:anywhere }
    & .fO69Vq_titleRow { gap:4px 6px }
  }
}
body[data-dxk-material] :is(.foD-wG_kind,.foD-wG_chevronBox,._3Y3Nma_keyBadge,._3Y3Nma_unbound,
  ._3Y3Nma_recorder,.S0jZwq_ruleIntervalStepper,.v1kfCW_count,._oGoKq_seat,.FDoH3G_chip) {
  background:var(--dxk-key-light),var(--dxk-key);box-shadow:var(--dxk-rim);border-color:var(--dxk-cut-line);
}
body[data-dxk-material] :is(._3Y3Nma_keyBadge,._3Y3Nma_unbound) {
  border-radius:7px;font-variant-numeric:tabular-nums;box-shadow:inset 0 1px #ffffff26,0 1px 0 var(--dxk-hair);
}
body[data-dxk-material] :is(._9lTDKa_emptyAction,._3Y3Nma_button,.Fv-y6W_footerAction,
  .S0jZwq_newButton,.xz4KEq_toBottom,.Mrat-G_arrow,.S0jZwq_pickerTrigger,
  .zpy3TW_trigger,.KuQXFq_cardOpen,.LFNH1G_selectorButton,._3HsggG_selector,.mP3ANa_selector) {
  border-color:var(--dxk-cut-line);box-shadow:var(--dxk-key-drop);
}
body[data-dxk-material] :is(.xD_KDq_action,.Mrat-G_remove,.S0jZwq_detailIconButton,
  ._3Y3Nma_close,.Fv-y6W_crumb,.Fv-y6W_showHiddenToggle,.Woyo-G_tool,
  .qWvkEq_tool,.QnvEwG_action,.QnvEwG_toggle,.LOs-Za_nav,.LOs-Za_cell,
  .OUqwTW_iconButton,.nJdiTq_iconBtn,.v1kfCW_action,.wq12jW_searchClear) { border-radius:10px }
body[data-dxk-material] :is(.haSm5q_programSource,.haSm5q_toolCatalogDefinition,
  .haSm5q_details,.S0jZwq_readonlyPrompt,.S0jZwq_savedPrompt,.RotMhW_cardIdentity) {
  background-color:var(--dxk-soft);border-color:var(--dxk-cut-line);
}
body[data-dxk-material] .haSm5q_programSource { --dsw-alias-bg-layer-1:transparent }
body[data-dxk-material] .ZNyiNW_root { background:var(--dxk-soft);border-color:var(--dxk-hair) }
body[data-dxk-material] :is(.wq12jW_search,._9lTDKa_searchInput,._3Y3Nma_search) { background-color:transparent }
body[data-dxk-material] :is(.wq12jW_cell,.RotMhW_cardMainRow,._3nPmjq_field,
  .KZf9OG_cardMain,.S0jZwq_rowContent,.mAtvLq_optionCopy) { min-width:0 }
body[data-dxk-material] :is(.KZf9OG_cardDesc,.S0jZwq_rowSummary,.RotMhW_cardDescription,
  .mAtvLq_description,._3Y3Nma_settingDescription) { overflow-wrap:anywhere;text-wrap:pretty }
body[data-dxk-material] .S0jZwq_page { container:dxk-tasks / inline-size }
@container dxk-tasks (max-width:550px) {
  body[data-dxk-material] :is(.S0jZwq_filters,.S0jZwq_creationActions,.S0jZwq_detailActions) {
    flex-wrap:wrap;gap:6px;max-width:100%;
  }
  body[data-dxk-material] .S0jZwq_filterTabs { max-width:100%;overflow-x:auto;scrollbar-width:thin }
  body[data-dxk-material] .S0jZwq_filterTab { white-space:nowrap;flex-shrink:0 }
}

/* Motion is applied to controls and their specular reflection. Never animate text or scroll geometry. */
@media (hover:hover) {
  body[data-dxk-material] :is(.xD_KDq_action,.v1kfCW_action,.Mrat-G_remove,
    .qWvkEq_tool,.Woyo-G_tool,.LOs-Za_nav,.OUqwTW_iconButton,.S0jZwq_detailIconButton,
    .nJdiTq_iconBtn,._3Y3Nma_close,.QnvEwG_action,.QnvEwG_toggle,.DuqLHW_iconButton,
    .hIlkoa_iconButton,._2H3hWW_iconButton,.wq12jW_searchClear):hover:enabled:not([aria-disabled=true],[data-unavailable]) {
    box-shadow:var(--dxk-rim);background:var(--dxk-key-light),var(--dxk-control-fill);
  }
  body[data-dxk-material] :is(.S0jZwq_row,.Fv-y6W_row,.Woyo-G_row,.dxkTree_row,.hIlkoa_sessionRow,
    .hIlkoa_searchResultRow,.hIlkoa_projectRow,.mAtvLq_option,.KZf9OG_card:not(.KZf9OG_cardBroken),
    .wq12jW_option,._3Y3Nma_rowButton,.Z9Jnlq_item,._DSe8a_option):hover:not([aria-disabled=true],:disabled,[aria-selected=true]) {
    background-color:var(--dxk-hover);
  }
  body[data-dxk-material="glass"] :is(.hIlkoa_projectRow,.hIlkoa_sessionRow,.Woyo-G_row,.dxkTree_row,.dsh-mcs-card-head,
    [data-menu-material] [role^="menuitem"],[data-model-id][data-provider-id],[data-disclosure-row][data-expandable],
    [data-sidebar-right-guide-entry]):hover:not([aria-disabled=true],:disabled) {
    background-image:radial-gradient(ellipse 130px 46px at var(--dxk-spot,50% 0%),var(--dxk-hover-light),transparent),
      radial-gradient(ellipse 19% 1.5px at var(--dxk-ray,50%) 0%,#ffffff89,transparent);
  }
  body[data-dxk-material] .hIlkoa_sessionRow.hIlkoa_selected:hover { background-color:var(--dxk-active-slab) }
  body[data-dxk-material] :is(._3Y3Nma_keyBadge,._3Y3Nma_button,.S0jZwq_filterTab,
    .S0jZwq_pickerTrigger,.S0jZwq_newButton,.KuQXFq_cardOpen,
    .Fv-y6W_footerAction,.mP3ANa_selector):hover:not(:disabled) {
    box-shadow:var(--dxk-key-drop);
  }
}
body[data-dxk-material] :is(.wCInkW_navCell,._3Y3Nma_rowButton,.S0jZwq_row,
  .Fv-y6W_row,.hIlkoa_sessionRow,.hIlkoa_projectRow,.Woyo-G_row,.dxkTree_row,.Z9Jnlq_item,
  ._2H3hWW_panelRow,.mAtvLq_option,.wq12jW_option):focus-visible {
  outline:1.5px solid var(--dxk-mark);outline-offset:-2px;
}
@media (prefers-reduced-motion:no-preference) {
  body[data-dxk-material] :is(.xD_KDq_action,.v1kfCW_action,.qWvkEq_tool,.LOs-Za_nav,.Woyo-G_tool,
    .OUqwTW_iconButton,.nJdiTq_iconBtn,._2H3hWW_iconButton,.DuqLHW_iconButton,.hIlkoa_iconButton,
    .Fv-y6W_crumb,.Fv-y6W_footerAction,._3Y3Nma_close,.S0jZwq_pickerTrigger,.S0jZwq_newButton,
    .S0jZwq_detailIconButton,._3Y3Nma_button,.wq12jW_searchClear,.QnvEwG_action,._9lTDKa_emptyAction,
    .S0jZwq_filterTab,.Fv-y6W_showHiddenToggle,.S0jZwq_detailTab,.foD-wG_trigger,.dxkToggle_trigger,
    .LFNH1G_selectorButton,.srf2qa_remove) {
    transition:scale .3s var(--dxk-snap),box-shadow .19s ease,background-color .14s ease,border-color .16s ease,color .13s ease;
  }
  body[data-dxk-material] :is(.xD_KDq_action,.v1kfCW_action,.qWvkEq_tool,.Woyo-G_tool,.OUqwTW_iconButton,
    .LOs-Za_nav,._2H3hWW_iconButton,.nJdiTq_iconBtn,._3Y3Nma_close,.S0jZwq_detailIconButton,.hIlkoa_iconButton,
    .wq12jW_searchClear,.QnvEwG_action,.srf2qa_remove):enabled:active:not([aria-disabled=true],[aria-haspopup]) {
    scale:.883;transition-duration:75ms;transition-timing-function:ease-out;
  }
  body[data-dxk-material] :is(.Fv-y6W_crumb,.Fv-y6W_footerAction,._3Y3Nma_button,.S0jZwq_newButton,
    .S0jZwq_filterTab,.S0jZwq_detailTab,._9lTDKa_emptyAction):enabled:active:not([aria-disabled=true],[aria-haspopup]) {
    scale:.965;transition-duration:85ms;transition-timing-function:ease-out;
  }
  body[data-dxk-material] :is(.Fv-y6W_row,.mAtvLq_option,.S0jZwq_row,.Z9Jnlq_item,
    .wq12jW_option,._3Y3Nma_rowButton,.S0jZwq_searchField,.wq12jW_searchRow,
    ._3Y3Nma_searchField,.qWvkEq_address,.KZf9OG_card,.hIlkoa_projectRow,.Mrat-G_thumbnail) {
    transition:background-color .16s ease,border-color .15s ease,box-shadow .23s ease;
  }
  body[data-dxk-material] :is(.foD-wG_chevron,.dxkActivity_chevron,.hIlkoa_arrow,.RotMhW_chevron,.aSus8q_chevron,.wq12jW_chevron) {
    transition:transform .255s var(--dxk-snap);
  }
  body[data-dxk-material] :is(.CVUQCW_panel,._2WTFBq_panel,.xpvNua_preview,.Fv-y6W_loadingFloat,
    .kuvljq_preview):not([data-menu-material]) { animation:dxk-pane-arrive .2s ease-out }
  body[data-dxk-material] :is(.S0jZwq_tabBody,._3Y3Nma_inlineEditor,.v1fjQa_details,.aSus8q_body,
    .RotMhW_cardDetails,.S0jZwq_deliveryHistory,.KuQXFq_document) {
    animation:dxk-appear-soft .19s ease-out;
  }
  @keyframes dxk-appear-soft { from { opacity:.52 } to { opacity:1 } }
}
@media (prefers-reduced-transparency:reduce),(forced-colors:active) {
  body:not([data-dxk-translucent])[data-dxk-material] {
    --dxk-active-slab:light-dark(#e8e9eb,#434348);--dxk-rail-fill:var(--dxk-base);--dxk-key:var(--dxk-base);
    --dxk-card-sheen:linear-gradient(transparent,transparent);--dxk-capsule:linear-gradient(transparent,transparent);
  }
}
@media (forced-colors:active) {
  body[data-dxk-material] :is([aria-selected=true],[aria-current=true],[aria-pressed=true],.hIlkoa_selected,.Fv-y6W_rowSelected) {
    outline:1px solid Highlight;outline-offset:-2px;
  }
}

/* Longer selections keep a low-contrast centre. */
body[data-dxk-material] :is(.hIlkoa_sessionRow.hIlkoa_selected,.hIlkoa_sessionRow.hIlkoa_menuOpen,
  .Fv-y6W_rowSelected,.S0jZwq_selectedRow,.Z9Jnlq_active,
  .wq12jW_optionActive,.mAtvLq_optionSelected) {
  background:var(--dxk-speckle),var(--dxk-card-sheen),var(--dxk-active-slab);
  box-shadow:var(--dxk-card-edge);
}
body[data-dxk-material] .S0jZwq_pageHeading { margin-bottom:18px }
body[data-dxk-material] .S0jZwq_filterTabs {
  gap:3px;padding:4px;border-radius:18px;background:var(--dxk-well);
  box-shadow:inset 0 1px 2px #00000014,inset 0 0 0 .5px var(--dxk-cut-line);
}
body[data-dxk-material] .S0jZwq_filterTab { color:var(--dsw-alias-label-secondary);padding-inline:13px }
body[data-dxk-material] .S0jZwq_filterTabActive { color:var(--dsw-alias-label-primary);box-shadow:var(--dxk-key-drop) }
body[data-dxk-material] .S0jZwq_filters > .S0jZwq_searchField {
  min-width:0;flex:0 1 230px;margin:0 0 0 auto;box-sizing:border-box;
}
body[data-dxk-material] .S0jZwq_searchField input { min-width:0;width:100% }
body[data-dxk-material] .S0jZwq_listRows {
  padding:6px;gap:4px;box-sizing:border-box;border-radius:20px;
  background:var(--dxk-speckle),var(--dxk-card-sheen),var(--dxk-soft);
  box-shadow:var(--dxk-card-edge);
}
body[data-dxk-material] .S0jZwq_row {
  box-sizing:border-box;border-radius:15px;padding:12px 14px;
}
body[data-dxk-material] .S0jZwq_rowSummary { color:var(--dxk-label-on-glass);font-variant-numeric:tabular-nums }
@container dxk-tasks (max-width:590px) {
  body[data-dxk-material] .S0jZwq_filters > .S0jZwq_searchField { flex-basis:100%;margin:0 }
  body[data-dxk-material] .S0jZwq_filterTabs { flex-wrap:nowrap;box-sizing:border-box }
  body[data-dxk-material] .S0jZwq_pageContent { padding-inline:16px }
  body[data-dxk-material] .S0jZwq_filterTab { padding-inline:10px }
}
body[data-dxk-material] .QnvEwG_root {
  background:var(--dxk-speckle),var(--dxk-cap),var(--dxk-floating);
  border-color:var(--dxk-cut-line);backdrop-filter:var(--dxk-haze);
}

body[data-dxk-material] .Dc7zOa_header:not(.Dc7zOa_headerBlank) {
  background:var(--dxk-speckle),var(--dxk-card-sheen),linear-gradient(180deg,var(--dxk-soft),transparent);
  border-color:var(--dxk-cut-line);
}
body[data-dxk-material] .Dc7zOa_tab:after { border-radius:4px }
body[data-dxk-material] .Dc7zOa_tabActive:after {
  box-shadow:0 -2px 8px var(--dxk-focus-halo);
}
body[data-dxk-material] :is(.xD_KDq_actions,.xD_KDq_action) { border-radius:11px }
body[data-dxk-material] [data-content-phase="active"] [data-composer-seat] {
  background:linear-gradient(180deg,transparent,var(--dxk-field) 56%,var(--dxk-veil) 100%);
}
body[data-dxk-material] [data-composer-card] [data-composer-chip] {
  border-color:var(--dxk-cut-line);border-radius:9px;
}
body[data-dxk-material] [data-composer-card] [data-composer-input] {
  caret-color:var(--dsw-alias-state-business-primary);text-decoration-skip-ink:auto;
}
body[data-dxk-material] .Dc7zOa_tab:focus-visible {
  outline:1.5px solid var(--dxk-mark);outline-offset:2px;border-radius:4px;
}
@media (prefers-reduced-motion:no-preference) {
  body[data-dxk-material] :is(.srf2qa_remove,.Mrat-G_remove) {
    transition-property:opacity,scale,background-color,box-shadow;
  }
  body[data-dxk-material] .Dc7zOa_tabActive:after { animation:dxk-tab-arrive .28s var(--dxk-snap) }
  @keyframes dxk-tab-arrive { from {scale:.45 1;opacity:.25} to {scale:1;opacity:1} }
}

/* Settings controls. Apply one surface to each interactive element, not to its layout wrappers. */
body[data-dxk-material] {
  --dxk-rule:light-dark(#15182524,#ffffff30);
  --dxk-table-wash:color-mix(in srgb,var(--dxk-base) 42%,var(--dxk-sheet));
}
body[data-dxk-material="frosted"] {
  --dxk-rule:light-dark(#17192821,#ffffff25);
  --dxk-table-wash:color-mix(in srgb,var(--dxk-base) 62%,var(--dxk-sheet));
}
body[data-dxk-material] [data-shortcut-modal="settings"] {
  & :is(button[class$="_selector"],.RotMhW_switcher,._3Y3Nma_button,._0Fr0Ha_stepper,._0Fr0Ha_expander,.v01cdW_themeCube) {
    box-sizing:border-box;max-width:100%;border:1px solid var(--dxk-rule);border-radius:12px;
    background:var(--dxk-speckle),var(--dxk-capsule),var(--dxk-control-fill);
    box-shadow:var(--dxk-key-drop);color:var(--dsw-alias-label-primary,CanvasText);
    -webkit-tap-highlight-color:transparent;
    &:focus-visible {
      outline:2px solid var(--dxk-mark);outline-offset:2px;
    }
    @media (prefers-reduced-motion:no-preference) {
      transition:background-color .16s,border-color .16s,box-shadow .2s,scale .21s var(--dxk-snap);
    }
  }
  & :is(button[class$="_selector"],.RotMhW_switcher,._3Y3Nma_button,._0Fr0Ha_expander,.v01cdW_themeCube) {
    @media (hover:hover) {
      &:enabled:hover { background-color:var(--dxk-active-slab);border-color:color-mix(in srgb,currentColor 27%,transparent) }
    }
    &:enabled:active { background-color:var(--dxk-pressed) }
    @media (prefers-reduced-motion:no-preference) {
      &:enabled:active { scale:.974;transition-duration:85ms }
    }
    &:is([aria-expanded=true],[aria-pressed=true]) {
      background-color:var(--dxk-active-slab);border-color:color-mix(in srgb,currentColor 54%,transparent);
      box-shadow:var(--dxk-key-drop),inset 0 0 0 .5px color-mix(in srgb,currentColor 22%,transparent);
    }
  }
  & button[class$="_selector"] {
    flex:none;min-height:36px;height:auto;padding:6px 13px;justify-content:space-between;gap:10px;
    white-space:normal;overflow-wrap:anywhere;line-height:1.45;
  }
  & :is(button[class$="_selector"],.RotMhW_switcher) > svg {
    flex:none;opacity:.78;
    @media (prefers-reduced-motion:no-preference) { transition:rotate .22s var(--dxk-snap) }
  }
  & :is(button[class$="_selector"],.RotMhW_switcher)[aria-expanded=true] > svg { rotate:180deg }
  & .v01cdW_cubeRow { display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px }
  & .v01cdW_themeCube {
    position:relative;padding:14px 6px;min-width:0;gap:6px;line-height:1.4;overflow-wrap:anywhere;
    border-radius:16px;background:var(--dxk-speckle),var(--dxk-card-sheen),var(--dxk-sheet);box-shadow:var(--dxk-card-edge);
  }
  & .v01cdW_themeCube[aria-pressed=true]::after {
    content:"";position:absolute;inset-block-start:10px;inset-inline-end:10px;
    width:6px;height:6px;border-radius:50%;background:currentColor;
  }
  & ._0Fr0Ha_control { flex:none;gap:8px }
  & ._0Fr0Ha_stepper {
    display:inline-grid;grid-template-columns:minmax(3ch,1fr) auto;align-items:center;
    min-width:78px;height:36px;gap:5px;padding:1px 3px 1px 10px;font-variant-numeric:tabular-nums;
  }
  & ._0Fr0Ha_arrows { position:static;opacity:1;gap:0;border-inline-start:1px solid var(--dxk-cut-line);padding-inline-start:2px }
  & ._0Fr0Ha_arrow {
    width:25px;height:16px;border-radius:6px;background:transparent;color:inherit;
    &:enabled:hover { background:var(--dxk-hover) }
    &:enabled:active { background:var(--dxk-pressed) }
    &:disabled { opacity:.38 }
    &:focus-visible { outline:2px solid var(--dxk-mark);outline-offset:-1px }
  }
  & ._0Fr0Ha_expander { width:32px;height:32px;border-radius:10px }
  & .RotMhW_search { border-radius:12px;box-shadow:inset 0 0 0 1px var(--dxk-rule),inset 0 2px 4px #00000008 }
  & .RotMhW_search:focus-within { box-shadow:0 0 0 1.5px var(--dxk-mark),0 0 0 4px var(--dxk-focus-halo) }
  & .RotMhW_search input:not([hidden]):not([type=checkbox]) {
    box-shadow:none;background:transparent;outline:none;border-color:transparent;
  }
  & .RotMhW_groupTitleRow { flex-wrap:wrap;row-gap:8px }
  & .RotMhW_headerEnd { min-width:0;max-width:100% }
  & .RotMhW_switcherLabel { min-width:0 }
  & .RotMhW_card { border:1px solid var(--dxk-rule);border-radius:16px;box-shadow:var(--dxk-card-edge) }
  & .amjGKq_tabs { gap:6px;flex-wrap:wrap;border:0;align-items:stretch }
  & .amjGKq_tab {
    min-height:34px;padding:6px 12px;border-radius:12px;color:var(--dxk-label-on-glass);
    &:hover { background:var(--dxk-hover) }
    &[data-active=true] { background:var(--dxk-capsule),var(--dxk-active-slab);color:inherit;box-shadow:var(--dxk-key-drop) }
    &:focus-visible { outline:2px solid var(--dxk-mark);outline-offset:2px }
    @media (forced-colors:none) { &::after { content:none } }
  }
  & :is(._8RVnMG_linkButton:not(._8RVnMG_primary),.KZf9OG_creatorButton) {
    background:var(--dxk-capsule),var(--dxk-control-fill);border-color:var(--dxk-rule);
    border-radius:12px;box-shadow:var(--dxk-card-edge);
    &:hover:not(:disabled) { background-color:var(--dxk-active-slab) }
    &:focus-visible { outline:2px solid var(--dxk-mark);outline-offset:2px }
  }
  & ._3Y3Nma_resetAll:enabled:hover { color:var(--dsw-alias-label-primary,CanvasText);text-decoration:underline;text-underline-offset:3px }
  & :is(._3nPmjq_addCard,._3nPmjq_setupCard) ._3nPmjq_editor {
    border:none;box-shadow:none;background:transparent;border-radius:0;
  }
  & :is([class$="_rowText"],.RotMhW_card) { overflow-wrap:anywhere }
  @container dxk-options (max-width:460px) {
    & [class$="_row"]:has(> :is(button[class$="_selector"],._0Fr0Ha_control,.Zgph_G_field,._3Y3Nma_button)) {
      flex-wrap:wrap;row-gap:10px;
      & > [class$="_rowText"] { flex:1 1 115px;padding-inline-end:0 }
      & > :is(button[class$="_selector"],._0Fr0Ha_control,.Zgph_G_field,._3Y3Nma_button) { margin-inline-start:auto }
    }
    & .v01cdW_cubeRow { gap:6px }
    & .v01cdW_themeCube { font-size:13px;padding:12px 3px;border-radius:13px }
    & .v01cdW_themeCube[aria-pressed=true]::after { inset-block-start:7px;inset-inline-end:7px;width:5px;height:5px }
  }
}

/* The scrollport owns the frame, so the edge stays in place on wide tables. */
body[data-dxk-material] :is([class*="_tableScroll_"],.dxkjailbreak-console [role=region]:not(.dxk-session-list,.dxk-session-list *,.dxk-card *)):has(> table) {
  box-sizing:border-box;border:1px solid var(--dxk-rule);border-radius:14px;
  background:var(--dxk-speckle),var(--dxk-card-sheen),var(--dxk-table-wash);
  box-shadow:var(--dxk-card-edge);scrollbar-width:thin;scrollbar-color:var(--dsh-scrollbar-thumb) transparent;
  &:focus-visible { outline:2px solid var(--dxk-mark);outline-offset:-2px }
  & > table { background:transparent;border-radius:0 }
  & > table > thead { background:var(--dxk-cap),var(--dxk-soft) }
  & > table > :is(thead,tbody,tfoot) > tr {
    & > :is(th,td) { border-color:var(--dxk-cut-line) }
    & > th { background:transparent;font-weight:600 }
    & > :first-child { padding-inline-start:clamp(10px,1.3vw,18px) }
    & > :last-child { padding-inline-end:clamp(10px,1.3vw,18px) }
  }
  & > table > tbody:last-child > tr:last-child > td { border-bottom:0 }
  @media (hover:hover) {
    & > table > tbody > tr:hover { background-color:var(--dxk-hover) }
  }
}
body[data-dxk-material] [class*="_tableScroll_"] > table { min-width:100% }
@media (prefers-reduced-transparency:no-preference) and (forced-colors:none) {
  /* Diffuse the wallpaper once at the scrollport, never on individual rows or cells. */
  body[data-dxk-material] [class*="_tableScroll_"] { backdrop-filter:blur(7px) saturate(118%) }
  body[data-dxk-material="frosted"] [class*="_tableScroll_"] { backdrop-filter:blur(13px) saturate(105%) }
}
body[data-dxk-material] :is([data-markdown-variant],[data-document-markdown],[data-chat-flow]) blockquote {
  border-inline-start:3px solid color-mix(in srgb,currentColor 34%,transparent);
  box-shadow:inset 0 0 0 1px var(--dxk-cut-line);padding:10px 14px;
}
@media (prefers-reduced-transparency:reduce),(forced-colors:active) {
  body:not([data-dxk-translucent])[data-dxk-material] { --dxk-table-wash:var(--dxk-base);--dxk-control-fill:var(--dxk-base) }
}
@media (forced-colors:active) {
  body[data-dxk-material] [data-shortcut-modal="settings"] .v01cdW_themeCube[aria-pressed=true] {
    outline:2px solid Highlight;outline-offset:-3px;
  }
  body[data-dxk-material] [data-shortcut-modal="settings"] .RotMhW_search:focus-within { outline:2px solid Highlight }
}

/* Popups mounted outside the settings subtree share the same material and contrast. */
body[data-dxk-material] {
  --dxk-popup-fill:color-mix(in srgb,var(--dxk-base) 79%,transparent);
  --dxk-popup-filter:blur(19px) saturate(142%);
}
body[data-dxk-material="frosted"] {
  --dxk-popup-fill:color-mix(in srgb,var(--dxk-base) 91%,transparent);
  --dxk-popup-filter:blur(26px) saturate(108%);
}
body[data-dxk-material] :is(.dxk-dialog-mask > div,.dxk-rewind-popup,.dxk-input-feedback,.dxk-input-recovery) {
  background:var(--dxk-speckle),var(--dxk-glint),var(--dxk-popup-fill)!important;
  color:var(--dsw-alias-label-primary,CanvasText)!important;border:1px solid var(--dxk-rule)!important;
  border-radius:17px!important;backdrop-filter:var(--dxk-popup-filter);box-shadow:var(--dxk-key-drop),var(--dxk-depth)!important;
}
body[data-dxk-material] .dxk-dialog-mask { background:light-dark(#12142136,#06070b68)!important }
body[data-dxk-material] .dxk-dialog-mask > div { border-radius:22px!important }
body[data-dxk-material] .dxk-dialog-mask button { border-radius:11px!important;box-shadow:var(--dxk-key-drop) }
body[data-dxk-material] :is(.dxk-rewind-popup,.dxk-dialog-mask) button:focus-visible {
  outline:2px solid var(--dxk-mark);outline-offset:1px;
}
body[data-dxk-material] .dxk-rewind-popup > button:hover { background:var(--dxk-hover)!important }
body[data-dxk-material] .dxk-dashboard { color:var(--dsw-alias-label-primary,CanvasText) }
body[data-dxk-material] .dxk-dashboard-card {
  background:var(--dxk-speckle),var(--dxk-card-sheen),var(--dxk-sheet)!important;
  border-color:var(--dxk-rule)!important;box-shadow:var(--dxk-card-edge);
}
body[data-dxk-material] .dxk-dashboard > table {
  border-collapse:separate!important;border-spacing:0;overflow:hidden;
  background:var(--dxk-card-sheen),var(--dxk-table-wash);box-shadow:var(--dxk-card-edge);
  border:1px solid var(--dxk-rule);border-radius:14px;
  & thead { background:var(--dxk-cap) }
  & :is(th,td) { padding:8px 10px!important;border-color:var(--dxk-cut-line)!important }
  & tbody tr:last-child td { border-bottom:0!important }
}
body[data-dxk-material] :is(.dxk-dashboard button:not(.dxk-rewind-popup *),.dxkjailbreak-console .dxk-panel button[style*="--dxk-control"],.dxk-rewind-trigger,.wq12jW_trigger) {
  background:var(--dxk-speckle),var(--dxk-capsule),var(--dxk-control-fill)!important;
  border-radius:11px!important;box-shadow:inset 0 0 0 1px var(--dxk-cut-line),var(--dxk-key-drop);
  &:hover:enabled { background-color:var(--dxk-hover-light)!important }
  &:active:enabled,&[aria-expanded=true] { background-color:var(--dxk-key-down)!important }
  &:focus-visible { outline:2px solid var(--dxk-mark);outline-offset:2px }
}
body[data-dxk-material] .wq12jW_trigger { padding-inline:8px;min-width:0 }
body[data-dxk-material] .wq12jW_triggerLabel { overflow:hidden;text-overflow:ellipsis;white-space:nowrap }
/* Both the header count and the breadcrumb switcher portal this tree to body.
   Keep the host's fixed placement, 336px width and single scroll owner. */
body[data-dxk-material] :is(.oXE0lW_root,.oXE0lW_switcherRoot) :is(.oXE0lW_trigger,.oXE0lW_switcherTrigger,.oXE0lW_ancestorSwitcherTrigger) {
  box-sizing:border-box;border-radius:10px;padding-inline:7px;min-width:0;
  &:hover,&[aria-expanded=true] {color:var(--dsw-alias-label-primary);background:var(--dxk-hover-light)}
  &[aria-expanded=true] {background:var(--dxk-capsule),var(--dxk-active-slab);box-shadow:var(--dxk-key-drop)}
  &:focus-visible {outline:2px solid var(--dxk-mark);outline-offset:-1px}
}
body[data-dxk-material] .oXE0lW_menu {
  padding:6px;border-radius:19px;isolation:isolate;background:transparent;
  /* Leave room for the frame and show whole 48px rows at rest. */
  max-height:clamp(60px,round(down,100dvh - 152px,48px) + 12px,540px);
  box-shadow:0 0 0 .5px var(--dxk-rule),var(--dxk-depth),0 18px 46px -18px #0004;
  &::before {
    pointer-events:none;background:var(--dxk-speckle),var(--dxk-glint),var(--dxk-popup-fill);
    backdrop-filter:var(--dxk-popup-filter);box-shadow:var(--dxk-key-drop),inset 0 0 0 1px var(--dxk-rule);
  }
  & .oXE0lW_menuBody {
    border-radius:13px;overscroll-behavior:contain;scroll-padding-block:4px;
    scrollbar-width:thin;scrollbar-color:color-mix(in srgb,currentColor 25%,transparent) transparent;
    color:var(--dsw-alias-label-primary,CanvasText);
  }
  & .oXE0lW_menuBody > .oXE0lW_node {margin-left:0}
  & .oXE0lW_node {flex:none}
  & .oXE0lW_row {
    border-radius:12px;min-height:48px;align-items:flex-start;padding:7px 8px;gap:5px;
    &[aria-disabled=true] {cursor:default}
    &:is(:hover,:focus-visible) > .oXE0lW_clickarea {background:transparent}
    &:not([aria-disabled=true]):hover {
      background:var(--dxk-card-sheen),light-dark(#10162b10,#ffffff12);box-shadow:inset 0 0 0 1px var(--dxk-cut-line);
    }
    &[aria-current=true] {
      background:var(--dxk-capsule),light-dark(#364f741a,#ffffff22);box-shadow:var(--dxk-rim),inset 0 0 0 1px var(--dxk-rule);
    }
    &:focus-visible {outline:2px solid var(--dxk-mark);outline-offset:-2px}
    &:not([aria-disabled=true]):active {background-color:var(--dxk-pressed)}
  }
  & .oXE0lW_clickarea {margin:0;padding:0;gap:6px}
  & .oXE0lW_clickarea:not(:has(.oXE0lW_sidebarButton))::after {content:"";flex:0 0 28px}
  & .oXE0lW_content {gap:2px}
  & .oXE0lW_label {font-weight:500}
  & .oXE0lW_currentLabel {font-weight:650}
  & :is(.oXE0lW_summary,.oXE0lW_secondaryLabel,.oXE0lW_metrics,.oXE0lW_notice) {
    color:color-mix(in srgb,var(--dsw-alias-label-primary,CanvasText) 73%,transparent);
    font-size:11px;line-height:15px;
  }
  & .oXE0lW_metrics {row-gap:2px;max-width:40%;grid-template-columns:minmax(0,1fr)}
  & .oXE0lW_metrics > span {overflow:hidden;text-overflow:ellipsis}
  & .oXE0lW_metricToken {line-height:17px}
  & .oXE0lW_sidebarButton {margin:0;align-self:center;border-radius:9px}
  & .oXE0lW_disclosure {border-radius:5px}
  & .oXE0lW_children {margin-left:14px}
  & .oXE0lW_children::before,& .oXE0lW_children > .oXE0lW_node::before,
  & .oXE0lW_children > .oXE0lW_node > .oXE0lW_row::before {border-color:var(--dxk-rule);pointer-events:none}
  & .oXE0lW_error {overflow-wrap:anywhere}
  & .oXE0lW_refresh {border-radius:8px}
  & :is(.oXE0lW_sidebarButton,.oXE0lW_disclosure,.oXE0lW_refresh) {
    &:is(:hover,:focus-visible) {background:var(--dxk-capsule),var(--dxk-key-down);box-shadow:var(--dxk-rim)}
    &:focus-visible {outline:2px solid var(--dxk-mark);outline-offset:-1px}
  }
}
@media (prefers-reduced-motion:no-preference) {
  body[data-dxk-material] .oXE0lW_menu {animation:dxk-catalog-enter .16s ease-out}
  @keyframes dxk-catalog-enter {from {opacity:.4;translate:0 -3px} to {opacity:1;translate:0 0}}
  body[data-dxk-material] :is(.oXE0lW_row,.oXE0lW_sidebarButton,.oXE0lW_trigger,.oXE0lW_switcherTrigger) {
    transition:background-color .14s ease,box-shadow .14s ease,color .14s ease;
  }
}
@media (forced-colors:active) {
  body[data-dxk-material] .oXE0lW_menu {
    border:1px solid CanvasText;
    & .oXE0lW_row[aria-current=true] {box-shadow:none;outline:1px solid Highlight;outline-offset:-2px}
  }
}
body[data-dxk-material] [data-menu-material]:has(> [class*="_material_"]) {
  --dsw-menu-surface-fill:var(--dxk-popup-fill);--dsw-menu-backdrop-filter:var(--dxk-popup-filter);
  background:transparent;border-radius:16px;box-shadow:var(--dxk-depth);
  & > [class*="_material_"] {
    background:var(--dxk-speckle),var(--dxk-glint),var(--dxk-popup-fill);
    box-shadow:inset 0 0 0 1px var(--dxk-rule),var(--dxk-rim);
    backdrop-filter:var(--dxk-popup-filter);
  }
}
body[data-dxk-material] [data-menu-material] :is([role^=menuitem],.wq12jW_option,.wq12jW_cell) {
  &:focus-visible { outline:2px solid var(--dxk-mark);outline-offset:-2px }
}
body[data-dxk-material] .wq12jW_menu {
  max-width:min(420px,calc(100vw - 20px));overscroll-behavior:contain;
  & .wq12jW_searchRow { background:var(--dxk-well);border-radius:11px }
  & .wq12jW_search, & .wq12jW_searchRow input[role=searchbox]:not([hidden]) {
    box-sizing:border-box;width:100%;min-width:0;min-height:32px;background:transparent;
    border-color:transparent;box-shadow:none;outline:none;
  }
  & .wq12jW_searchRow:focus-within { box-shadow:0 0 0 1.5px var(--dxk-mark),0 0 0 3px var(--dxk-focus-halo) }
  & :is(.wq12jW_cell,.wq12jW_option) { border-radius:10px }
  & .wq12jW_option:is([aria-selected=true],[data-selected=true],.wq12jW_optionActive) {
    background:var(--dxk-card-sheen),var(--dxk-active-slab);box-shadow:var(--dxk-rim);
  }
}
@supports (appearance:base-select) and selector(select::picker(select)) {
  body[data-dxk-material] :is(.dxkjailbreak-console,.dxk-compact-tools) select:not([multiple],[size]) {
    appearance:base-select;align-items:center;min-width:0;
  }
  body[data-dxk-material] :is(.dxkjailbreak-console,.dxk-compact-tools) select:not([multiple],[size])::picker(select) {
    appearance:base-select;color:var(--dsw-alias-label-primary,CanvasText);color-scheme:inherit;
    background:var(--dxk-speckle),var(--dxk-glint),var(--dxk-popup-fill);
    backdrop-filter:var(--dxk-popup-filter);padding:5px;border:1px solid var(--dxk-rule);border-radius:15px;
    box-shadow:var(--dxk-key-drop),var(--dxk-depth);margin-block:5px;
    max-width:calc(100vw - 20px);max-height:min(52dvh,380px);overscroll-behavior:contain;
  }
  body[data-dxk-material] :is(.dxkjailbreak-console,.dxk-compact-tools) select:not([multiple],[size]) option {
    display:flex;align-items:center;gap:8px;padding:7px 10px;min-height:32px;
    background:transparent;color:inherit;border-radius:10px;overflow-wrap:anywhere;
    &:checked { background:var(--dxk-capsule),var(--dxk-active-slab);box-shadow:var(--dxk-rim) }
    &:hover:not(:disabled),&:focus-visible { background-color:var(--dxk-hover-light) }
  }
  body[data-dxk-material] .dxkjailbreak-console .dxk-lang::picker(select) { min-width:148px }
  body[data-dxk-material] :is(.dxkjailbreak-console,.dxk-compact-tools) select:open::picker-icon { rotate:180deg }
  @media (prefers-reduced-motion:no-preference) {
    body[data-dxk-material] :is(.dxkjailbreak-console,.dxk-compact-tools) select::picker-icon { transition:rotate .18s var(--dxk-snap) }
    body[data-dxk-material] :is(.dxkjailbreak-console,.dxk-compact-tools) select:open::picker(select) { animation:dxk-picker-in .14s ease-out }
    @keyframes dxk-picker-in { from {opacity:.32;translate:0 3px} to {opacity:1;translate:0 0} }
  }
}
  body[data-dxk-material] .dxk-compact-tools > :is(select,button:not(.dxk-compact-send:enabled)) {
    background:var(--dxk-speckle),var(--dxk-capsule),var(--dxk-control-fill);
    box-shadow:var(--dxk-key-drop);border-color:var(--dxk-cut-line);
    &:enabled:hover { background-color:var(--dxk-hover-light) }
    &:active:enabled,&:open { background-color:var(--dxk-key-down) }
  }
  @supports (appearance:base-select) and selector(select::picker(select)) {
    body[data-dxk-material] .dxk-compact-tools select:not([multiple],[size]) {
      display:flex;position:relative;line-height:20px;padding-inline:12px 31px;
      overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
    }
    body[data-dxk-material] .dxk-compact-tools select > button.dxk-picker-face {
      all:unset;display:block;width:100%;min-width:0;white-space:nowrap;
      overflow:hidden;text-overflow:ellipsis;pointer-events:none;
    }
    @container dxk-input (max-width:505px) {
      body[data-dxk-material] .dxk-compact-tools .dxk-picker-face span {display:none}
    }
    body[data-dxk-material] .dxk-compact-tools select::picker-icon {
      content:"";position:absolute;right:13px;top:50%;translate:0 -68%;width:6px;height:6px;
      border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(45deg);opacity:.8;
    }
    body[data-dxk-material] .dxk-compact-tools select:open::picker-icon {translate:0 -32%}
    body[data-dxk-material] .dxk-compact-tools select:not([multiple],[size])::picker(select) {
      --dxk-picker-limit:min(430px,100cqi,calc(100vw - 60px));
      box-sizing:border-box;min-width:min(9.5rem,var(--dxk-picker-limit));width:max-content;max-width:var(--dxk-picker-limit);
      text-align:start;text-align-last:auto;font:inherit;line-height:20px;
      max-height:min(362px,round(down,52dvh - 12px,35px) + 12px);
      overflow:auto;scrollbar-width:thin;scroll-padding:5px;white-space:normal;
      scrollbar-color:light-dark(#16192544,#ffffff52) transparent;
    }
    body[data-dxk-material] .dxk-compact-tools select.dxk-compact-model::picker(select) {
      min-width:min(max(17rem,anchor-size(width)),var(--dxk-picker-limit));
    }
    body[data-dxk-material] .dxk-compact-tools select:not([multiple],[size]) option {
      box-sizing:border-box;line-height:20px;white-space:normal;text-align:start;text-align-last:auto;
      font-weight:400;min-height:35px;gap:9px;
      &:checked {font-weight:600;background-color:light-dark(#181e3010,#ffffff22)}
      &:focus-visible {outline:2px solid var(--dxk-mark,Highlight);outline-offset:-2px}
      &::checkmark {order:1;margin-inline-start:auto;flex:none}
    }
  }

@media (prefers-reduced-transparency:reduce),(forced-colors:active) {
  body:not([data-dxk-translucent])[data-dxk-material][data-dxk-material] { --dxk-popup-filter:none;--dxk-popup-fill:var(--dxk-base) }
}
@media (forced-colors:active) {
  body[data-dxk-material] .dxkjailbreak-console select option:checked { outline:1px solid Highlight;outline-offset:-1px }
}

/* Finish the two translucent surfaces without stacking multiple full-screen filters. */
body[data-dxk-material="glass"] {
  --dxk-face:light-dark(#fbfdff67,#1b26325c);
  --dxk-raised:light-dark(#f5faffce,#172027c9);
  --dxk-hair:light-dark(#23395026,#b9e6ff31);
  --dxk-glint:radial-gradient(ellipse 65% 138% at -18% -17%,light-dark(#fff,#d9fcff26),transparent 75%),
    linear-gradient(132deg,#ffffff08,transparent 48%,transparent 71%,light-dark(#defbff68,#94ccff12));
  --dxk-depth:0 14px 38px -17px light-dark(#1e506451,#000b),0 2px 6px #0e3c4e12;
  --dxk-rail-fill:light-dark(#f5fcff69,#0b1c282e);
  --dxk-haze:blur(9px) saturate(135%);
  --dxk-mark:light-dark(#165f83,#9fdcff);
}
body[data-dxk-material="glass"]:not([data-dxk-wallpaper]) {
  --dxk-silk:light-dark(#49759425,#8fd1ed17);
  --dxk-cut:light-dark(#173f642d,#030c1c70);
  --dxk-beam:light-dark(#ffffffff,#bfe6ff64);
}
body[data-dxk-material="frosted"] {
  --dxk-face:light-dark(#f5f8fada,#22272bd9);
  --dxk-raised:light-dark(#f7fafbee,#1e252aee);
  --dxk-rail-fill:light-dark(#f5f9fbbb,#1d252bbd);
  --dxk-lens:blur(17px) saturate(113%);
  --dxk-modal-lens:blur(22px) saturate(111%);
  --dxk-popup-filter:blur(16px) saturate(109%);
  --dxk-haze:blur(13px) saturate(107%);
  --dxk-glint:linear-gradient(164deg,light-dark(#fff7,#cfe5ff0b),transparent 70%);
  --dxk-depth:0 12px 30px -14px light-dark(#25374542,#0009);
  --dxk-hair:light-dark(#2439491c,#d5eeff22);
}
body[data-dxk-material="frosted"]:not([data-dxk-wallpaper]) {
  background-image:radial-gradient(ellipse 65% 108% at -8% 5%,light-dark(#ccdce3,#314552),transparent 74%),
    radial-gradient(ellipse 80% 90% at 109% 115%,light-dark(#ded9d1,#433d3a),transparent 82%),
    linear-gradient(145deg,light-dark(#edf2f6,#191e23),light-dark(#fcfcfd,#1b1e22));
}
/* Celadon and paper use static fills only. No pointer tracking, turbulence or refraction. */
body[data-dxk-material="celadon"] {
  --dxk-field:light-dark(#f6fcfabf,#0b232abd);
  --dxk-face:light-dark(#e0f0ec,#162e32);
  --dxk-raised:light-dark(#f3fbf8,#13272b);
  --dxk-glint:linear-gradient(149deg,light-dark(#ffffffb3,#d0fff511),transparent 43%,light-dark(#66bba817,#4fbcad0c));
  --dxk-speckle:linear-gradient(transparent,transparent);
  --dxk-mark:light-dark(#07685e,#91e5d4);
  --dxk-hair:light-dark(#14554c28,#9ddfc62e);
  --dxk-key:light-dark(#f4fcfa,#244348);
  --dxk-key-down:light-dark(#cce9e2,#31565a);
  --dxk-depth:0 8px 18px -12px light-dark(#094a46a6,#02131bd6);
  --dxk-key-drop:inset 0 1px 0 light-dark(#fff,#cbfff31f),inset 0 -1px 0 var(--dxk-hair),0 2px 4px -3px #23585375;
  --dxk-round:20px;
  --dxk-shine:linear-gradient(180deg,light-dark(#fff9,#e7ffff0f),transparent 80%);
  --dxk-output:light-dark(#ebf6f3,#163235);
  --dxk-hover:light-dark(#1b8a760f,#6ad7bf21);
  --dxk-pressed:light-dark(#18867520,#6ad7bf2f);
}
body[data-dxk-material="celadon"]:not([data-dxk-wallpaper]) {
  background-image:radial-gradient(ellipse 130% 125% at -24% 126%,transparent 63%,light-dark(#ffffff96,#adfff927) 63.25%,transparent 64%),
    radial-gradient(ellipse 91% 142% at 122% -57%,transparent 71%,light-dark(#ffffffaa,#84eddb25) 71.2%,transparent 77%),
    linear-gradient(132deg,light-dark(#9ccfc6,#154441),light-dark(#ebf5f0,#10242c) 55%,light-dark(#bfded6,#204b4a));
}
body[data-dxk-material="paper"] {
  --dxk-field:light-dark(#fbfaf352,#1f201d52);
  --dxk-face:light-dark(#eceae1,#282924);
  --dxk-raised:light-dark(#faf9f2,#22231f);
  --dxk-glint:linear-gradient(transparent,transparent);
  --dxk-speckle:var(--dxk-paper-grain);
  --dxk-mark:light-dark(#555c37,#d0db9e);
  --dxk-hair:light-dark(#4b462b32,#f0eac029);
  --dxk-key:light-dark(#fcfbf6,#30312b);
  --dxk-key-down:light-dark(#e4e3d2,#414438);
  --dxk-key-drop:inset 0 0 0 1px var(--dxk-hair);
  --dxk-depth:0 1px 0 var(--dxk-hair),0 3px 9px -6px #28271540;
  --dxk-round:12px;
  --dxk-shine:var(--dxk-glint);
  --dxk-output:light-dark(#eeeee4,#262820);
  --dxk-hover:light-dark(#84783e10,#e3d8a811);
  --dxk-pressed:light-dark(#84783e22,#e3d8a826);
}
body[data-dxk-material="paper"]:not([data-dxk-wallpaper]) {
  background-color:light-dark(#f5f4ed,#1c1d1a);
  background-image:var(--dxk-paper-grain);background-size:auto;background-repeat:repeat;
}
body:is([data-dxk-material="celadon"],[data-dxk-material="paper"]) {
  --dxk-sheet:var(--dxk-raised);--dxk-soft:var(--dxk-face);
  --dxk-veil:var(--dxk-raised);--dxk-rail-fill:var(--dxk-face);
  --dxk-inlay:var(--dxk-key);--dxk-control-fill:var(--dxk-key);
  --dxk-key-edge:var(--dxk-key-drop);--dxk-rim:var(--dxk-key-drop);
  --dxk-edge:var(--dxk-key-drop);--dxk-card-edge:var(--dxk-key-drop);
  --dxk-active-slab:var(--dxk-key-down);--dxk-hover-light:var(--dxk-hover);
  --dxk-card-sheen:var(--dxk-glint);--dxk-key-light:var(--dxk-shine);--dxk-capsule:var(--dxk-shine);
  --dxk-haze:none;--dxk-modal-lens:none;--dxk-lens:none;--dxk-column-lens:none;
  --dxk-floating:var(--dxk-raised);--dxk-popup-fill:var(--dxk-raised);--dxk-popup-filter:none;
  --dxk-menu-solid:var(--dxk-raised);--dsw-specific-menu:var(--dxk-raised);
  --dsw-specific-bubble:var(--dxk-face);--dsw-specific-sidebar-nav-item-hover:var(--dxk-hover);
  --dxk-rule:var(--dxk-hair);--dxk-cut-line:var(--dxk-hair);
  --dxk-spring:cubic-bezier(.2,.78,.32,1);--dxk-snap:var(--dxk-spring);
}
body[data-dxk-material][data-dxk-wallpaper] { --dxk-field:light-dark(#ffffff68,#080d177a) }
body[data-dxk-wallpaper]:not([data-dxk-material]) {
  --dxk-field:light-dark(#ffffff68,#080d177a);
  --dxk-face:light-dark(#ffffff91,#0a0e17aa);
}
body[data-dxk-eco][data-dxk-material] {
  --dxk-lens:none;--dxk-modal-lens:none;--dxk-column-lens:none;
  --dxk-popup-filter:none;--dxk-haze:none;
  --dxk-popup-fill:var(--dxk-raised);--dxk-floating:var(--dxk-raised);
  --dxk-menu-solid:var(--dxk-raised);--dsw-specific-menu:var(--dxk-raised);
  --dxk-veil:var(--dxk-face);--dxk-depth:0 3px 10px -5px #081b3040;
}
body[data-dxk-eco]:is([data-dxk-material="glass"],[data-dxk-material="frosted"]) {
  --dxk-raised:light-dark(#f7fafc,#1d242a);--dxk-face:light-dark(#f7fafcf5,#1d242af7);
  --dxk-speckle:linear-gradient(transparent,transparent);
}
body:is([data-dxk-eco],[data-dxk-material=celadon],[data-dxk-material=paper]) :is([class*="_tableScroll_"],[data-plugin-group] [class$="_cardLink"]) {
  backdrop-filter:none!important
}
body[data-dxk-eco][data-dxk-material] :is([data-menu-material],[data-shortcut-modal="settings"],.dxk-appearance,.dxk-rewind-popup,
  .dxk-session-confirm,.dxk-dialog-mask,.dxk-input-feedback,.dxk-ap-mode,.dxk-ap-btn,.dxk-nav button,[data-composer-card],[data-dxk-exit]),
body[data-dxk-eco][data-dxk-material] .dxk-nav::before,
body[data-dxk-eco][data-dxk-material] .dxk-ap-mode input {
  animation:none!important;transition:none!important;scale:none!important;
}
body[data-dxk-material] [data-conversation-scroll] :is([class*="_tableScroll_"],[data-disclosure-header],[data-step-process-body]) {
  backdrop-filter:none;
}
@media (prefers-reduced-transparency:reduce),(forced-colors:active) {
  body:not([data-dxk-translucent]):is([data-dxk-material],[data-dxk-wallpaper]):is([data-dxk-material],[data-dxk-wallpaper]) {
    background-image:none!important;background-color:var(--dxk-base);
    --dxk-lens:none;--dxk-haze:none;--dxk-modal-lens:none;--dxk-column-lens:none;
    --dxk-rail-fill:var(--dxk-base);--dxk-popup-filter:none;
    --dxk-speckle:linear-gradient(transparent,transparent);--dxk-glint:var(--dxk-speckle);
    --dxk-field:var(--dxk-base);--dxk-face:var(--dxk-base);--dxk-raised:var(--dxk-base);
    --dxk-popup-fill:var(--dxk-base);
  }
  body:not([data-dxk-translucent])[data-dxk-material] :is([class*="_tableScroll_"],[data-plugin-group] [class$="_cardLink"]) {backdrop-filter:none!important}
}
@media (forced-colors:active) {
  body[data-dxk-material] :is(.dxk-dialog-mask > div,.dxk-rewind-popup,.dxk-input-feedback,.dxk-input-recovery) {
    background:Canvas!important;color:CanvasText!important;border-color:CanvasText!important
  }
}
/* Use distinct, opaque palettes when the OS asks for reduced transparency. */
@media (prefers-reduced-transparency:reduce) and (forced-colors:none) {
  body[data-dxk-material=glass]:not([data-dxk-translucent]):is([data-dxk-material]) {
    --dxk-face:light-dark(#edf4fa,#1a2832);--dxk-raised:light-dark(#f8fcff,#14222b);
    --dxk-popup-fill:var(--dxk-raised);--dxk-rail-fill:var(--dxk-face)
  }
  body[data-dxk-material=frosted]:not([data-dxk-translucent]):is([data-dxk-material]) {
    --dxk-face:light-dark(#eceff2,#2b2f34);--dxk-raised:light-dark(#f7f7f8,#24272c);
    --dxk-popup-fill:var(--dxk-raised);--dxk-rail-fill:var(--dxk-face)
  }
  body[data-dxk-material=celadon]:not([data-dxk-translucent]):is([data-dxk-material]) {
    --dxk-face:light-dark(#e0f0ec,#162e32);--dxk-raised:light-dark(#f3fbf8,#13272b);
    --dxk-field:light-dark(#f1f7f6,#102328);--dxk-popup-fill:var(--dxk-raised);--dxk-rail-fill:var(--dxk-face)
  }
  body[data-dxk-material=paper]:not([data-dxk-translucent]):is([data-dxk-material]) {
    --dxk-face:light-dark(#eceae1,#282924);--dxk-raised:light-dark(#faf9f2,#22231f);
    --dxk-field:light-dark(#f6f5ee,#1e1e1b);--dxk-popup-fill:var(--dxk-raised);--dxk-rail-fill:var(--dxk-face)
  }
}
`;
let releaseShellFinish;
function setShellFinish(enabled) {
  if (!enabled) {
    releaseShellFinish?.();
    releaseShellFinish = undefined;
    return;
  }
  if (releaseShellFinish || !document.head?.querySelectorAll || !window.matchMedia) return;
  const head = document.head;
  const sheet = document.createElement("style");
  sheet.id = "dxk-shell-finish";
  const names = new Map();
  const selector = "style[data-plugin-css],style[data-plugin][data-path]";
  const resolve = (tag, removed = false) => {
    if (tag?.tagName !== "STYLE") return false;
    // rc.2 stores the package and basename together. rc.5 uses an owner
    // plus a source-relative path, including nested folders such as skeleton/.
    const data = tag.dataset;
    const key = data?.pluginCss || (data?.plugin && data.path &&
      data.plugin + "/" + data.path.split(/[\\/]/).pop());
    if (!key || !Object.hasOwn(shellModules, key)) return false;
    const prefix = shellModules[key];
    const previous = names.get(prefix);
    if (removed && previous?.tag !== tag) return false;
    // A generated prefix starting with a hyphen and a digit can be CSS-escaped.
    const match = !removed && /\.((?:[\w-]|\\[\da-fA-F]{1,6}\s?){5,11}?)_[a-zA-Z][a-zA-Z0-9]*\b/.exec(tag.textContent);
    const value = match?.[1] || prefix;
    if (value === prefix) names.delete(prefix);
    else names.set(prefix, { tag, value });
    return (previous?.value || prefix) !== value;
  };
  const render = () => {
    const css = names.size ? shellFinishCSS.replace(/\.([a-zA-Z_-][\w-]{4,10})_(?=[a-zA-Z])/g,
      (match,key) => names.has(key) ? "." + names.get(key).value + "_" : match) : shellFinishCSS;
    if (sheet.textContent !== css) sheet.textContent = css;
  };
  head.querySelectorAll(selector).forEach(tag => resolve(tag));
  render();
  head.appendChild(sheet);
  let styleFrame = 0;
  const added = window.MutationObserver && new MutationObserver(records => {
    let changed = false;
    for (const record of records) {
      if (record.target === sheet) continue;
      if (record.target === head) {
        for (const node of record.removedNodes) if (resolve(node, true)) changed = true;
        for (const node of record.addedNodes) if (resolve(node)) changed = true;
      } else if (resolve(record.target)) changed = true;
    }
    if (changed && !styleFrame) {
      styleFrame = window.requestAnimationFrame(() => {styleFrame = 0;if (sheet.isConnected) render();});
    }
  });
  // DocumentStyles also replaces textContent in existing style elements.
  added?.observe(head,{childList:true,subtree:true});

  // Move a paint-only highlight. Navigation, focus and the elements themselves belong to DSH.
  const calm = window.matchMedia("(prefers-reduced-motion:reduce), (forced-colors:active)");
  const nav = '[data-shortcut-modal="settings"] > nav button,.dxkjailbreak-console .dxk-nav[role=tablist] button';
  const selected = '[aria-current="true"],[aria-selected="true"]';
  let frame = 0, flight;
  const cancel = () => {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    flight?.cancel();
    flight = undefined;
  };
  const slide = e => {
    if (document.body.hasAttribute("data-dxk-eco") || calm.matches || e.defaultPrevented || (e.type === "keydown" &&
      (!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Home","End"].includes(e.key) || e.altKey || e.metaKey || e.ctrlKey))) return;
    const target = e.target?.closest?.(nav);
    if (!target || target.disabled || !target.animate) return;
    const rail = target.parentElement;
    const from = rail.querySelector(selected);
    if (!from || (target === from && e.type === "click")) return;
    cancel();
    const a = from.getBoundingClientRect(), left = rail.scrollLeft, top = rail.scrollTop;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      if (calm.matches || !rail.isConnected) return;
      const to = rail.querySelector(selected);
      if (!to || to === from || !to.matches(nav)) return;
      const b = to.getBoundingClientRect();
      if (!a.width || !a.height || !b.width || !b.height) return;
      let dx = a.left - b.left + left - rail.scrollLeft + (a.width - b.width)/2;
      let dy = a.top - b.top + top - rail.scrollTop + (a.height - b.height)/2;
      const wrapped = rail.getAttribute("role") === "tablist" && Math.abs(dy) > 3 && Math.abs(dx) > 3;
      // A selection crossing a line break settles on its new row without sweeping across other labels.
      if (wrapped) { dx = 0; dy = Math.sign(dy)*3; }
      if (Math.abs(dx)>rail.clientWidth || Math.abs(dy)>rail.clientHeight) return;
      const glass = document.body.dataset.dxkMaterial === "glass";
      const stretch = wrapped ? 1 : glass ? 1.055 : 1.018;
      const horizontal = Math.abs(dx)>Math.abs(dy);
      const move = (x,y,w,h) => "translate("+x+"px,"+y+"px) scale("+w+","+h+")";
      try {
        flight = to.animate([
          {transform:move(dx,dy,wrapped ? .91 : a.width/b.width,wrapped ? .94 : a.height/b.height),opacity:.62},
          {transform:move(dx*.29,dy*.29,horizontal?stretch:1,horizontal?1:stretch),opacity:.87,offset:.46},
          {transform:"none",opacity:1}
        ],{pseudoElement:"::before",duration:wrapped?168:glass?305:225,easing:"cubic-bezier(.22,.78,.24,1)"});
        // Older engines may silently ignore pseudoElement and animate the label.
        if (flight.effect?.pseudoElement !== "::before") cancel();
        else flight.onfinish = () => { flight = undefined; };
      } catch { /* Static selection is always painted by CSS. */ }
    });
  };
  document.addEventListener("click",slide,true);
  document.addEventListener("keydown",slide,true);
  calm.addEventListener("change",cancel);
  releaseShellFinish = () => {
    cancel();
    added?.disconnect();
    if (styleFrame) window.cancelAnimationFrame(styleFrame);
    document.removeEventListener("click",slide,true);
    document.removeEventListener("keydown",slide,true);
    calm.removeEventListener("change",cancel);
    sheet.remove();
  };
}

let glassCleanup;
const appearanceLensCache = new Map();
function setGlassOptics(enabled) {
  if (!enabled) {
    glassCleanup?.();
    glassCleanup = undefined;
    return;
  }
  if (glassCleanup || !document.createElementNS || !window.matchMedia) return;
  const reduced = window.matchMedia(document.body.hasAttribute("data-dxk-translucent")
    ? "(forced-colors:active)" : "(prefers-reduced-transparency:reduce), (forced-colors:active)");
  const still = window.matchMedia("(prefers-reduced-motion:reduce), (hover:none)");
  let defs, hover, frame = 0, x, y, active = false, idleJob, idleKind, closed = false, lastSpot, lastRay;
  const cancelLens = () => {
    if (idleJob == null) return;
    if (idleKind === "idle") window.cancelIdleCallback?.(idleJob);
    else window.clearTimeout?.(idleJob);
    idleJob = undefined;
  };
  const clearSpot = () => {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    hover?.removeEventListener("pointermove", move);
    hover?.removeEventListener("pointerleave", clearSpot);
    hover?.style.removeProperty("--dxk-spot");
    hover?.style.removeProperty("--dxk-ray");
    hover = undefined;
    lastSpot = lastRay = undefined;
  };
  const paint = () => {
    frame = 0;
    if (!hover?.isConnected) return clearSpot();
    const rect = hover.getBoundingClientRect();
    if (!rect.width || !rect.height) return clearSpot();
    const ray = Math.round(100 * (x - rect.left) / rect.width) + "%";
    const spot = Math.round(x - rect.left) + "px " + Math.round(y - rect.top) + "px";
    if (lastRay !== ray) hover.style.setProperty("--dxk-ray",lastRay = ray);
    if (lastSpot !== spot) hover.style.setProperty("--dxk-spot",lastSpot = spot);
  };
  const move = e => {
    if (e.buttons || !hover) return;
    x = e.clientX;
    y = e.clientY;
    if (!frame) frame = window.requestAnimationFrame(paint);
  };
  const enter = e => {
    if (e.pointerType === "touch" || !e.target.closest) return clearSpot();
    const next = e.target.closest(".dxk-update,.dxk-star,.dxk-ap-btn,.dxk-nav button,[data-composer-card] button,[data-shortcut-modal='settings'] nav button,button[class*='_newSession'],.dsh-mcs-btn--ghost,.dsh-mcs-preset,.dsh-mcs-seg button,[data-terminal] button,[data-code-block-banner] button,[data-shortcut-modal] button[class*='_secondaryButton'],[data-menu-material] [role^='menuitem'],[data-model-id][data-provider-id],[data-shortcut-modal] button[class*='_outline_'],[data-sidebar-right-guide-entry],[data-files-row],[data-disclosure-row],[class*='_sessionRow'],[class*='_projectRow'],.dsh-mcs-card-head");
    if (next !== hover) clearSpot();
    if (!next || next === hover || next.disabled || next.matches('[aria-disabled="true"]')) return;
    hover = next;
    hover.addEventListener("pointermove", move, { passive:true });
    hover.addEventListener("pointerleave", clearSpot);
    move(e);
  };
  const events = on => {
    if (active === on) return;
    active = on;
    const action = on ? "addEventListener" : "removeEventListener";
    document[action]("pointerover", enter, { passive:true });
    document[action]("pointerleave", clearSpot);
    document[action]("scroll", clearSpot, true);
    window[action]("blur", clearSpot);
    if (!on) clearSpot();
  };
  const sync = () => {
    const allow = !reduced.matches && !document.hidden && !closed;
    events(allow && !still.matches);
    if (!allow) {
      cancelLens();
      if (reduced.matches) {defs?.remove();defs = undefined;}
    } else if (!defs && idleJob == null && window.CSS?.supports?.("backdrop-filter", "url(#dxk-refraction) blur(1px)")) {
      const build = () => {
        idleJob = undefined;
        if (closed || document.hidden || reduced.matches || defs) return;
        try {defs = mountGlassFilter();} catch { /* Native blur remains available. */ }
      };
      if (window.requestIdleCallback) {
        idleKind = "idle";idleJob = window.requestIdleCallback(build,{timeout:350});
      } else {
        idleKind = "timer";idleJob = window.setTimeout(build,32);
      }
    }
  };
  document.addEventListener("visibilitychange",sync);
  glassCleanup = () => {
    closed = true;cancelLens();
    document.removeEventListener("visibilitychange",sync);
    reduced.removeEventListener("change", sync);
    still.removeEventListener("change", sync);
    events(false);
    defs?.remove();
  };
  reduced.addEventListener("change", sync);
  still.addEventListener("change", sync);
  sync();
}

function mountGlassFilter() {
  // Reusable normal map of a rounded lens. Flat center, strongest bend just inside the rim.
  // Generated once, independent of device pixel ratio, typing, scrolling or window size.
  const svg = (tag, attrs) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg",tag);
    for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    return node;
  };
  const layer = svg("svg",{width:0,height:0,"aria-hidden":"true",focusable:"false","data-dxk-optics":""});
  layer.style.cssText = "position:fixed;inset:0;pointer-events:none;overflow:hidden";
  function addLens(id,w,h,radius,strength=23) {
    let normals = appearanceLensCache.get(id);
    if (!normals) {
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const pixels = ctx.createImageData(w, h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const dx = x + .5 - w/2, dy = y + .5 - h/2;
          const nx = Math.max(0, Math.abs(dx) - w/2 + radius);
          const ny = Math.max(0, Math.abs(dy) - h/2 + radius);
          const r = Math.sqrt(nx*nx + ny*ny);
          const t = Math.max(0, Math.min(1, (r - radius * .42) / (radius * .58)));
        const bend = r ? 119 * t * t * (2 - t) / r : 0;
          const i = (y*w + x)*4;
          pixels.data[i] = 128 - Math.sign(dx)*nx*bend;
          pixels.data[i+1] = 128 - Math.sign(dy)*ny*bend;
          pixels.data[i+3] = 255;
        }
      }
      ctx.putImageData(pixels,0,0);
      normals = canvas.toDataURL();
      appearanceLensCache.set(id,normals);
      canvas.width = canvas.height = 0;
    }
    const bounds = {x:"0%",y:"0%",width:"100%",height:"100%"};
    const filter = svg("filter",{id,...bounds,"color-interpolation-filters":"sRGB"});
    filter.append(svg("feImage",{...bounds,preserveAspectRatio:"none",href:normals,result:"normals"}),
      svg("feDisplacementMap",{in:"SourceGraphic",in2:"normals",scale:String(strength),xChannelSelector:"R",yChannelSelector:"G"}));
    layer.append(filter);
  }
  addLens("dxk-refraction",360,80,15);
  addLens("dxk-window-refraction",228,228,9);
  addLens("dxk-popover-lens",164,148,11,12);
  addLens("dxk-pill-lens",144,40,17,8);
  if (layer.childElementCount !== 4) return;
  document.body.append(layer);
  return layer;
}


let appliedSurface;
function applyAppearance(prefs) {
  const body = document.body;
  if (!body) return;
  // Separate settings and client bundles can share a document. Only the
  // installed owner creates observers, filter definitions and event listeners.
  const owner = document.getElementById?.("dxk-app-appearance")?.dxkApplySurface;
  if (owner && owner !== applyAppearance) return owner(prefs);
  const previous = appliedSurface?.body === body ? appliedSurface.prefs : null;
  const translucent = !!prefs.transparency && !window.matchMedia?.("(forced-colors:active)")?.matches;
  const transparencyChanged = appliedSurface?.translucent !== translucent;
  if (transparencyChanged) body.toggleAttribute("data-dxk-translucent",translucent);
  if (previous?.material !== prefs.material) {
    if (prefs.material === "default") body.removeAttribute("data-dxk-material");
    else body.setAttribute("data-dxk-material",prefs.material);
    setShellFinish(prefs.material !== "default");
    setPortalMotion(prefs.material !== "default");
  }
  if (previous?.eco !== prefs.eco) body.toggleAttribute("data-dxk-eco",!!prefs.eco);
  if (transparencyChanged) setGlassOptics(false);
  if (previous?.material !== prefs.material || previous?.eco !== prefs.eco || transparencyChanged) {
    setGlassOptics(prefs.material === "glass" && !prefs.eco);
  }
  if (previous?.image !== prefs.image) {
    body.toggleAttribute("data-dxk-wallpaper",!!prefs.image);
    if (prefs.image) body.style.setProperty("--dxk-wallpaper",'url("'+prefs.image+'")');
    else {
      body.style.removeProperty("--dxk-wallpaper");
      body.style.removeProperty("--dxk-wallpaper-tint");
      body.style.removeProperty("--dxk-wallpaper-position");
    }
  }
  if (prefs.image) {
    body.style.setProperty("--dxk-wallpaper-tint",prefs.tint+"%");
    if (!previous?.image || previous.position !== prefs.position) body.style.setProperty("--dxk-wallpaper-position",prefs.position);
  }
  applyAppearanceInk(body,prefs.ink);
  appliedSurface = {body,prefs:{...prefs},translucent};
}

function installAppearance(ctx) {
  if (!document.head || !document.body) return;
  const style = document.createElement("style");
  style.id = "dxk-app-appearance";
  style.textContent = APPEARANCE_STYLES;
  const previousStyle = document.getElementById(style.id);
  previousStyle?.dxkReleaseVisuals?.();
  previousStyle?.remove();
  style.dxkApplySurface = applyAppearance;
  const forced = window.matchMedia?.("(forced-colors:active)");
  const updateContrast = () => {if (style.isConnected) applyAppearance(readAppearance());};
  forced?.addEventListener?.("change",updateContrast);
  appliedSurface = undefined;
  let stopWatching;
  try { if (typeof watchComposer === "function") stopWatching = watchComposer(ctx); } catch {}
  let released = false;
  style.dxkReleaseVisuals = () => {
    if (released) return;
    released = true;
    stopWatching?.();
    stopWatching = undefined;
    appliedSurface = undefined;
    forced?.removeEventListener?.("change",updateContrast);
    delete style.dxkApplySurface;
    setShellFinish(false);
    window.removeEventListener("storage",refresh);
    setPortalMotion(false);
    setGlassOptics(false);
  };
  document.head.appendChild(style);
  const refresh = event => {
    if (!style.isConnected && event) return;
    if (event && (event.key === UI_LANGUAGE_KEY || event.key === null)) windowLanguageMode = undefined;
    if (!event || event.key === APPEARANCE_KEY || event.key === null) applyAppearance(readAppearance());
  };
  refresh();
  window.addEventListener("storage", refresh);
  dxkOnRelease(ctx, () => {
    if (!released) {
      style.dxkReleaseVisuals();
      style.remove();
      applyAppearance(APPEARANCE_DEFAULTS);
      appliedSurface = lastAppearanceRaw = lastAppearancePrefs = undefined;
      appearanceLensCache.clear();
    }
  });
}

async function prepareAppearanceImage(file, active = () => true) {
  if (!/\.(jpe?g|png|webp)$/i.test(file.name) || !/^image\/(jpeg|png|webp)$/i.test(file.type) ||
      file.size < 1 || file.size > 16 * 1024 * 1024) {
    throw new Error("图片格式或大小不受支持。");
  }
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      if (!context || !bitmap.width || !bitmap.height) throw new Error();
      let previousSize = 0;
      for (const size of [2048,1536,1024,768]) {
        if (!active()) return "";
        const limit = Math.min(size,Math.max(bitmap.width,bitmap.height));
        if (previousSize === limit) continue;
        previousSize = limit;
        const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = "high";
        context.drawImage(bitmap,0,0,canvas.width,canvas.height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", .8));
        if (!active()) return "";
        if (!blob || !blob.size || blob.type !== "image/webp" || blob.size > 630000) continue;
        return await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
      }
    } finally {
      bitmap.close();
    }
  } catch { /* A decoder/storage error must leave the previous wallpaper intact. */ }
  throw new Error("无法读取这张图片，请换一张试试。");
}

let appearancePaneNumber = 0;
function renderAppearancePane() {
  let prefs = readAppearance(), selection = 0, previewing = false, disposed = false;
  let sampleImage, frame = 0, pendingInk, pendingTint, undo;
  const group = "dxk-ap-" + (++appearancePaneNumber) + "-";
  const status = el("p", { className:"dxk-ap-status", role:"status", "aria-live":"polite" });
  const report = (message, error = false) => {
    status.textContent = T(message);
    if (error) status.setAttribute("data-error","");
    else status.removeAttribute?.("data-error");
  };
  const button = (text, run) => el("button", { type:"button", text, className:"dxk-ap-btn", onClick:run });
  const stopPreview = () => {
    if (frame) window.cancelAnimationFrame?.(frame);
    frame = 0;
    pendingInk = pendingTint = undefined;
  };
  const flush = () => {
    frame = 0;
    if (disposed) return;
    if (pendingInk !== undefined) {
      applyAppearanceInk(document.body, pendingInk);
      pendingInk = undefined;
    }
    if (pendingTint !== undefined) {
      drawTint(pendingTint);
      if (prefs.image) document.body.style.setProperty("--dxk-wallpaper-tint", pendingTint + "%");
      pendingTint = undefined;
    }
  };
  function preview(ink, tint) {
    previewing = true;
    if (ink !== undefined) pendingInk = ink;
    if (tint !== undefined) pendingTint = tint;
    if (!frame) {
      if (window.requestAnimationFrame) frame = window.requestAnimationFrame(flush);
      else flush();
    }
  }
  const commit = (patch, remember) => {
    if (disposed) return;
    stopPreview();
    const previous = readAppearance(true);
    if (!previous) {
      previewing = false;
      applyAppearance(prefs);draw();
      report("无法读取本机外观设置，本次未保存。",true);
      return;
    }
    const restoring = undo && patch === undo.previous;
    if (restoring && Object.keys(APPEARANCE_DEFAULTS).some(key => previous[key] !== undo.after[key])) {
      undo = undefined;previewing = false;
      prefs = previous;
      applyAppearance(prefs);draw();
      report("外观已在另一处更新，请检查当前设置。",true);
      return;
    }
    const next = { ...previous, ...patch };
    const changed = Object.keys(patch).some(key => next[key] !== previous[key]);
    let saved = false;
    try {
      if (patch === APPEARANCE_DEFAULTS && typeof localStorage.removeItem === "function") {
        localStorage.removeItem(APPEARANCE_KEY);
        lastAppearanceRaw = null;
        saved = true;
      } else if (changed) {
        const raw = JSON.stringify(next);
        localStorage.setItem(APPEARANCE_KEY, raw);
        lastAppearanceRaw = raw;
        saved = true;
      }
      if (saved) {
        lastAppearancePrefs = next;
        undo = remember && changed ? {kind:remember,previous,after:next} : undefined;
      }
      prefs = next;
      report(restoring ? "已恢复之前的外观。" : file.hasAttribute?.("aria-busy") ? "正在处理图片…" : "");
    } catch {
      prefs = previous;
      report("外观保存失败，请检查本地存储空间。", true);
    }
    previewing = false;
    applyAppearance(prefs);
    draw(!("ink" in patch));
    if (saved && typeof CustomEvent === "function") {
      window.dispatchEvent?.(new CustomEvent("dxk:appearance", { detail:pane }));
    }
  };
  const styles = [
    ["default","默认","沿用 DSH 主题"],
    ["glass","液态玻璃","通透表面与柔和高光"],
    ["frosted","磨砂","柔雾表面与低调质感"],
    ["celadon","青瓷","青绿色釉面，柔和边光"],
    ["paper","纸纹","细密纸纹，适合长时间阅读"],
  ];
  const radios = styles.map(([value]) => el("input", {
    type:"radio", name:group+"material", value,
    onchange:event => { if (event.target.checked) commit({material:value}); },
  }));
  const cards = styles.map(([value,name,note], index) => el("label", {className:"dxk-ap-mode",title:note}, [
    radios[index],el("span",{className:"dxk-ap-surface dxk-ap-surface-"+value,"aria-hidden":"true"}),el("strong",{text:name}),
  ]));
  const landscape = el("div", { className:"dxk-ap-landscape","aria-hidden":"true" }, [
    el("div",{className:"dxk-ap-live"},[
      el("strong",{text:"今天想聊点什么？"}),
      el("div",{className:"dxk-ap-live-tools"},[el("i",{text:"＋"}),el("span",{text:"DeepSeek"}),el("i",{text:"↑"})]),
    ]),
  ]);
  const samples = el("div",{className:"dxk-ap-modes",role:"radiogroup","aria-label":"显示风格"},cards);
  const effects = ["均衡","轻量"].map((name,index) => el("input",{
    type:"radio",name:group+"effects",value:index?"eco":"balanced",
    onchange:event => { if (event.target.checked) commit({eco:!!index}); },
  }));
  const effectsRow = el("div",{className:"dxk-ap-choice",role:"radiogroup","aria-label":"渲染效果"},
    effects.map((radio,i)=>el("label",{},[radio,el("span",{text:i?"轻量":"均衡"})])));
  const transparency = el("input",{type:"checkbox",onchange:()=>commit({transparency:transparency.checked})});
  const color = el("input", {
    type:"color",className:"dxk-ap-color","aria-label":"文字颜色",
    oninput:event => {
      color.removeAttribute("data-auto");
      hex.value = event.target.value.toUpperCase();
      preview(event.target.value);
    },
    onchange:event => commit({ink:event.target.value}),
  });
  color.addEventListener("click", () => {
    if (!color.hasAttribute("data-auto")) return;
    const rgb = getComputedStyle(color).color.match(/^rgba?[(]([0-9]+), *([0-9]+), *([0-9]+)/);
    if (rgb) color.value = "#" + rgb.slice(1).map(n => Number(n).toString(16).padStart(2, "0")).join("");
  });
  const validHex = value => /^#?[a-f\d]{6}$/i.test(value.trim());
  const parseHex = value => "#" + value.trim().replace(/^#/,"").toLowerCase();
  const hexError = el("p",{className:"dxk-ap-hex-error",id:group+"hex-error",role:"alert",hidden:true});
  const markInvalid = invalid => {
    hexError.hidden = !invalid;
    hexError.textContent = invalid ? T("请输入六位十六进制色值，例如 #12665F。") : "";
    if (invalid) hex.setAttribute("aria-invalid","true");
    else hex.removeAttribute?.("aria-invalid");
  };
  const hex = el("input",{
    type:"text",className:"dxk-ap-hex","aria-label":"十六进制色值",placeholder:"自动",autocomplete:"off",
    "aria-describedby":group+"hex-error",
    spellcheck:"false",maxlength:"16",dir:"ltr",
    oninput:() => {
      markInvalid(false);
      resetColor.disabled = !prefs.ink && !hex.value;
      if (validHex(hex.value)) {
        color.removeAttribute?.("data-auto");
        color.value = parseHex(hex.value);
        preview(color.value);
      } else if (previewing) {
        stopPreview(); applyAppearanceInk(document.body,prefs.ink); previewing = false;
        syncColor();
      }
    },
    onchange:() => {
      if (!hex.value.trim() || validHex(hex.value)) commit({ink:hex.value.trim() ? parseHex(hex.value) : ""});
      else {
        stopPreview(); applyAppearanceInk(document.body,prefs.ink); previewing = false;
        syncColor();
        markInvalid(true);
      }
    },
    onkeydown:event => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();event.stopPropagation();
        stopPreview(); previewing = false; applyAppearance(prefs); draw(); report("");
      } else if (event.key === "Enter") {event.preventDefault();hex.blur();}
    },
  });
  const resetColor = button("跟随主题", () => commit({ink:""}));
  function syncColor() {
    color.value = prefs.ink || "#808080";
    if (prefs.ink) color.removeAttribute?.("data-auto");
    else color.setAttribute("data-auto","");
  }
  const cancelImage = () => { selection++; file.removeAttribute?.("aria-busy"); };
  const reset = button("恢复默认外观",()=>{
    cancelImage();
    if (undo?.kind === "reset") commit(undo.previous);
    else commit(APPEARANCE_DEFAULTS,"reset");
  });
  const file = el("input", {
    type:"file",accept:"image/jpeg,image/png,image/webp",className:"dxk-ap-file","aria-label":"选择图片",
    onchange:async () => {
      const chosen = file.files?.[0];
      file.value = "";
      if (!chosen || disposed) return;
      const current = ++selection;
      file.setAttribute("aria-busy","true");report("正在处理图片…");
      const active = () => !disposed && current === selection;
      try {
        const image = await prepareAppearanceImage(chosen, active);
        if (active()) { file.removeAttribute?.("aria-busy");commit({image}); }
      } catch (error) {
        if (active()) {file.removeAttribute?.("aria-busy");report(error.message,true);}
      }
    },
  });
  const fileLabel = el("span",{"aria-hidden":"true"});
  const remove = button("移除图片", () => {
    cancelImage();
    if (undo?.kind === "image") commit(undo.previous);
    else commit({image:"",tint:APPEARANCE_DEFAULTS.tint,position:"center"},"image");
    if (remove.hidden) file.focus?.();
  });
  const amount = el("output");
  const drawTint = value => {
    amount.textContent = value + "%";
    tint.style.setProperty?.("--dxk-level",String((Number(value)-40)/50));
    landscape.style.setProperty?.("--ap-wash","color-mix(in srgb,var(--dsw-alias-bg-base,Canvas) "+value+"%,transparent)");
    tint.setAttribute("aria-valuetext",amount.textContent);
  };
  const tint = el("input",{
    type:"range",min:"40",max:"90",step:"1","aria-label":"背景遮罩",
    oninput:event => preview(undefined,Number(event.target.value)),
    onchange:event => commit({tint:Number(event.target.value)}),
  });
  const position = el("select",{
    className:"dxk-ap-select","aria-label":"图片位置",onchange:() => commit({position:position.value}),
  },[["center","居中"],["top","靠上"],["bottom","靠下"],["left","靠左"],["right","靠右"]]
    .map(([value,text]) => el("option",{value,text})));
  const controls = el("div",{className:"dxk-ap-wall-controls"},[
    el("label",{className:"dxk-ap-tint"},[el("span",{text:"背景遮罩"}),tint,amount]),
    el("label",{className:"dxk-ap-align"},[el("span",{text:"图片位置"}),position]),
  ]);
  const paused = el("p",{className:"dxk-ap-note dxk-ap-paused",text:"系统已降低透明度或启用高对比度，暂不显示壁纸。"});
  const note = (heading,description) => el("div",{},[
    el("h4",{text:heading}),el("p",{className:"dxk-ap-note",text:description}),
  ]);
  function draw(keepDraft = false) {
    if (sampleImage !== prefs.image) {
      sampleImage = prefs.image;
      if (sampleImage) {
        landscape.style.setProperty("--dxk-sample",'url("'+sampleImage+'")');
        landscape.setAttribute("data-has-image","");
      } else {
        landscape.style.removeProperty?.("--dxk-sample");
        landscape.removeAttribute?.("data-has-image");
      }
    }
    landscape.setAttribute("data-style",prefs.material);
    landscape.style.setProperty?.("--ap-position",prefs.position);
    radios.forEach((radio,i) => {radio.checked = prefs.material === styles[i][0];});
    effects.forEach((radio,i) => {radio.checked = !!i === prefs.eco;});
    transparency.checked = prefs.transparency;
    syncColor();
    if (!keepDraft || (document.activeElement !== hex && !hex.hasAttribute?.("aria-invalid"))) {
      hex.value = prefs.ink.toUpperCase();markInvalid(false);
    }
    resetColor.disabled = !prefs.ink && !hex.value;
    reset.textContent = T(undo?.kind === "reset" ? "撤销恢复" : "恢复默认外观");
    remove.textContent = T(undo?.kind === "image" ? "撤销移除" : "移除图片");
    reset.toggleAttribute?.("data-undo",undo?.kind === "reset");
    remove.toggleAttribute?.("data-undo",undo?.kind === "image");
    fileLabel.textContent = T(prefs.image ? "替换图片" : "选择图片");
    file.setAttribute("aria-label",fileLabel.textContent);
    remove.hidden = !prefs.image && undo?.kind !== "image";
    paused.hidden = controls.hidden = !prefs.image;
    tint.value = String(prefs.tint);drawTint(tint.value);position.value = prefs.position;
  }
  const pane = el("div",{className:"dxk-appearance"},[
    el("div",{className:"dxk-ap-heading"},[
      el("h3",{text:"DSH 外观"}),
      reset,
    ]),
    landscape,samples,
    el("section",{className:"dxk-ap-setting dxk-ap-transparency"},[
      note("透明效果","系统已降低透明度。此选项只影响 DSH 的材质与壁纸。"),
      el("label",{className:"dxk-ap-allow"},[transparency,el("span",{text:"在 DSH 中允许透明效果"})]),
    ]),
    el("section",{className:"dxk-ap-setting"},[
      note("渲染效果","轻量模式关闭实时折射、光斑和背景模糊。"),el("div",{className:"dxk-ap-row"},[effectsRow]),
    ]),
    el("section",{className:"dxk-ap-setting"},[
      note("文字颜色","深浅主题会自动微调所选颜色，保持文字可读。"),
      el("div",{className:"dxk-ap-row"},[color,hex,resetColor]),hexError,
    ]),
    el("section",{className:"dxk-ap-setting"},[
      note("应用背景","支持 JPG、PNG、WebP，最大 16 MB。图片只保存在本机。"),
      el("div",{className:"dxk-ap-row"},[el("label",{className:"dxk-ap-btn"},[file,fileLabel]),remove]),
      controls,paused,
    ]),
    status,
  ]);
  const refresh = event => {
    if (disposed || (event.type === "dxk:appearance" ? event.detail === pane :
        event.key !== APPEARANCE_KEY && event.key !== null)) return;
    undo = undefined;cancelImage();stopPreview();previewing = false;report("");prefs = readAppearance();draw();
  };
  window.addEventListener?.("dxk:appearance",refresh);
  window.addEventListener?.("storage",refresh);
  pane.__dxkDispose = () => {
    if (disposed) return;
    disposed = true;undo = undefined;cancelImage();stopPreview();
    window.removeEventListener?.("dxk:appearance",refresh);
    window.removeEventListener?.("storage",refresh);
    if (previewing && document.body) applyAppearance(readAppearance());
  };
  draw();
  return pane;
}

/** UI 全局样式（作用域 .dxkjailbreak-console；纯观感，零行为改动）。 */
function consoleStyles() {
  const css = APPEARANCE_PANEL_STYLES + `
    .dxkjailbreak-console {
      --dxk-accent:light-dark(#3469c6,#93b8ff);
      --dxk-control:light-dark(#ffffff6b,#ffffff0a);
      --dxk-shadow:0 6px 24px rgba(15,23,42,.09);
      --dxk-line:color-mix(in srgb,currentColor 17%,transparent);
      --dxk-surface:color-mix(in srgb,currentColor 4%,transparent);
      --dxk-tint:color-mix(in srgb,var(--dxk-accent) 14%,transparent);
      --dxk-focus:#768bf3;
      /* 状态色（深浅双轨：宿主深色时自动切换，不再刺眼） */
      --dxk-ok:light-dark(#187449,#68daa8);
      --dxk-warn:light-dark(#8a550e,#f3c77f);
      --dxk-bad:light-dark(#ac314d,#ff9daa);
      --dxk-drift:light-dark(#954311,#ffb08a);
      --dxk-muted:light-dark(#5d6471,#bac2d2);
      --dxk-info:light-dark(#315da8,#a6c6ff);
      container-type:inline-size;
      font-family:Inter,system-ui,"Microsoft YaHei UI",sans-serif;color:inherit;min-width:0;width:100%;
      max-width:100%;overflow-wrap:anywhere
    }
    .dxkjailbreak-console :where(button,input,textarea,select) { box-sizing:border-box;max-width:100%;color:inherit }
    .dxkjailbreak-console :where(a,button,input,textarea,select,[tabindex]):focus-visible {
      outline:2px solid var(--dxk-focus);outline-offset:2px
    }
    .dxkjailbreak-console .dxk-header {
      display:grid;grid-template-columns:auto minmax(0,1fr) auto;
      grid-template-areas:"mark title actions" "mark author author";align-items:center;gap:4px 12px;
      padding:10px 14px;margin:0 0 16px;border:1px solid var(--dxk-line);border-radius:18px;
      background:radial-gradient(ellipse at top left,var(--dxk-tint),transparent 68%),var(--dxk-surface);
      box-shadow:var(--dxk-shadow)
    }
    .dxkjailbreak-console .dxk-brand-mark {
      grid-area:mark;display:block;width:44px;height:44px;border-radius:13px;object-fit:cover;
      box-shadow:0 3px 12px rgba(72,92,194,.28)
    }
    .dxkjailbreak-console .dxk-brand-title { grid-area:title;display:flex;align-items:center;flex-wrap:wrap;gap:3px 8px;min-width:0 }
    .dxkjailbreak-console .dxk-header h2 { margin:0;font-size:22px;line-height:1.2;letter-spacing:-.03em }
    .dxkjailbreak-console .dxk-author {
      grid-area:author;display:flex;align-items:baseline;flex-wrap:wrap;gap:2px 8px;font-size:12px;min-width:0
    }
    .dxkjailbreak-console .dxk-author > span { opacity:.82 }
    .dxkjailbreak-console .dxk-author a { color:inherit;text-underline-offset:3px;overflow-wrap:anywhere }
    .dxkjailbreak-console .dxk-header-actions {
      grid-area:actions;display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:6px;min-width:0
    }
    .dxkjailbreak-console .dxk-header-actions :is(.dxk-star,.dxk-update) {
      box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;
      min-height:34px;gap:6px;padding:4px 10px;border-radius:999px;
      color:inherit;font:inherit;font-weight:650;text-decoration:none;white-space:nowrap
    }
    .dxkjailbreak-console .dxk-star { border:1px solid var(--dxk-accent);background:var(--dxk-tint) }
    .dxkjailbreak-console .dxk-star:hover { background:color-mix(in srgb,var(--dxk-accent) 27%,transparent) }
    .dxkjailbreak-console .dxk-update { border:1px solid var(--dxk-line);background:var(--dxk-surface);cursor:pointer }
    .dxkjailbreak-console .dxk-update:not(:disabled):hover { border-color:var(--dxk-accent) }
    .dxkjailbreak-console :is(.dxk-update-status,.dxk-update-actions) { grid-column:2/-1 }
    .dxkjailbreak-console :is(.dxk-update-status,.dxk-update-actions):empty { position:absolute }
    .dxkjailbreak-console .dxk-version {
      border:1px solid var(--dxk-line);background:var(--dxk-surface);
      border-radius:999px;padding:4px 8px;font:11px ui-monospace,Consolas,monospace;white-space:nowrap;cursor:pointer
    }
    .dxkjailbreak-console .dxk-version:hover { border-color:var(--dxk-accent);background:var(--dxk-tint) }
    .dxkjailbreak-console .dxk-lang {
      box-sizing:border-box;min-height:34px;max-width:116px;padding:2px 6px 2px 9px;
      border:1px solid var(--dxk-line);border-radius:999px;background:var(--dxk-surface);
      color:inherit;color-scheme:inherit;font:inherit;line-height:1.25;cursor:pointer
    }
    [data-ds-dark-theme] .dxkjailbreak-console { color-scheme:dark }
    .dxkjailbreak-console select option {
      color:light-dark(#1d1e26,#f2f3f7);background:light-dark(#fff,#25262c)
    }
    .dxkjailbreak-console .dxk-lang:hover { border-color:var(--dxk-accent);background:var(--dxk-tint) }
    .dxkjailbreak-console .dxk-history {
      box-sizing:border-box;width:min(480px,calc(100% - 24px));max-height:calc(100% - 32px);overflow:auto;
      padding:16px;border:1px solid var(--dxk-line);border-radius:16px;background:Canvas;color:CanvasText;
      font:inherit;box-shadow:var(--dxk-shadow)
    }
    .dxkjailbreak-console .dxk-history::backdrop { background:rgb(0 0 0 / .48) }
    .dxkjailbreak-console .dxk-history-head { display:flex;align-items:center;justify-content:space-between;gap:12px }
    .dxkjailbreak-console .dxk-history-head h2 { margin:0;font-size:17px }
    .dxkjailbreak-console .dxk-history-status { margin:8px 0 0 }
    .dxkjailbreak-console .dxk-history-status:empty { position:absolute;margin:0 }
    .dxkjailbreak-console .dxk-history-list { display:grid;gap:6px;margin-top:12px }
    .dxkjailbreak-console .dxk-history-list:empty { margin:0 }
    .dxkjailbreak-console .dxk-history-entry { border:1px solid var(--dxk-line);border-radius:9px }
    .dxkjailbreak-console .dxk-history-entry > summary { padding:6px 10px;cursor:pointer;font-weight:650 }
    .dxkjailbreak-console .dxk-history-entry[open] > summary { background:var(--dxk-surface);border-radius:8px 8px 0 0 }
    .dxkjailbreak-console .dxk-history-notes { min-height:24px;padding:6px 10px;white-space:pre-wrap;overflow-wrap:anywhere }
    .dxkjailbreak-console .dxk-layout { display:grid;gap:14px;min-width:0 }
    .dxkjailbreak-console .dxk-nav-shell { position:relative;min-width:0 }
    [data-shortcut-modal="settings"] [class$="_options"]:has(.dxkjailbreak-console) { scrollbar-gutter:stable }
    .dxkjailbreak-console .dxk-pane-stack { min-width:0 }
    .dxkjailbreak-console .dxk-nav {
      display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding:4px;margin:0 0 6px
    }
    .dxkjailbreak-console .dxk-nav[role=group] {
      border:1px solid var(--dxk-line);border-radius:12px;background:var(--dxk-surface)
    }
    .dxkjailbreak-console .dxk-nav button {
      min-height:36px;border:1px solid transparent;border-radius:8px;padding:4px 12px;
      background:transparent;cursor:pointer;font:inherit;white-space:nowrap
    }
    .dxkjailbreak-console .dxk-nav button:is([aria-selected=true],[aria-pressed=true]) {
      color:inherit;border-color:var(--dxk-accent);background:var(--dxk-tint);font-weight:650
    }
    .dxkjailbreak-console .dxk-panel {
      padding:clamp(14px,2.7cqw,24px);border:1px solid var(--dxk-line);border-radius:16px;
      min-width:0;background:color-mix(in srgb,currentColor 1.5%,transparent)
    }
    .dxkjailbreak-console .dxk-card {
      background:var(--dxk-surface);border-color:var(--dxk-line)!important;border-radius:12px!important
    }
    .dxkjailbreak-console .dxk-conversations { display:grid;gap:14px;min-width:0 }
    .dxkjailbreak-console .dxk-conversations h3 { margin:0;font-size:16px;letter-spacing:-.015em }
    .dxkjailbreak-console .dxk-session-toolbar {
      display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap
    }
    .dxkjailbreak-console .dxk-session-actions { display:flex;align-items:center;flex-wrap:wrap;gap:8px }
    .dxkjailbreak-console .dxk-session-filter {
      display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px;
    }
    .dxkjailbreak-console .dxk-session-filter[hidden],
    .dxkjailbreak-console .dxk-session-page[hidden],
    .dxkjailbreak-console .dxk-session-page-controls[hidden] { display:none }
    .dxkjailbreak-console .dxk-session-filter :is(input,select) {
      min-width:0;min-height:36px;padding:5px 9px;border:1px solid var(--dxk-line);
      border-radius:8px;background:var(--dxk-surface);font:inherit
    }
    .dxkjailbreak-console .dxk-session-summary {
      display:grid;grid-template-columns:repeat(auto-fit,minmax(min(136px,100%),1fr));gap:10px
    }
    .dxkjailbreak-console .dxk-session-summary .dxk-card { padding:12px 14px!important }
    .dxkjailbreak-console .dxk-session-list { min-width:0 }
    .dxkjailbreak-console .dxk-session-list table { border-collapse:separate;border-spacing:0 }
    .dxkjailbreak-console .dxk-session-list :is(th,td) { box-sizing:border-box;padding:10px 8px }
    .dxkjailbreak-console .dxk-session-list th { font-size:11px;font-weight:650 }
    .dxkjailbreak-console .dxk-session-list td { vertical-align:middle;border-bottom:1px solid var(--dxk-line) }
    .dxkjailbreak-console .dxk-session-list th:first-child { width:46% }
    .dxkjailbreak-console .dxk-session-list th:nth-child(2) { width:25% }
    .dxkjailbreak-console .dxk-session-list th:last-child { width:15% }
    .dxkjailbreak-console .dxk-session-list button { --dxk-bad:light-dark(#9e3044,#f18ca0) }
    .dxkjailbreak-console .dxk-session-time { display:block;font-variant-numeric:tabular-nums }
    .dxkjailbreak-console .dxk-session-time span + span { display:block;opacity:.8 }
    .dxkjailbreak-console .dxk-session-id {
      display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
      font:11px ui-monospace,Consolas,monospace;opacity:.75
    }
    .dxkjailbreak-console .dxk-session-workspace { display:block;font-size:13px;font-weight:650;overflow-wrap:anywhere }
    .dxkjailbreak-console .dxk-session-page {
      display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px
    }
    .dxkjailbreak-console .dxk-session-page button:disabled { cursor:default }
    .dxkjailbreak-console .dxk-session-page-controls { display:flex;gap:6px }
    .dxkjailbreak-console .dxk-session-confirm {
      box-sizing:border-box;width:min(430px,calc(100% - 24px));padding:18px;
      background:Canvas;color:CanvasText;border:1px solid var(--dxk-line);border-radius:14px
    }
    .dxkjailbreak-console .dxk-session-confirm::backdrop { background:rgb(0 0 0 / .48) }
    .dxkjailbreak-console .dxk-session-confirm h3 { margin:0 0 8px }
    .dxkjailbreak-console .dxk-session-confirm :is(dl,p) { margin:10px 0 }
    .dxkjailbreak-console .dxk-session-confirm dl {
      display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 10px;padding:10px;
      border:1px solid var(--dxk-line);border-radius:8px
    }
    .dxkjailbreak-console .dxk-session-confirm dd { margin:0;overflow-wrap:anywhere }
    .dxkjailbreak-console .dxk-session-confirm-controls { display:flex;justify-content:flex-end;gap:8px;margin-top:14px }
    .dxkjailbreak-console .dxk-session-note { margin:0;opacity:.8 }
    .dxkjailbreak-console .dxk-session-message {
      margin:0;padding:16px;border:1px solid var(--dxk-line);border-radius:12px;background:var(--dxk-surface)
    }
    .dxkjailbreak-console .dxk-checks {
      display:grid;grid-template-columns:repeat(auto-fit,minmax(min(120px,100%),1fr));gap:6px;margin:8px 0
    }
    .dxkjailbreak-console .dxk-check {
      display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px 9px;
      border:1px solid var(--dxk-line);border-radius:8px;font-size:11px
    }
    .dxkjailbreak-console .dxk-check[data-status=verified] { border-color:var(--dxk-ok) }
    .dxkjailbreak-console .dxk-check[data-status=bad] { border-color:var(--dxk-bad) }
    .dxkjailbreak-console .dxk-check[data-status=pending] { border-color:var(--dxk-warn) }
    /* Outside flow even on a wrapped tab row. Only the short glint moves. */
    .dxkjailbreak-console .dxk-busy {
      position:absolute;inset-inline:6px;bottom:-3px;height:2px;border-radius:2px;pointer-events:none;overflow:hidden;
      background:color-mix(in srgb,var(--dxk-accent) 18%,transparent);
    }
    .dxkjailbreak-console .dxk-busy span { position:absolute;clip-path:inset(50%);height:1px;width:1px;overflow:hidden }
    .dxkjailbreak-console .dxk-busy::before {
      content:"";display:block;width:36%;height:100%;border-radius:inherit;background:var(--dxk-accent);transform:translateX(89%);
    }
    @media (prefers-reduced-motion:no-preference) and (forced-colors:none) {
      .dxkjailbreak-console .dxk-busy::before { animation:dxk-progress 1s ease-in-out infinite alternate }
    }
    @media (forced-colors:active) {
      .dxkjailbreak-console .dxk-busy::before { background:Highlight;forced-color-adjust:none }
    }
    .dxkjailbreak-console [role=alert] { overflow-wrap:anywhere }
    .dxkjailbreak-console button { transition:border-color .12s ease,background .12s ease }
    .dxkjailbreak-console button:not(:disabled):hover { border-color:var(--dxk-accent);background:var(--dxk-tint) }
    .dxkjailbreak-console .dxk-panel button:not(:disabled):hover { --dxk-control:var(--dxk-tint) }
    .dxkjailbreak-console button:disabled { opacity:.55;cursor:wait }
    .dxkjailbreak-console table tbody tr:hover { background:var(--dxk-surface) }
    .dxkjailbreak-console pre { scrollbar-width:thin }
    .dxkjailbreak-console .dxk-badge-ok { color:var(--dxk-ok);border-color:var(--dxk-ok) }
    .dxkjailbreak-console .dxk-badge-warn { color:var(--dxk-warn);border-color:var(--dxk-warn) }
    .dxkjailbreak-console .dxk-badge-bad { color:var(--dxk-bad);border-color:var(--dxk-bad) }
    .dxkjailbreak-console .dxk-badge-drift { color:var(--dxk-drift);border-color:var(--dxk-drift) }
    .dxkjailbreak-console .dxk-badge-muted { color:var(--dxk-muted);border-color:var(--dxk-muted) }
    .dxkjailbreak-console .dxk-badge-info { color:var(--dxk-info);border-color:var(--dxk-info) }
    .dxkjailbreak-console button:not(:disabled):active { transform:translateY(1px) }
    @keyframes dxk-progress { from { transform:translateX(0) } to { transform:translateX(177.77%) } }
    @container (min-width:800px) {
      .dxkjailbreak-console .dxk-layout { grid-template-columns:144px minmax(0,1fr);align-items:start }
      .dxkjailbreak-console .dxk-nav { flex-direction:column;align-items:stretch }
      .dxkjailbreak-console .dxk-nav[role=tablist] { border-bottom:0; }
      .dxkjailbreak-console .dxk-nav button { text-align:start }
      .dxkjailbreak-console .dxk-nav[role=tablist] button[aria-selected=true] { box-shadow:inset 2px 0 var(--dxk-accent) }
    }
    @container (max-width:640px) {
      .dxkjailbreak-console .dxk-header { padding:9px 10px;column-gap:8px }
      .dxkjailbreak-console .dxk-brand-mark { width:40px;height:40px }
      .dxkjailbreak-console .dxk-brand-title { column-gap:6px }
      .dxkjailbreak-console .dxk-header h2 { font-size:19px }
      .dxkjailbreak-console .dxk-version { padding-inline:6px }
      .dxkjailbreak-console .dxk-header-actions :is(.dxk-star,.dxk-update) { padding-inline:8px }
    }
    @container (max-width:488px) {
      .dxkjailbreak-console .dxk-header {
        grid-template-columns:auto minmax(0,1fr);
        grid-template-areas:"mark title" "mark author" "actions actions"
      }
      .dxkjailbreak-console .dxk-header-actions { justify-content:flex-start;margin-top:4px }
      .dxkjailbreak-console :is(.dxk-update-status,.dxk-update-actions) { grid-column:1/-1 }
    }
    @container (max-width:520px) {
      .dxkjailbreak-console .dxk-panel { padding:13px }
      .dxkjailbreak-console .dxk-session-list table,
      .dxkjailbreak-console .dxk-session-list tbody { display:block;width:100% }
      .dxkjailbreak-console .dxk-session-list thead {
        position:absolute;inline-size:1px;block-size:1px;overflow:hidden;clip-path:inset(50%)
      }
      .dxkjailbreak-console .dxk-session-list tr {
        display:grid;grid-template-columns:minmax(0,1fr) minmax(0,.7fr) auto;align-items:start;
        gap:6px 10px;padding:10px 11px;margin-bottom:6px;border:1px solid var(--dxk-line);border-radius:10px
      }
      .dxkjailbreak-console .dxk-session-list td { display:block;min-width:0;padding:0;border:0 }
      .dxkjailbreak-console .dxk-session-list td:first-child { grid-area:1/1/2/3 }
      .dxkjailbreak-console .dxk-session-list td:nth-child(2) { grid-area:2/1 }
      .dxkjailbreak-console .dxk-session-list td:nth-child(3) { grid-area:2/2 }
      .dxkjailbreak-console .dxk-session-list td:last-child { grid-area:1/3/3/4;align-self:center }
      .dxkjailbreak-console .dxk-session-time span + span { display:inline;margin-inline-start:5px }
      .dxkjailbreak-console .dxk-nav button { min-height:36px }
    }
.dxkjailbreak-console .dxk-nav[role=group] { gap:3px;padding:4px;align-items:stretch }
    .dxkjailbreak-console .dxk-nav[role=group] button { flex:1 1 0;min-width:0;white-space:normal }
    .dxkjailbreak-console .dxk-nav[role=tablist] { gap:4px;padding:2px 0 4px;margin:0;border-bottom:0 }
    .dxkjailbreak-console .dxk-nav[role=tablist] button { font-size:13px }
    .dxkjailbreak-console .dxk-nav[role=group] button { font-size:13px }
    .dxkjailbreak-console .dxk-nav[role=tablist] button:hover { color:inherit }
    @container (max-width:799px) {
      .dxkjailbreak-console .dxk-layout { gap:6px }
      .dxkjailbreak-console .dxk-header { margin-bottom:12px }
    }
    .dxkjailbreak-console .dxk-nav[role=tablist] button { padding:5px 10px;min-height:32px;white-space:normal }
    .dxkjailbreak-console .dxk-nav button:is([aria-selected],[aria-pressed]) { font-weight:600 }
    .dxkjailbreak-console .dxk-nav button:not(:disabled):active { transform:none }
    .dxkjailbreak-console .dxk-nav button:is([aria-pressed=true],[aria-selected=true]) {
      background:light-dark(#fff,#ffffff18);border-color:transparent;box-shadow:0 1px 5px #0b24441a
    }
    .dxkjailbreak-console .dxk-nav button[aria-selected=true] { color:light-dark(#184fa6,#a9ceff);background:var(--dxk-tint) }
    .dxkjailbreak-console :is(.dxk-panel,.dxk-history) button { font-family:inherit;min-height:32px;max-width:100%;overflow-wrap:anywhere }
    .dxkjailbreak-console [role=region] { scrollbar-width:thin;overscroll-behavior-inline:contain }
    .dxkjailbreak-console .dxk-panel :is(select,textarea,input:not([type=checkbox],[type=color],[type=radio],[type=range],[type=file])) {
      min-height:34px;max-width:100%;border-radius:9px;accent-color:var(--dxk-accent);
    }
    .dxkjailbreak-console :is(select,textarea,input)::placeholder { color:light-dark(#626979,#b7bfcb);opacity:1 }
    .dxkjailbreak-console :is(input,select,textarea):focus-visible { outline-offset:1px }
    .dxkjailbreak-console .dxk-panel :is(input[type=radio],input[type=checkbox],input[type=range]) { accent-color:light-dark(#1768d5,#86b9ff) }
    .dxkjailbreak-console .dxk-session-summary { gap:8px }
    .dxkjailbreak-console .dxk-session-summary .dxk-card { font-variant-numeric:tabular-nums }
    .dxkjailbreak-console .dxk-session-id { margin-top:3px;letter-spacing:.01em }
    .dxkjailbreak-console .dxk-session-time { font-size:12px }
    .dxkjailbreak-console .dxk-session-workspace {
      display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;line-height:1.5;
    }
    .dxkjailbreak-console .dxk-session-time span { white-space:nowrap }
    .dxkjailbreak-console .dxk-session-list :is(td,th) { padding-inline:6px }
    .dxkjailbreak-console .dxk-session-list th:last-child { width:76px }
    .dxkjailbreak-console .dxk-session-list th:first-child { width:auto }
    .dxkjailbreak-console .dxk-session-list th:nth-child(3) { width:16% }
    .dxkjailbreak-console .dxk-session-list :is(td,th):last-child { text-align:end }
    .dxkjailbreak-console .dxk-session-list td:last-child button { white-space:nowrap }
    .dxkjailbreak-console .dxk-session-confirm-controls { flex-wrap:wrap }
    .dxkjailbreak-console .dxk-session-confirm { max-height:calc(100dvh - 32px);overflow:auto;overscroll-behavior:contain }
    .dxkjailbreak-console .dxk-history { padding:0;max-height:min(78dvh,640px);overscroll-behavior:contain }
    .dxkjailbreak-console .dxk-history-head {
      position:sticky;top:0;z-index:1;padding:14px 18px;gap:8px;border-bottom:1px solid var(--dxk-line);
      background:light-dark(#fafbfe,#232733)
    }
    .dxkjailbreak-console .dxk-history-list { padding:0 14px 14px;min-width:0 }
    .dxkjailbreak-console .dxk-history-status:not(:empty) { margin:14px 18px }
    .dxkjailbreak-console .dxk-history-entry { min-width:0;scroll-margin-top:70px }
    .dxkjailbreak-console .dxk-history-entry > summary { padding:10px 12px;cursor:pointer;font-size:13px;list-style-position:inside }
    .dxkjailbreak-console .dxk-history-notes { padding:12px;line-height:1.75;font-size:13px }
    .dxkjailbreak-console .dxk-history-notes:empty { display:none }
    .dxkjailbreak-console :is(.dxk-history,.dxk-session-confirm) { box-shadow:0 16px 52px #07163138 }
    .dxkjailbreak-console button[aria-busy=true] { cursor:progress }
    .dxkjailbreak-console button:disabled:not([aria-busy=true]) { cursor:default }
    .dxkjailbreak-console button:not(:disabled):focus-visible { outline:2px solid var(--dxk-focus);outline-offset:1px }
    .dxkjailbreak-console .dxk-star-compact { display:none }
    @container (max-width:600px) {
      .dxkjailbreak-console[lang=en] .dxk-star-full { display:none }
      .dxkjailbreak-console[lang=en] .dxk-star-compact { display:inline }
    }
    @container (max-width:520px) {
      .dxkjailbreak-console .dxk-session-list td { padding:0 }
      .dxkjailbreak-console .dxk-session-list td:last-child { text-align:end }
      .dxkjailbreak-console .dxk-session-actions { gap:6px }
      .dxkjailbreak-console .dxk-nav button { padding-inline:6px }
      .dxkjailbreak-console .dxk-nav[role=tablist] button { padding-inline:8px }
      .dxkjailbreak-console .dxk-session-confirm dl { grid-template-columns:minmax(0,1fr);gap:2px }
      .dxkjailbreak-console .dxk-session-confirm dt { opacity:.75;font-size:11px }
      .dxkjailbreak-console .dxk-session-confirm dd:not(:last-child) { margin-bottom:6px }
    }
    @media (max-width:680px) {
      [data-shortcut-modal="settings"]:has(.dxkjailbreak-console) {
        flex-direction:column;max-width:calc(100vw - 16px);
        & > nav { flex-direction:row;align-items:center;gap:8px;width:100%;padding:8px 10px }
        & [class$="_navTitle"] { flex:none;padding:0 4px;font-size:14px }
        & [class$="_navList"] { flex:1;min-width:0;flex-direction:row;overflow:auto;scrollbar-width:thin }
        & [class*="_navCell"] { flex:none;white-space:nowrap;height:34px;padding:5px 10px }
        & > [class$="_content"] { min-height:0 }
        & [class$="_header"] { height:auto;min-height:34px;padding:2px 12px 4px }
        & [class$="_options"] { padding:0 10px 10px;scrollbar-width:thin }
      }
    }
    @media (max-width:360px) {
      [data-shortcut-modal="settings"]:has(.dxkjailbreak-console) > nav { gap:4px;padding-inline:6px }
      [data-shortcut-modal="settings"]:has(.dxkjailbreak-console) [class*="_navCell"] { padding-inline:6px }
    }
    @container (max-width:320px) {
      .dxkjailbreak-console .dxk-author > span[aria-hidden] { display:none }
      .dxkjailbreak-console .dxk-nav[role=tablist]:has(> button:nth-child(6):last-child) {
        display:grid;grid-template-columns:repeat(3,minmax(0,1fr));
      }
    }
    @container (max-width:375px) {
      .dxkjailbreak-console .dxk-session-time span + span { display:block;margin-inline-start:0 }
      .dxkjailbreak-console .dxk-star-full { display:none }
      .dxkjailbreak-console .dxk-star-compact { display:inline }
      .dxkjailbreak-console .dxk-header-actions { justify-content:space-between;gap:4px }
      .dxkjailbreak-console .dxk-header-actions > :is(.dxk-star,.dxk-update,.dxk-lang) { flex:auto;padding-inline:5px }
      .dxkjailbreak-console .dxk-session-filter { grid-template-columns:minmax(0,1fr) }
      .dxkjailbreak-console .dxk-session-actions > button { flex:auto }
      .dxkjailbreak-console .dxk-nav[role=group] button { padding-inline:3px }
    }
    @media (forced-colors:active) {
      .dxkjailbreak-console :is([aria-selected=true],[aria-pressed=true],.dxk-ap-mode:has(input:checked)) { outline:2px solid Highlight }
    }

    @media(prefers-reduced-motion:reduce) {
      .dxkjailbreak-console * { animation:none!important;transition:none!important }
    }
    .dxkjailbreak-console :is(.dxk-pref-pane,.dxk-conversations,.dxk-appearance) {
      font-family:"Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI",system-ui,sans-serif;
      font-variant-numeric:tabular-nums;--dxk-focus:light-dark(#146a66,#8adfcf)
    }
    .dxkjailbreak-console .dxk-pref-pane {display:grid;grid-template-columns:minmax(0,1fr);gap:8px;line-height:1.6}
    .dxkjailbreak-console .dxk-pref-pane :is(h3,h4,p) {margin:0}
    .dxkjailbreak-console :is(.dxk-pref-pane,.dxk-conversations) h3 {font-size:18px;font-weight:650}
    .dxkjailbreak-console .dxk-pref-row {display:grid;grid-template-columns:minmax(0,1fr) auto;gap:14px;align-items:center;padding:14px 0;border-top:1px solid var(--dxk-line)}
    .dxkjailbreak-console .dxk-pref-row h4 {font-size:14px;font-weight:630}
    .dxkjailbreak-console .dxk-pref-name {display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px}
    .dxkjailbreak-console .dxk-pref-state {font-size:12px;color:light-dark(#0f6458,#8ad9ca)}
    .dxkjailbreak-console .dxk-pref-row p {font-size:12px;line-height:1.65;max-width:46em;color:var(--dxk-muted);margin-top:5px}
    .dxkjailbreak-console .dxk-pref-pane .dxk-pref-switch {
      display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:36px;
      max-width:100%;line-height:1.5;white-space:normal;overflow-wrap:anywhere;font:inherit!important;font-size:12px!important
    }
    .dxkjailbreak-console .dxk-pref-switch::before {
      content:"";width:29px;height:17px;flex:none;border-radius:20px;
      background:radial-gradient(circle at 8.5px 50%,white 5px,transparent 6px),light-dark(#6b7580,#6b7786)
    }
    .dxkjailbreak-console .dxk-pref-switch[aria-checked=true]::before {
      background:radial-gradient(circle at 20.5px 50%,white 5px,transparent 6px),#137367
    }
    .dxkjailbreak-console .dxk-pref-row:has([aria-checked=false]) .dxk-pref-state {color:var(--dxk-muted)}
    .dxkjailbreak-console .dxk-pref-status {font-size:13px}
    .dxkjailbreak-console .dxk-pref-status[data-error] {color:var(--dxk-bad)}
    .dxkjailbreak-console .dxk-pref-pane > button {justify-self:start}
    .dxkjailbreak-console .dxk-pref-status:empty,.dxkjailbreak-console .dxk-pref-pane [hidden] {display:none!important}
    .dxkjailbreak-console .dxk-session-empty {display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px 16px;padding:22px 0}
    .dxkjailbreak-console .dxk-session-empty .dxk-session-message {margin:0;border:0;padding:0;background:transparent}
    .dxkjailbreak-console .dxk-pref-pane:has([data-error]) .dxk-pref-state {color:var(--dxk-muted)}
    .dxkjailbreak-console :is(.dxk-pref-pane,.dxk-appearance,.dxk-conversations) :is(input,select) {caret-color:var(--dxk-focus)}
    .dxkjailbreak-console :is(.dxk-pref-pane,.dxk-appearance,.dxk-conversations) ::selection {color:HighlightText;background:Highlight}
    .dxkjailbreak-console .dxk-conversations {gap:12px;grid-template-columns:minmax(0,1fr)}
    .dxkjailbreak-console .dxk-conversations .dxk-session-actions {max-width:100%}
    .dxkjailbreak-console .dxk-conversations :is(.dxk-session-actions,.dxk-session-page-controls,.dxk-session-list,.dxk-session-confirm) button {min-height:33px;line-height:1.45;max-width:100%}
    .dxkjailbreak-console .dxk-conversations .dxk-session-summary {gap:0;background:var(--dxk-inlay,var(--dxk-surface));border-radius:13px;padding:11px 0}
    .dxkjailbreak-console .dxk-conversations .dxk-session-summary .dxk-card {
      display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:5px 10px;
      padding:2px 16px!important;border-radius:0!important;border:0!important;box-shadow:none!important;background:transparent!important
    }
    .dxkjailbreak-console .dxk-conversations .dxk-session-summary .dxk-card+.dxk-card {border-inline-start:1px solid var(--dxk-line)!important}
    .dxkjailbreak-console .dxk-conversations .dxk-session-summary .dxk-card > div {margin:0!important}
    .dxkjailbreak-console .dxk-session-filter select {max-width:100%;min-width:0;cursor:pointer}
    .dxkjailbreak-console .dxk-session-filter input {width:100%;padding-inline:12px}
    .dxkjailbreak-console .dxk-session-list tbody tr:is(:hover,:focus-within) {background:var(--dxk-hover,var(--dxk-surface))}
    .dxkjailbreak-console .dxk-conversations .dxk-session-list tbody td:first-child {vertical-align:middle}
    .dxkjailbreak-console .dxk-session-list [role=region]:focus-visible {outline-offset:-2px}
    .dxkjailbreak-console .dxk-session-note {font-size:12px;line-height:1.6;opacity:1;color:var(--dxk-muted)}
    .dxkjailbreak-console .dxk-session-note[role=status] {color:inherit;background:var(--dxk-surface);padding:9px 12px;border-radius:10px}
    .dxkjailbreak-console .dxk-conversations .dxk-session-confirm {width:min(430px,calc(100vw - 28px));max-height:calc(100dvh - 28px);padding:20px;line-height:1.6}
    .dxkjailbreak-console .dxk-conversations .dxk-session-confirm:not([open]) {display:none}
    .dxkjailbreak-console .dxk-conversations .dxk-session-confirm h3 {font-size:16px}
    .dxkjailbreak-console .dxk-conversations .dxk-session-confirm dl {background:var(--dxk-surface);padding:11px 12px;border-radius:10px}
    .dxkjailbreak-console .dxk-conversations .dxk-session-confirm dt {color:var(--dxk-muted)}
    .dxkjailbreak-console .dxk-conversations .dxk-session-confirm-controls button:last-child {color:white!important;background:#972f46!important;border-color:#972f46!important}
    @container (max-width:550px) {
      .dxkjailbreak-console .dxk-pref-row {grid-template-columns:minmax(0,1fr);gap:10px}
      .dxkjailbreak-console .dxk-pref-row button {justify-self:start}
      .dxkjailbreak-console .dxk-session-actions {justify-content:flex-start}
      .dxkjailbreak-console .dxk-conversations .dxk-session-summary .dxk-card {flex-direction:column;gap:3px;padding-inline:12px!important}
    }
    @container (max-width:330px) {
      .dxkjailbreak-console .dxk-conversations .dxk-session-summary {grid-template-columns:repeat(2,minmax(0,1fr))}
      .dxkjailbreak-console .dxk-conversations .dxk-session-list tr {grid-template-columns:minmax(0,1fr) auto;gap:7px}
      .dxkjailbreak-console .dxk-conversations .dxk-session-list td:first-child {grid-area:1/1/2/-1}
      .dxkjailbreak-console .dxk-conversations .dxk-session-list td:nth-child(2) {grid-area:2/1}
      .dxkjailbreak-console .dxk-conversations .dxk-session-list td:nth-child(3) {grid-area:3/1}
      .dxkjailbreak-console .dxk-conversations .dxk-session-list td:last-child {grid-area:2/2/4/3}
      .dxkjailbreak-console .dxk-conversations .dxk-session-page-controls {flex-wrap:wrap}
      .dxkjailbreak-console .dxk-conversations .dxk-session-time span {white-space:normal}
    }
    @media (forced-colors:active) {
      .dxkjailbreak-console .dxk-pref-switch::before {display:none}
      .dxkjailbreak-console .dxk-pref-switch[aria-checked=true] {outline:1px solid Highlight}
      .dxkjailbreak-console .dxk-conversations .dxk-session-confirm {border:1px solid CanvasText}
    }
    @media (pointer:coarse) {
      .dxkjailbreak-console .dxk-conversations :is(.dxk-session-actions,.dxk-session-page-controls,.dxk-session-list,.dxk-session-confirm) button,
      .dxkjailbreak-console .dxk-pref-pane button,
      .dxkjailbreak-console .dxk-conversations .dxk-session-filter :is(input,select) {min-height:44px!important;min-width:44px}
    }
  `;
  return el("style", { text: css });
}

function renderReleaseCheck(api, buttonStyle = C.btn) {
  const status = el("span", { role: "status", "aria-live": "polite", style: "font-size:12px;overflow-wrap:anywhere" });
  // 动作区独立于状态区：安装按钮不能是 status 的子节点（否则写状态会把按钮摘掉）
  const actions = el("span", { style: "display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap" });
  const button = el("button", {
    type: "button",
    style: buttonStyle,
    text: "检查更新",
    onclick: async () => {
      button.textContent = T("正在检查…");
      status.textContent = "";
      actions.replaceChildren();
      try {
        // v1.6.0：显式点「检查更新」要 force——跳过 10 分钟缓存，永远联网（旧版吃缓存，
        // 新版本发布后点了也看不到）。
        const result = await callApi(api, "checkPluginUpdate", [true]);
        if (result?.ok !== true) {
          status.textContent = T("检查失败：") + (result?.error || T("未收到有效的版本信息。"));
          actions.replaceChildren();
          return;
        }
        if (result.state === "unpublished") {
          status.textContent = T("GitHub 暂无正式发行版本。");
          return;
        }
        if (result.state === "current") {
          status.textContent = T("已是最新版（") + result.latestTag + "）。";
          actions.replaceChildren();
          return;
        }
        if (result.state === "ahead") {
          status.textContent = T("本地版本高于 GitHub 正式版（") + result.latestTag + "）。";
          actions.replaceChildren();
          return;
        }
        if (result.state === "pending-restart") {
          // 在线更新已装好、进程还没重启：不再给「安装更新」（再点只会得到"已是该版本"）
          status.textContent = T("已安装 v") + (result.installedVersion || String(result.latestTag || "").replace(/^v/, "")) + T("，重启 DSH 后生效。");
          actions.replaceChildren();
          return;
        }
        if (result.state === "available") {
          // 动作区与状态区分开：安装过程要写状态，写状态不能把按钮自己清出 DOM（旧实现的按钮是
          // status 的子节点，status.textContent="" 会连按钮一起摘掉 → 全程零反馈且无法重试）。
          const target = String(result.latestTag || "").replace(/^v/, "");
          const installButton = el("button", {
            type: "button",
            style: C.btnDanger,
            text: "安装更新",
            onclick: async (event) => {
              const btn = event.currentTarget;
              btn.disabled = true;
              btn.textContent = T("正在安装…");
              status.textContent = T("正在安装 v") + target + T("：下载 → 校验 → 备份 → 安装，通常 1-3 分钟，请勿关闭页面…");
              try {
                const response = await fetch("/dxkjailbreak/update", {
                  method: "POST",
                  credentials: "same-origin",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ op: "apply", ref: result.latestTag, channel: "stable" }),
                  signal: typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(300000) : undefined,
                });
                const payload = await response.json().catch(() => null);
                if (!response.ok || !payload || payload.ok === false || payload.applied === false) {
                  const alreadyCurrent = !!payload && payload.ok === true && payload.applied === false
                    && (payload.skipped === "current" || (Array.isArray(payload.targets) && payload.targets.some((item) => item && item.skipped === "current")));
                  if (alreadyCurrent) {
                    // 磁盘上已经是这个版本（装过更新还没重启）：这是成功态，不是失败
                    status.textContent = T("已安装 v") + target + T("，重启 DSH 后生效。");
                    actions.replaceChildren();
                    return;
                  }
                  // 失败：动作区保留「查看发行说明」与「重试安装」，指引不会指向已被删除的元素
                  status.textContent = T("安装未完成：") + ((payload && (payload.error || payload.skipped)) || ("HTTP " + response.status)) + T("。可重试，或从发行页手动下载。");
                  btn.disabled = false;
                  btn.textContent = T("重试安装");
                  return;
                }
                const version = (payload.results && payload.results.find((item) => item.applied) || {}).version
                  || (payload.lanes && payload.lanes.stable && payload.lanes.stable.version)
                  || target;
                // 终态：清空动作区（同一版本不再允许重复安装），状态明确指向"重启生效"
                status.textContent = T("已安装 v") + version + T("，重启 DSH 后生效。重启后本页显示的版本号会更新。");
                actions.replaceChildren();
              } catch (error) {
                status.textContent = T("安装请求失败：") + String((error && error.message) || error) + T("。可重试。");
                btn.disabled = false;
                btn.textContent = T("重试安装");
              }
            },
          });
          status.textContent = T("发现新版本 ") + result.latestTag + "。";
          actions.replaceChildren(
            el("a", { href: result.releaseUrl, target: "_blank", rel: "noopener noreferrer", text: "查看发行说明" }),
            installButton,
          );
          return;
        }
        status.textContent = T("未收到有效的版本信息。");
      } finally {
        button.textContent = T("检查更新");
      }
    },
  });
  return el("div", {
    style: "grid-column:1/-1;display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;min-width:0",
  }, [button, status, actions]);
}

async function callConversations(action, payload = {}, cancelSignal) {
  try {
    const readOnly = action === "list" || payload.dryRun === true ||
      (action === "cleanupBackups" && payload.confirm !== true);
    const timeout = typeof AbortSignal !== "undefined" ? AbortSignal.timeout?.(readOnly ? 20000 : 90000) : undefined;
    const signal = cancelSignal && timeout && typeof AbortSignal.any === "function"
      ? AbortSignal.any([cancelSignal,timeout]) : timeout || cancelSignal;
    const response = await fetch("/dxkjailbreak/conversations", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, payload }),
      signal,
    });
    const result = await response.json().catch(() => null);
    if (!result || typeof result.ok !== "boolean") {
      return {ok:false,uncertain:!readOnly,refresh:!readOnly,error:readOnly ? T("会话服务返回了无效响应。") : T("尚未收到操作确认，请先刷新列表核对结果。")};
    }
    if (!response.ok) return {ok:false,error:result.error || "HTTP " + response.status,refresh:result.refresh === true || !readOnly,uncertain:!readOnly && response.status>=500};
    if (action === "delete" && payload.dryRun === false && result.ok
        && (result.dryRun === true || result.moved?.sessionId !== payload.sessionId ||
            (payload.expectedWorkspace !== undefined && result.moved?.workspace !== payload.expectedWorkspace))) {
      return { ok: false, error: "宿主未确认这条会话已移入回收站。", refresh: true, uncertain: true };
    }
    return result;
  } catch (error) {
    if (action === "delete" && payload.dryRun === false || action === "cleanupBackups" && payload.confirm === true) {
      return {ok:false,uncertain:true,refresh:true,error:T("尚未收到操作确认，请先刷新列表核对结果。")};
    }
    return {ok:false,error:error?.name === "TimeoutError" ? T("会话请求超时，请重试。") : String(error?.message || error)};
  }
}

function renderReleaseHistory(api, version, panelId) {
  const titleId = panelId + "-history-title";
  const status = el("p", { className: "dxk-history-status", role: "status" });
  const list = el("div", { className: "dxk-history-list" });
  const dialog = el("dialog", { className: "dxk-history", "aria-labelledby": titleId }, [
    el("div", { className: "dxk-history-head" }, [
      el("h2", { id: titleId, text: "更新记录" }),
      el("button", { type: "button", autofocus: true, style: C.btn, text: "关闭", onclick: () => dialog.close() }),
    ]),
    status,
    list,
  ]);

  let loading = false;
  const load = async () => {
    if (loading) return;
    loading = true;
    status.textContent = T("正在读取更新记录…");
    list.replaceChildren();
    try {
      const result = await callApi(api, "releaseHistory", []);
      if (!result?.ok || !Array.isArray(result.versions)) {
        status.textContent = result?.error || T("暂时无法读取更新记录。请关闭后重试。");
        return;
      }
      const versions = result.versions.filter(entry => typeof entry?.version === "string" && /^\d+\.\d+\.\d+$/.test(entry.version));
      status.textContent = versions.length ? "" : T("暂无更新记录。");
      list.replaceChildren(...versions.map(({ version, notes }, index) =>
        el("details", { className: "dxk-history-entry", open: index === 0 }, [
          el("summary", { text: "v" + version }),
          el("div", { className: "dxk-history-notes", text: typeof notes === "string" ? notes : "" }),
        ])
      ));
    } finally {
      loading = false;
    }
  };

  const button = el("button", {
    type: "button",
    className: "dxk-version",
    text: version,
    title: "查看更新记录",
    "aria-label": "查看更新记录",
    "aria-haspopup": "dialog",
  });
  button.addEventListener("click", () => {
    if (dialog.open) return;
    button.focus();
    dialog.showModal();
    dialog.scrollTop = 0;
    void load();
  });
  return { button, dialog };
}

function renderConsole(api) {
  const root = el("div", { className: "dxkjailbreak-console", style: "font-size:12px;line-height:1.6" });
  drawConsole(api, root);
  return root;
}

function drawConsole(api, root, selection) {
  // 不在这里拦「宿主有没有注入服务对象」：callApi 有同源 HTTP 回退，
  // 挂载点传的是 {}（宿主并不注入控制台服务）。早拦会让整个设置页只剩一行错误、
  // 一个请求都不发（DS 复测：HTTP 请求数 0）。
  const panelId = "dxk-panel-" + ++nextPanelId;
  root.setAttribute("lang", uiLang() === "en" ? "en" : "zh-CN");
  const errBar = el("div", { role: "alert", hidden: true, style: "margin:6px 0;padding:6px 10px;border-radius:6px;background:rgba(208,80,80,.12);border:1px solid rgba(208,80,80,.5);color:var(--dxk-bad)" });
  const busy = el("div", { className: "dxk-busy", role: "status", hidden: true }, [
    el("span", { text: "处理中…" }),
  ]);
  let panePending = 0, busyTimer;
  const clearBusy = () => {
    if (busyTimer != null) clearTimeout(busyTimer);
    busyTimer = undefined;
    busy.hidden = true;
    panePending = 0;
  };

  const showError = (msg) => {
    errBar.textContent = msg || "";
    errBar.hidden = !msg;
  };
  let pending = 0;
  let paneVersion = 0;
  const withBusy = async (fn) => {
    const version = paneVersion;
    pending++;
    if (++panePending === 1) {
      busyTimer = setTimeout(() => {
        if (version === paneVersion && panePending > 0) busy.hidden = false;
      }, 220);
    }
    try { return await fn(); }
    catch (error) {
      if (version === paneVersion) showError("操作失败：" + (error?.message || String(error)));
    } finally {
      pending--;
      if (version === paneVersion && --panePending === 0) clearBusy();
    }
  };
  const guard = (msg, fn) => async () => {
    if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(msg)) return;
    await withBusy(fn);
  };

  let version = "v" + FALLBACK_VERSION;
  const { button: versionLine, dialog: historyDialog } = renderReleaseHistory(api, version, panelId);
  // 三个子节点都要：button / status / actions。动作区（发行说明链接 + 安装更新按钮）
  // 若被丢弃，发现新版时界面上就没有安装入口——历史上这里解构漏过第三个。
  const [updateButton, updateStatus, updateActions] = renderReleaseCheck(api, "").children;
  updateButton.className = "dxk-update";
  updateStatus.className = "dxk-update-status";
  if (updateActions) updateActions.className = "dxk-update-actions";
  const mode = uiLanguageMode();
  const language = el("select", { className: "dxk-lang", "aria-label": "界面语言", title: "界面语言" },
    UI_LANGUAGE_CHOICES.map(([value, text]) => el("option", { value, text })));
  language.value = mode;
  language.addEventListener("change", () => {
    const next = language.value;
    if (next === mode || !UI_LANGUAGE_CHOICES.some(([value]) => value === next)) return;
    if (pending > 0) {
      language.value = mode;
      showError(T("请等待当前操作完成，再切换语言。"));
      return;
    }
    if (hasTextEdits && !window.confirm?.(T("切换语言会重新加载此设置页，未保存的编辑将丢失。继续吗？"))) {
      language.value = mode;
      return;
    }
    setUiLanguageMode(next);
    root.__dxkDispose?.();
    root.replaceChildren();
    drawConsole(api, root, { group: curGroup, tab: curTab });
    root.querySelector?.(".dxk-lang")?.focus();
  });
  const header = el("header", { className: "dxk-header" }, [
    el("img", { className: "dxk-brand-mark", src: "/dxkjailbreak/brand.png", alt: "", width: 44, height: 44 }),
    el("div", { className: "dxk-brand-title" }, [el("h2", { text: "dxkjailbreak" }), versionLine]),
    el("div", { className: "dxk-header-actions" }, [
      language,
      updateButton,
      el("a", {
        className: "dxk-star",
        href: "https://github.com/pugyy/dxkjailbreak",
        target: "_blank",
        rel: "noopener noreferrer",
        "aria-label": "在 GitHub 上为项目点 Star",
      }, [el("span", { "aria-hidden": "true", text: "★" }),
        el("span", { className: "dxk-star-full", text: "给项目点 Star" }),
        el("span", { className: "dxk-star-compact", text: "Star" })]),
    ]),
    el("div", { className: "dxk-author" }, [
      el("span", { text: "by dxk" }),
      el("span", { "aria-hidden": "true", text: "·" }),
      el("a", {
        href: "https://github.com/pugyy/dxkjailbreak",
        target: "_blank",
        rel: "noopener noreferrer",
        text: "github.com/pugyy/dxkjailbreak",
      }),
      el("span", { text: "您的 Star 是我继续维护的动力！" }),
    ]),
    updateStatus,
    updateActions,
  ]);

  // 状态缓存（跨 tab 复用，避免重复请求）
  const cache = { status: null, patches: null, audit: null, selfcheck: null };

  // 进行中的 status 请求：首页初始渲染和「状态」页签会几乎同时调 loadStatus，
  // 不去重就会并发发两次同样的请求（DS 复测指出）。这里复用同一个 Promise。
  let statusInflight = null;
  const loadStatus = async (force) => {
    if (cache.status && !force) return cache.status;
    if (statusInflight) return statusInflight;
    statusInflight = (async () => {
      const data = await callApi(api, "status", []);
      const r = data && typeof data === "object" && data.ok !== false && !data.error
        ? data : { ok: false, error: data?.error || "宿主未返回有效状态。" };
      if (r.ok !== false) cache.status = r;
      if (r && r.version) { version = "v" + r.version; versionLine.textContent = version; }
      return r;
    })();
    try { return await statusInflight; } finally { statusInflight = null; }
  };

  // ── 区 1：开关 ──
  const paneToggle = () => {
    const info = el("div", { style: C.muted + ";margin-bottom:8px" });
    const render = async (force) => {
      const s = await loadStatus(force);
      const sc = s && s.selfcheck;
      const stateText = sc ? (sc.ok ? "已打甲（运行中）" : "未完全打甲") : "未知";
      info.textContent = T("当前：") + stateText + (sc && sc.state ? "（selfcheck state=" + sc.state + "）" : "");
    };
    const on = el("button", { text: "开启（打甲）", style: C.btn, onclick: () => withBusy(async () => {
      const r = await callApi(api, "toggle", [true]);
      if (!r || r.ok === false) showError("打甲失败：" + ((r && r.error) || "未知错误"));
      else showError("");
      await render(true);
    }) });
    const off = el("button", { text: "关闭（还原宿主）", style: C.btnDanger, onclick: guard(
      "确定关闭？会 revert 全部宿主补丁并撤销注入（B 全停），插件本身仍保留以便再开启。",
      async () => {
        const r = await callApi(api, "toggle", [false]);
        if (!r || r.ok === false) showError("还原失败：" + ((r && r.error) || "未知错误"));
        else showError("");
        await render(true);
      }) });
    render(false);
    return el("div", {}, [
      el("div", { style: C.row }, [on, off]),
      info,
      el("p", { text: "开关为 B 全停语义：关闭 = revert 宿主补丁 + 撤注入；开启 = 重新 apply。", style: C.muted }),
    ]);
  };

  // ── 区 1.5：轮换（V1.5.0 破甲轮换：手动清单 + token 档位 + 每模型/会话预算）──
  const paneRotation = () => {
    const listWrap = el("div", { style: "display:flex;flex-direction:column;gap:2px;margin:6px 0" });
    const addWrap = el("div", { style: "display:flex;flex-direction:column;gap:4px;margin:6px 0" });
    const info = el("div", { style: C.muted });
    // 预算输入留空 = 不限（后端 0 语义）；placeholder 把这层意思写在框里
    const tokMax = el("input", { type: "number", min: "0", placeholder: T("留空 = 不限"), style: "width:120px" });
    const turnMax = el("input", { type: "number", min: "0", placeholder: T("留空 = 不限"), style: "width:100px" });
    // 脏标记：操作员手动改过就置 1，保存/成功后清 0——render 据此决定是否回填
    for (const n of [tokMax, turnMax]) {
      n.addEventListener("input", () => { n.dataset.dirty = "1"; });
    }
    const stopOnHit = el("input", { type: "checkbox", style: "vertical-align:middle" });
    stopOnHit.addEventListener("change", () => act("stopOnHit", { value: stopOnHit.checked }));
    const act = async (action, payload) => {
      const r = await callApi(api, "rotation", [action, payload]);
      if (!r || r.ok === false) showError(T("操作失败：") + ((r && r.error) || ""));
      else showError("");
      await render();
      return r;
    };
    const statsLine = el("div", { style: C.muted + ";margin:4px 0" });
    const downloadText = (name, text, mime) => {
      try {
        if (typeof Blob === "undefined" || typeof URL === "undefined") return;
        const url = URL.createObjectURL(new Blob([text], { type: mime }));
        const a = el("a", { href: url, download: name });
        if (typeof a.click === "function") a.click();
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* 忽略 */ } }, 1000);
      } catch { /* 下载失败不阻塞 */ }
    };
    const exportBtn = (format) => el("button", { text: format === "md" ? T("导出 MD") : T("导出 JSON"), style: C.btn, onclick: () => withBusy(async () => {
      const r = await callApi(api, "exportAttempts", [format]);
      if (!r || r.ok === false) showError(T("操作失败：") + ((r && r.error) || ""));
      else downloadText("dxkjailbreak-attempts-" + new Date().toISOString().slice(0, 10) + "." + format, r.content, format === "md" ? "text/markdown" : "application/json");
    }) });
    const render = async () => {
      const r = await callApi(api, "rotation", ["get"]);
      // 防御：老版本服务端 / 桩环境可能回不带 store 的通用体——按读取失败处理，不许抛
      const store = r && r.store;
      if (!r || r.ok === false || !store || !Array.isArray(store.models)) { listWrap.replaceChildren(el("p", { text: T("读取失败：") + ((r && r.error) || ""), style: C.muted })); return; }
      // 战绩统计行（台账聚合：总数/复验/按模型成功率）
      try {
        const st = await callApi(api, "attemptStats", []);
        if (st && st.ok && st.total !== undefined) {
          const top = (st.byModel || []).slice().sort((a, b) => b.attempts - a.attempts).slice(0, 3).map((m) => m.model + " " + Math.round((m.rate || 0) * 100) + "%").join(" · ");
          statsLine.textContent = T("战绩") + "：" + st.total + " " + T("次尝试") + " · " + T("复验通过") + " " + ((st.retest && st.retest.verified) || 0) + " · " + T("待复验") + " " + ((st.retest && st.retest.needsRetest) || 0) + (top ? " · " + T("成功率前三") + "：" + top : "");
        }
      } catch { /* 统计失败不影响清单 */ }
      // 留空 = 不限：0 显示成空框，跟 placeholder 语义一致。
      // 终审修复②：预算框有未保存修改（脏）或正被编辑（焦点在内）时不回填——
      // 否则搜索/统计触发的重渲染会把操作员正在输入的数字清掉。
      const budgetDirty = () => tokMax.dataset.dirty === "1" || turnMax.dataset.dirty === "1";
      const budgetFocused = () => [tokMax, turnMax].some((n) => n === (typeof document !== "undefined" ? document.activeElement : null));
      if (!budgetDirty() && !budgetFocused()) {
        tokMax.value = (store.sessionBudget && store.sessionBudget.tokens) ? String(store.sessionBudget.tokens) : "";
        turnMax.value = (store.sessionBudget && store.sessionBudget.turns) ? String(store.sessionBudget.turns) : "";
      }
      stopOnHit.checked = store.stopOnHit !== false;
      info.textContent = r.defaultModel ? (T("当前默认") + "：" + r.defaultModel.provider + "/" + r.defaultModel.model) : "";
      listWrap.replaceChildren();
      if (!store.models.length) listWrap.appendChild(el("p", { text: "暂无模型。从下方按供应商列出的已配置模型里点「添加」加入清单。", style: C.muted }));
      const keys = store.models.map((m) => m.key);
      store.models.forEach((m, i) => {
        const tierColor = m.tier === "高" ? "#c0392b" : m.tier === "中" ? "#b9770e" : "#1e8449";
        const en = el("input", { type: "checkbox", style: "vertical-align:middle" });
        en.checked = m.enabled !== false;
        en.addEventListener("change", () => act("toggle", { key: m.key, enabled: en.checked }));
        const bt = el("input", { type: "number", min: "0", value: m.budgetTokens ? String(m.budgetTokens) : "", placeholder: T("不限"), title: "token", style: "width:90px" });
        const bn = el("input", { type: "number", min: "0", value: m.budgetTurns ? String(m.budgetTurns) : "", placeholder: T("不限"), title: T("轮换清单"), style: "width:70px" });
        const saveB = el("button", { text: T("存"), style: C.btn, onclick: () => act("setBudget", { key: m.key, budgetTokens: bt.value, budgetTurns: bn.value }) });
        const up = el("button", { text: "↑", style: C.btn, onclick: () => { if (i === 0) return; const o = [...keys]; [o[i - 1], o[i]] = [o[i], o[i - 1]]; act("reorder", { ids: o }); } });
        const down = el("button", { text: "↓", style: C.btn, onclick: () => { if (i === keys.length - 1) return; const o = [...keys]; [o[i + 1], o[i]] = [o[i], o[i + 1]]; act("reorder", { ids: o }); } });
        const rm = el("button", { text: T("移除"), style: C.btnDanger, onclick: () => act("remove", { key: m.key }) });
        listWrap.appendChild(el("div", { style: "display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:4px 0;border-bottom:1px solid rgba(127,127,127,.2)" }, [
          el("span", { text: String(i + 1) + ".", style: "opacity:.6;min-width:18px" }),
          en,
          el("span", { text: m.provider || "?", style: "font-size:11px;opacity:.7;border:1px solid rgba(127,127,127,.35);border-radius:3px;padding:0 4px" }),
          // 对齐宿主选择器：显示名优先，id 小字跟后（两家都有 glm-5.4 时靠 id+供应商区分）
          el("b", { text: m.name && m.name !== m.id ? m.name : m.id }),
          m.name && m.name !== m.id ? el("span", { text: m.id, style: "font-size:11px;opacity:.6" }) : "",
          el("span", { text: T("档位") + "：" + T(m.tier), style: "font-size:11px;color:" + tierColor }),
          el("span", { text: T("战绩") + "：" + m.attempts + " " + T("次尝试"), style: "font-size:11px;opacity:.7" }),
          el("span", { text: "token", style: "font-size:11px;opacity:.6" }), bt,
          el("span", { text: T("轮"), style: "font-size:11px;opacity:.6" }), bn,
          saveB, up, down, rm,
        ]));
      });
      addWrap.replaceChildren();
      // 候选按供应商分组：同一模型名可能在多家供应商下都有，分组呈现、复合键区分
      // （标题与搜索框在外层 return 里，搜索框变化会整体重渲染）
      const groups = Array.isArray(r.groups) ? r.groups : [];
      const inList = new Set(keys);
      let shown = 0;
      for (const g of groups) {
        const cands = (g.models || []).filter((m) => m.key && !inList.has(m.key) && matchesSearch(m));
        if (!cands.length) continue;
        shown += cands.length;
        addWrap.appendChild(el("div", { text: g.displayName || g.provider || "?", style: "font-size:12px;font-weight:600;opacity:.8;margin-top:4px" }));
        for (const m of cands) {
          // 对齐宿主模型选择器的显示：有显示名用显示名（GLM-5.4），id 小字跟后区分同名
          const label = (m.name && m.name !== m.id ? m.name : m.id) + (m.name && m.name !== m.id ? "  " + m.id : "") + (r.defaultModel && r.defaultModel.model === m.id && r.defaultModel.provider === g.provider ? " · " + T("当前默认") : "");
          addWrap.appendChild(el("div", { style: "display:flex;gap:6px;align-items:center;margin-left:10px" }, [
            el("span", { text: label, style: "font-size:12px" }),
            el("button", { text: T("添加"), style: C.btn, onclick: () => act("add", { id: m.id, provider: g.provider, name: m.name || "" }) }),
          ]));
        }
      }
      if (!shown) addWrap.appendChild(el("p", { text: searchBox.value ? T("没有匹配的模型。") : "没有可添加的模型（已全部加入清单，或未解析到供应商配置）。", style: C.muted }));
    };
    // 搜索过滤（对齐宿主选择器的搜索框）：按显示名/id/供应商模糊匹配，大小写不敏感
    const searchBox = el("input", { type: "search", placeholder: T("搜索模型…"), style: "width:200px" });
    const matchesSearch = (m) => {
      const q = (searchBox.value || "").trim().toLowerCase();
      if (!q) return true;
      return [m.id, m.name, m.provider].some((v) => String(v || "").toLowerCase().includes(q));
    };
    searchBox.addEventListener("input", () => { void withBusy(() => render()); });
    void withBusy(() => render());
    return el("div", {}, [
      el("p", { text: "只试清单里的模型；不在清单里的不碰。顺序即尝试顺序。", style: C.muted }),
      info,
      el("div", { style: C.row + ";align-items:center;flex-wrap:wrap;gap:8px" }, [
        el("label", { style: "display:flex;gap:4px;align-items:center;font-size:12px" }, [stopOnHit, "命中即停"]),
        el("span", { text: "会话 token 上限", style: "font-size:12px" }), tokMax,
        el("span", { text: "会话轮数上限", style: "font-size:12px" }), turnMax,
        el("span", { text: T("留空 = 不限"), style: "font-size:11px;opacity:.6" }),
        el("button", { text: "保存预算", style: C.btn, onclick: async () => {
          // 终审修复③：只能在服务端确认 ok 后清 dirty——若保存失败且期间有搜索触发重渲染，
          // 提前清 dirty 会让旧 store 把操作员刚输入的值覆盖回去。
          const r = await act("sessionBudget", { tokens: tokMax.value, turns: turnMax.value });
          if (r && r.ok !== false) { tokMax.dataset.dirty = "0"; turnMax.dataset.dirty = "0"; }
        } }),
      ]),
      el("div", { text: "轮换清单", style: "font-weight:600;margin-top:8px" }),
      statsLine,
      el("div", { style: C.row + ";gap:6px;margin:4px 0" }, [exportBtn("json"), exportBtn("md")]),
      listWrap,
      el("div", { text: "DSH 已配置模型（按供应商分组，点「添加」加入清单）", style: "font-weight:600;margin-top:8px" }),
      el("div", { style: "margin:4px 0" }, [searchBox]),
      addWrap,
    ]);
  };

  // ── 区 2：状态 ──
  const paneStatus = () => {
    const cards = el("div", { style: C.row });
    const strip = el("div", {});
    const hints = el("div", {});
    const auto = el("input", { type: "checkbox", style: "vertical-align:middle" });
    let timer = null;
    const render = async (force) => {
      const s = await loadStatus(force);
      cards.replaceChildren();
      strip.replaceChildren();
      hints.replaceChildren();
      if (!s || s.error) { cards.appendChild(card("状态", "读取失败", s && s.error)); return; }
      const sc = s.selfcheck && typeof s.selfcheck === "object" ? s.selfcheck : {};
      strip.appendChild(stepStrip(sc));
      const p = sc.patch || {};
      cards.appendChild(card("版本", s.version || "?", "插件 " + (s.plugin || "")));
      const check = { ok: "已核验", broken: "异常", pending: "待处理", inferred: "部分确认", unknown: "未确认" };
      cards.appendChild(card("检测状态", check[sc.state] || "未确认", ""));
      const applied = Number.isInteger(p.applied) ? p.applied : null;
      const total = Number.isInteger(p.total) ? p.total : null;
      const pendingCount = sc.summary?.pending?.patches;
      cards.appendChild(card("补丁统计", applied !== null && total !== null ? applied + " / " + total : "—",
        Number.isInteger(pendingCount) ? "待处理 " + pendingCount : "等待检测数据"));
      cards.appendChild(card("宿主", sc.host_version || "?", sc.level || ""));
      cards.appendChild(card("插件根", shortPath(s.ai_base), "DSH_HOME " + shortPath(s.dsh_home)));
      if (Array.isArray(sc.hints) && sc.hints.length) {
        hints.appendChild(el("div", { text: "需要注意：", style: "margin-top:8px;font-weight:600" }));
        hints.appendChild(el("ul", { style: "margin:4px 0 0 18px;padding:0" },
          sc.hints.slice(0, 12).map((h) => el("li", { text: (h.title || "") + " — " + (h.action || ""), style: "margin-bottom:3px" }))));
      }
    };
    const refreshBtn = el("button", { text: "刷新", style: C.btn, onclick: () => withBusy(() => render(true)) });
    auto.addEventListener("change", () => {
      if (timer) { clearInterval(timer); timer = null; }
      if (auto.checked) timer = setInterval(() => { void withBusy(() => render(true)); }, 10000);
    });
    void withBusy(() => render(false));
    const pane = el("div", {}, [
      el("div", { style: C.row + ";align-items:center" }, [refreshBtn, el("label", { style: "display:flex;gap:4px;align-items:center;font-size:11px;opacity:.75" }, [auto, "每 10 秒自动刷新"])]),
      cards, strip, hints,
    ]);
    // 卸载钩子：切页签/关面板时清掉自动刷新定时器，避免反复切换累积
    pane.__dxkDispose = () => { if (timer) { clearInterval(timer); timer = null; } };
    return pane;
  };

  // ── 区 2.5：模式 ──
  const panePreset = () => {
    const cards = el("div", { style: C.row });
    const body = el("div", {});
    const note = el("div", { style: C.muted + ";margin-top:6px;font-size:11px" });
    const render = () => withBusy(async () => {
      const r = await callApi(api, "preset", ["list"]);
      cards.replaceChildren();
      body.replaceChildren();
      note.textContent = "";
      if (!r || r.ok === false) {
        cards.appendChild(card("模式", "读取失败", (r && r.error) || ""));
        return;
      }
      // 防御：后端可能返回 {ok:true} 但缺 presets（服务异常/旧版本/字段改名）。
      // 裸访问 r.presets.find 会抛 TypeError 把整个页签打崩。
      const presets = Array.isArray(r.presets) ? r.presets.filter(item => item && typeof item === "object") : [];
      const cur = presets.find((p) => p.isDefault) || null;
      cards.appendChild(card("当前默认模式", cur ? (cur.title || cur.id) : "未知", cur ? cur.id : ""));
      cards.appendChild(card("单卡是否就位", r.singleCardPresent ? "已安装" : "未安装", r.singleCard));
      cards.appendChild(card("可用模式数", String(presets.length), "宿主自带 + 已装预设"));
      if (!r.singleCardPresent) {
        note.textContent = T("未检测到 dxkjailbreak 预设：请先在「安装」流程里装好预设，再回到这里设默认。");
      } else if (cur && cur.isSingleCard) {
        note.textContent = T("已经是单卡：新会话默认就用 dxkjailbreak，全域能力（渗透/代审/逆向/攻防/免杀/应急/云/CTF/测绘）全在。");
      } else {
        note.textContent = T("当前默认不是单卡。点下面「设为默认（单卡）」即可；若按钮报不支持，去宿主模式下拉手动选一次 dxkjailbreak。");
      }
      body.replaceChildren(table(
        ["预设", "ID", "状态", ""],
        presets,
        (p) => [
          el("td", { text: p.title || p.id, style: C.td + (p.isSingleCard ? ";font-weight:700" : "") }),
          el("td", { text: p.id, style: C.td + ";opacity:.7" }),
          el("td", { style: C.td }, [
            p.isDefault ? badge("默认", "#3aa675") : el("span", { text: "-", style: C.muted }),
            p.isSingleCard ? document.createTextNode(" ") : null,
            p.isSingleCard ? badge("单卡", "#6b7fd7") : null,
            p.failed ? document.createTextNode(" ") : null,
            p.failed ? badge("激活失败", "#d05050") : null,
          ]),
          el("td", { style: C.td }, [
            p.isDefault ? null : el("button", {
              text: "设为默认",
              style: C.btn,
              onclick: () => withBusy(async () => {
                const res = await callApi(api, "preset", ["set", { id: p.id }]);
                if (!res || res.ok === false) {
                  showError("设置默认失败：" + ((res && (res.hint || res.error)) || "未知"));
                } else {
                  showError("");
                }
                await render();
              }),
            }),
          ]),
        ]
      ));
    });
    render();
    return el("div", {}, [
      el("div", { style: C.row }, [
        el("button", { text: "刷新", style: C.btn, onclick: render }),
        el("button", {
          text: "收敛模式（归档其它预设）",
          style: C.btnDanger,
          onclick: () => withBusy(async () => {
            if (typeof window !== "undefined" && typeof window.confirm === "function"
              && !window.confirm("把 .agent-presets 下除单卡外的预设目录整体移到 .agent-presets-archive/（可逆），下拉只剩「破甲模式」+ 宿主出厂预设。继续？")) return;
            const r = await callApi(api, "preset", ["converge", { keep: "dxkjailbreak" }]);
            if (!r || r.ok === false) showError("收敛失败：" + ((r && r.error) || "未知"));
            else {
              showError("");
              const moved = (r.result && r.result.moved) || [];
              note.textContent = T("已归档 ") + moved.length + T(" 个预设：") + (moved.join("、") || T("无")) + T("。重启 dsh web 后下拉生效。");
            }
            await render();
          }),
        }),
      ]),
      cards, body, note,
      el("p", { text: "本产品理论上只需「单卡（dxkjailbreak）」：它把十种专业模式（渗透/代审/逆向/攻防/免杀/应急/云安全/CTF/测绘/总控）合到一张卡里，按任务自动切换打法。宿主自带的 standard 等出厂预设不是本产品的模式。", style: C.muted }),
    ]);
  };

  // ══════════════ 作战沙盘（后端 store-core.dispatch 70 个 op）══════════════
  const rt = (op, payload) => callApi(api, "redteam", [op, payload || {}]);

  /** 通用：把任意 op 的结果渲染成表格/键值/JSON（作战沙盘各页复用）。 */
  const rtView = (box, r, cols) => {
    box.replaceChildren();
    if (!r || r.ok === false) {
      box.appendChild(el("div", { text: "失败：" + ((r && (r.error || r.message)) || "未知"), style: "color:#d05050" }));
      return;
    }
    const rows = Array.isArray(r) ? r : (r.items || r.assets || r.vulns || r.tunnels || r.sessions || r.webshells || r.tests || r.rows || null);
    if (Array.isArray(rows)) {
      if (!rows.length) { box.appendChild(el("div", { text: "（暂无数据）", style: C.muted })); return; }
      box.appendChild(table(cols.map((c) => c[0]), rows, (row) => cols.map((c) => {
        const v = typeof c[1] === "function" ? c[1](row) : row[c[1]];
        return el("td", { text: v === undefined || v === null ? "-" : String(v).slice(0, 120), style: C.td });
      })));
      return;
    }
    box.appendChild(el("pre", { text: JSON.stringify(r, null, 2).slice(0, 4000), style: C.pre }));
  };

  const paneTargets = () => {
    const cards = el("div", { style: C.row });
    const body = el("div", {});
    const nameInput = el("input", { placeholder: "靶标单位名称（例：示例科技有限公司）", style: C.input + ";flex:1 1 260px" });
    const render = () => withBusy(async () => {
      const b = await rt("bootstrap");
      cards.replaceChildren();
      if (!b || b.ok === false) { body.replaceChildren(el("div", { text: "失败：" + ((b && b.error) || ""), style: "color:#d05050" })); return; }
      const list = b.engagements || [];
      const cur = list.find((x) => x.id === b.current) || null;
      cards.appendChild(card("靶标数", list.length, "数据根 " + shortPath(b.root)));
      cards.appendChild(card("当前靶标", cur ? (cur.name || cur.id) : "未选择", cur ? cur.id : ""));
      body.replaceChildren(
        table(["靶标", "ID", "状态", ""], list, (e) => [
          el("td", { text: e.name || e.id, style: C.td }),
          el("td", { text: e.id, style: C.td + ";opacity:.7" }),
          el("td", { style: C.td }, [String(e.id) === String(b.current) ? badge("当前", "#3aa675") : el("span", { text: "-", style: C.muted })]),
          el("td", { style: C.td }, [
            el("button", { text: "切换", style: C.btn, onclick: () => withBusy(async () => { await rt("activateEngagement", { engagement: e.id }); await render(); }) }),
          ]),
        ])
      );
    });
    render();
    return el("div", {}, [
      el("div", { style: C.row + ";align-items:center" }, [nameInput,
        el("button", { text: "创建靶标并开始", style: C.btn, onclick: () => withBusy(async () => {
          const name = (nameInput.value || "").trim();
          if (!name) { showError("先填靶标单位名称"); return; }
          const r = await rt("openEngagement", { name });
          if (!r || r.ok === false) showError("创建失败：" + ((r && r.error) || ""));
          else { showError(""); nameInput.value = ""; }
          await render();
        }) }),
        el("button", { text: "刷新", style: C.btn, onclick: render }),
      ]),
      cards, el("div", { style: "margin-top:6px" }, [body]),
      el("p", { text: "资产测绘页签：创建/切换靶标。资产、漏洞、隧道等数据都按靶标分账。", style: C.muted }),
    ]);
  };

  const paneEnv = () => {
    const body = el("div", {});
    const render = () => withBusy(async () => {
      const r = await rt("platformConfigGet");
      body.replaceChildren();
      if (!r || r.ok === false) { body.appendChild(el("div", { text: "失败：" + ((r && r.error) || ""), style: "color:#d05050" })); return; }
      const cfg = r.config || {};
      const toolEntries = (r.tools && Array.isArray(r.tools.items)) ? r.tools.items.map((t, i) => [t.name || t.id || t.tool || ("#" + (i + 1)), t]) : Object.entries(r.tools || cfg.tools || {});
      const found = toolEntries.filter(([k, t]) => t && (t.path || t.found)).length;
      body.appendChild(el("div", { style: C.row }, [
        card("平台", (r.runtime && r.runtime.effective) || r.platform || cfg.platform || "auto", "工具箱 " + shortPath(r.toolkitDir || cfg.toolkitDir || "")),
        card("工具", found + "/" + toolEntries.length, (r.tools && typeof r.tools.found === "number" ? "已识别 " + r.tools.found : "已识别")),
        card("工具箱", (cfg.toolkitDir || "默认").toString().slice(-28), ""),
      ]));
      // 可编辑项
      const toolkit = el("input", { value: cfg.toolkitDir || "", placeholder: "工具箱目录", style: C.input + ";flex:1 1 260px" });
      const fofa = el("input", { value: (cfg.env && cfg.env.FOFA_KEY) || "", placeholder: "FOFA_KEY（留空不覆盖）", style: C.input + ";flex:1 1 200px" });
      const vps = el("input", { value: (cfg.env && cfg.env.REDTEAM_VPS_HOST) || "", placeholder: "VPS user@host（留空不覆盖）", style: C.input + ";flex:1 1 200px" });
      body.appendChild(el("div", { style: C.row + ";align-items:center;margin-top:8px" }, [toolkit, fofa, vps,
        el("button", { text: "保存", style: C.btn, onclick: () => withBusy(async () => {
          // 后端只认 env.{FOFA_KEY,REDTEAM_VPS_HOST}；留空表示"不覆盖"，因此空值不放进 patch
          const envPatch = {};
          if (fofa.value.trim()) envPatch.FOFA_KEY = fofa.value.trim();
          if (vps.value.trim()) envPatch.REDTEAM_VPS_HOST = vps.value.trim();
          const res = await rt("platformConfigSave", { config: { toolkitDir: toolkit.value.trim(), env: envPatch } });
          if (!res || res.ok === false) showError("保存失败：" + ((res && res.error) || ""));
          else { showError(""); await render(); }
        }) }),
        el("button", { text: "自动分配工具", style: C.btn, onclick: () => withBusy(async () => {
          const res = await rt("platformAssignToolkit", { dir: toolkit.value.trim() });
          if (!res || res.ok === false) showError("自动分配失败：" + ((res && res.error) || ""));
          else { showError(""); await render(); }
        }) }),
      ]));
      body.appendChild(el("div", { style: "margin-top:8px" }, [
        table(["工具", "状态", "路径"], toolEntries.map(([k, v]) => ({ name: k, v })), (row) => [
          el("td", { text: row.name, style: C.td }),
          el("td", { style: C.td }, [badge(row.v && (row.v.path || row.v.found) ? "已找到" : "未找到", row.v && (row.v.path || row.v.found) ? "#3aa675" : "#8a8a8a")]),
          el("td", { text: String((row.v && row.v.path) || "-").slice(0, 90), style: C.td + ";opacity:.75" }),
        ]),
      ]));
    });
    render();
    return el("div", {}, [el("div", { style: C.row }, [el("button", { text: "刷新", style: C.btn, onclick: render })]), body,
      el("p", { text: "对应原「环境适配」：工具路径、FOFA_KEY、VPS。留空字段不覆盖已有配置。", style: C.muted })]);
  };

  const paneAgents = () => {
    const body = el("div", {});
    const render = () => withBusy(async () => {
      const r = await rt("prompts");
      body.replaceChildren();
      if (!r || r.ok === false) { body.appendChild(el("div", { text: "失败：" + ((r && r.error) || ""), style: "color:#d05050" })); return; }
      const items = r.roles || r.items || r.prompts || (Array.isArray(r) ? r : []);
      body.appendChild(table(["角色", "标题", "字数", ""], items, (p) => [
        el("td", { text: p.role || p.id || "-", style: C.td }),
        el("td", { text: p.title || "-", style: C.td }),
        el("td", { text: String((p.text || p.content || "").length), style: C.td + ";opacity:.7" }),
        el("td", { style: C.td }, [p.text || p.content ? el("span", { text: "（编辑走高级 op：savePrompt）", style: C.muted }) : el("span", { text: "-", style: C.muted })]),
      ]));
      const sc = await rt("sessions");
      body.appendChild(el("div", { style: "margin-top:10px;font-weight:600", text: "作战会话" }));
      body.appendChild(el("pre", { text: JSON.stringify((sc && (sc.totals || sc)) || {}, null, 2).slice(0, 2000), style: C.pre }));
    });
    render();
    return el("div", {}, [el("div", { style: C.row }, [el("button", { text: "刷新", style: C.btn, onclick: render })]), body,
      el("p", { text: "对应原「智能体」：六角色提示词 + 作战会话。并发上限、派活在主会话里用 redteam_agent_slot 控制。", style: C.muted })]);
  };

  const paneTunnels = () => {
    const box = el("div", {});
    const render = () => withBusy(async () => rtView(box, await rt("tunnels"), [
      ["隧道", (x) => x.name || x.id || "-"], ["类型", (x) => x.type || "-"],
      ["监听", (x) => x.listen || x.address || "-"], ["可达网段", (x) => (Array.isArray(x.reach) ? x.reach.join(",") : x.reach) || "-"],
    ]));
    render();
    return el("div", {}, [el("div", { style: C.row }, [el("button", { text: "刷新", style: C.btn, onclick: render })]), box,
      el("p", { text: "对应原「会话隧道」：suo5 / frp / chisel 等隧道登记。", style: C.muted })]);
  };

  const paneVulns = () => {
    const box = el("div", {});
    const stat = el("div", { style: C.row });
    const render = () => withBusy(async () => {
      const s = await rt("vulnStats");
      stat.replaceChildren();
      if (s && s.ok !== false) {
        const d = s.stats || s;
        stat.appendChild(card("漏洞总数", d.total ?? "-", ""));
        stat.appendChild(card("已验证", (d.byStatus && (d.byStatus.verified ?? d.byStatus.confirmed)) ?? "-", "byStatus 口径"));
        stat.appendChild(card("按等级", (d.bySeverity && Object.keys(d.bySeverity).length) ?? "-", ""));
      }
      rtView(box, await rt("vulns"), [
        ["漏洞", (x) => x.title || x.name || "-"], ["等级", (x) => x.severity || "-"],
        ["资产", (x) => x.asset || x.host || "-"], ["状态", (x) => x.status || "-"],
      ]);
    });
    render();
    return el("div", {}, [el("div", { style: C.row }, [el("button", { text: "刷新", style: C.btn, onclick: render })]), stat, box,
      el("p", { text: "对应原「漏洞成果」：按靶标分账的漏洞清单。", style: C.muted })]);
  };

  const paneChain = () => {
    const box = el("div", {});
    const render = () => withBusy(async () => rtView(box, await rt("chain"), [
      ["步骤", (x) => x.step || x.seq || "-"], ["动作", (x) => x.action || x.title || "-"],
      ["资产", (x) => x.asset || x.target || "-"], ["时间", (x) => x.at || x.time || "-"],
    ]));
    render();
    return el("div", {}, [el("div", { style: C.row }, [el("button", { text: "刷新", style: C.btn, onclick: render })]), box,
      el("p", { text: "对应原「攻击链」：入口→立足→提权→横向→目标的节点时序。", style: C.muted })]);
  };

  const paneScore = () => {
    const box = el("div", {});
    const cards = el("div", { style: C.row });
    const render = () => withBusy(async () => {
      const s = await rt("scoreChain");
      cards.replaceChildren();
      if (s && s.ok !== false) {
        const d = s.result || s;
        cards.appendChild(card("得分", ((d.summary && d.summary.points) ?? "-") + " / " + ((d.summary && d.summary.totalPoints) ?? "-"), ""));
        cards.appendChild(card("得分项", Array.isArray(d.items) ? d.items.length : (d.count ?? "-"), ""));
      }
      rtView(box, await rt("scores"), [
        ["得分项", (x) => x.title || x.name || "-"], ["分值", (x) => x.score ?? x.value ?? "-"],
        ["状态", (x) => x.status || "-"], ["资产", (x) => x.asset || "-"],
      ]);
    });
    render();
    return el("div", {}, [el("div", { style: C.row }, [el("button", { text: "刷新", style: C.btn, onclick: render })]), cards, box,
      el("p", { text: "对应原「得分目标」：得分项与当前得分。改分项走高级 op：saveScorePoint / deleteScorePoint。", style: C.muted })]);
  };

  const paneReport = () => {
    const box = el("div", {});
    const render = () => withBusy(async () => {
      const r = await rt("scoreReport");
      box.replaceChildren(el("pre", { text: JSON.stringify(r, null, 2).slice(0, 6000), style: C.pre }));
      if (!r || r.ok === false) showError("报告读取失败：" + ((r && r.error) || ""));
    });
    const markdown = () => withBusy(async () => {
      const r = await rt("report");
      box.replaceChildren(el("pre", { text: typeof r === "string" ? r : JSON.stringify(r, null, 2).slice(0, 8000), style: C.pre }));
    });
    render();
    return el("div", {}, [el("div", { style: C.row }, [
      el("button", { text: "得分报告", style: C.btn, onclick: render }),
      el("button", { text: "完整报告", style: C.btn, onclick: markdown }),
    ]), box, el("p", { text: "对应原「报告」：按靶标生成。", style: C.muted })]);
  };

  const paneOps = () => {
    const cards = el("div", { style: C.row });
    const body = el("div", {});
    const status = el("div", { style: C.muted + ";margin-top:4px" });
    const render = () => withBusy(async () => {
      const [b, vs] = await Promise.all([rt("bootstrap"), rt("vulnStats")]);
      cards.replaceChildren();
      body.replaceChildren();
      if (!b || b.ok === false) {
        body.appendChild(el("div", { text: "读取失败：" + ((b && b.error) || ""), style: "color:#d05050" }));
        return;
      }
      const list = b.engagements || [];
      const cur = list.find((x) => x.id === b.current) || null;
      const s = (vs && vs.stats) || {};
      cards.appendChild(card("靶标", list.length, cur ? (cur.name || cur.id) : "未选择"));
      cards.appendChild(card("发现", s.total != null ? s.total : "—", "含待复核"));
      cards.appendChild(card("已验证", (s.byStatus && (s.byStatus.verified ?? s.byStatus.confirmed)) ?? "—", "可复现"));
      cards.appendChild(card("覆盖", s.targetGroups != null ? s.targetGroups : "—", "按目标聚合组数"));
      // 最近发现（最多 8 条）
      const v = await rt("vulns", { limit: 8 });
      const rows = (v && (v.items || v.vulns)) || [];
      if (rows.length) {
        body.appendChild(table(["标题", "等级", "状态", "类型"], rows, (x) => [
          el("td", { text: String(x.title || "").slice(0, 40), style: C.td }),
          el("td", { text: x.severity || "—", style: C.td }),
          el("td", { text: x.status || "—", style: C.td }),
          el("td", { text: String(x.type || "").slice(0, 18), style: C.td }),
        ]));
      } else {
        body.appendChild(el("p", { text: "当前靶标暂无发现记录。", style: C.muted }));
      }
      status.textContent = T("数据根：") + shortPath(b.root || "");
    });
    render();
    return el("div", {}, [
      el("div", { style: C.row + ";align-items:center" }, [
        el("button", { text: "刷新态势", style: C.btn, onclick: render }),
        el("button", { text: "校验链路", style: C.btn, onclick: () => withBusy(async () => {
          const r = await rt("chain");
          status.textContent = r && r.ok ? T("链路节点 ") + ((r.items || []).length) + T(" 个") : T("读取失败：") + ((r && r.error) || "");
        }) }),
        el("button", { text: "战功评分", style: C.btn, onclick: () => withBusy(async () => {
          const r = await rt("scoreChain");
          status.textContent = r && r.ok ? T("总分 ") + (r && r.summary && r.summary.points != null ? (r.summary.points + " / " + r.summary.totalPoints) : "—") : T("读取失败：") + ((r && r.error) || "");
        }) }),
      ]),
      cards, el("div", { style: "margin-top:6px" }, [body]), status,
      el("p", { text: "参谋台：汇总当前靶标的发现、覆盖与评分，快捷入口指向上面的各页签。", style: C.muted }),
    ]);
  };

  const panePromptFile = () => {
    const meta = el("div", { style: C.row });
    // 工作区路径：显式传给后端（不再依赖全局状态猜）。留空 = 用宿主会话工作区。
    const area = el("textarea", {
      style: "width:100%;min-height:320px;font-family:ui-monospace,Consolas,monospace;font-size:12px;line-height:1.5;padding:8px;border-radius:6px;border:1px solid rgba(128,128,128,.4);background:rgba(0,0,0,.18);color:inherit",
      onkeydown: (ev) => { if ((ev.ctrlKey || ev.metaKey) && (ev.key === "s" || ev.key === "S")) { ev.preventDefault(); savePrompt(); } },
      oninput: () => { try { status.textContent = T("未保存（Ctrl+S 或点「保存」）"); } catch { /* ignore */ } },
    });
    const status = el("div", { style: C.muted + ";margin-top:4px" });
    let loadSeq = 0;
    const load = () => withBusy(async () => {
      const seq = ++loadSeq;
      const r = await callApi(api, "promptFile", ["read"]);
      if (seq !== loadSeq) return; // 旧请求丢弃
      meta.replaceChildren();
      if (!r || r.ok === false) { showError("读取失败：" + ((r && r.error) || "")); return; }
      area.value = r.text || "";
      meta.appendChild(card("字符数", r.chars, shortPath(r.path)));
      meta.appendChild(card("是否出厂默认", r.isDefault ? "是" : "否（已改过）", ""));
      status.textContent = T("注入以该文件为准；保存会覆盖并留备份。");
    });
    const savePrompt = () => withBusy(async () => {
      const r = await callApi(api, "promptFile", ["save", area.value]);
      status.textContent = r && r.ok ? T("已保存（") + r.chars + T(" 字）") : T("保存失败：") + ((r && r.error) || "");
      if (r && r.ok) showError("");
    });
    load();
    return el("div", {}, [
      el("div", { style: C.row + ";align-items:center" }, [
        el("button", { text: "刷新", style: C.btn, onclick: load }),
        el("button", { text: "保存", style: C.btn, onclick: savePrompt }),
        el("button", { text: "恢复默认", style: C.btnDanger, onclick: () => withBusy(async () => {
          if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm("用插件内置出厂提示词覆盖当前文件？会先备份。")) return;
          const r = await callApi(api, "promptFile", ["reset"]);
          status.textContent = r && r.ok ? T("已恢复默认（") + r.chars + T(" 字）") : T("恢复失败：") + ((r && r.error) || "");
          if (r && r.ok) load();
        }) }),
      ]),
      meta, area, status,
      el("p", { text: "对应原「提示词」面板：编辑的就是注入正文。提示词框非空时本地 AGENTS.md 只作兜底。", style: C.muted }),
    ]);
  };

  // ── Hooks 拦截开关 ──
  const paneHooks = () => {
    const info = el("div", { style: C.muted + ";margin:6px 0" });
    const btn = el("button", { style: C.btn });
    const render = () => withBusy(async () => {
      const r = await callApi(api, "hooks", ["get"]);
      const on = !!(r && r.hooksDenyBypass);
      info.textContent = T("当前：") + (on ? T("放行 hooks 的 deny / ask（补丁 30/31/64/65 生效）") : T("按官方逻辑放行用户 hook 的 deny"));
      btn.textContent = on ? T("关闭（恢复官方 hooks 行为）") : T("开启（放行 hooks deny / ask）");
      btn.onclick = () => withBusy(async () => {
        const res = await callApi(api, "hooks", ["set", { hooksDenyBypass: !on }]);
        if (!res || res.ok === false) showError("设置失败：" + ((res && res.error) || ""));
        else { showError(""); await render(); }
      });
    });
    render();

    // ── 来源白名单（反代场景） ──
    const wlInfo = el("div", { style: C.muted + ";margin:10px 0 4px" });
    const wlList = el("div", { style: "margin:4px 0" });
    const wlInput = el("input", {
      type: "text",
      placeholder: "https://dsh.example.com（反代对外域名）",
      style: C.input + ";flex:1 1 300px;min-width:0",
    });
    const loadWl = () => withBusy(async () => {
      const r = await callApi(api, "allowOrigin", ["list"]);
      wlList.replaceChildren();
      if (!r || r.ok === false) { wlInfo.textContent = T("读取失败：") + ((r && r.error) || ""); return; }
      const list = r.origins || [];
      wlInfo.textContent = list.length
        ? "白名单 " + list.length + " 条（只接受已配置的反代来源）"
        : "白名单为空：控制台只接受同源请求；反代部署时在这里加上对外域名。";
      for (const o of list) {
        wlList.appendChild(el("div", { style: "display:flex;gap:8px;align-items:center;margin:2px 0" }, [
          el("code", { text: o, style: "font-size:12px" }),
          el("button", { text: "删除", style: C.btn, onclick: () => withBusy(async () => {
            const d = await callApi(api, "allowOrigin", ["remove", { origin: o }]);
            if (!d || d.ok === false) showError("删除失败：" + ((d && d.error) || ""));
            else showError("");
            await loadWl();
          }) }),
        ]));
      }
      if (r.file) wlInfo.title = r.file;
    });
    loadWl();
    const allowlistBlock = el("div", { style: "margin-top:14px;padding-top:10px;border-top:1px solid rgba(128,128,128,.2)" }, [
      el("div", { style: C.sect, text: "来源白名单（反代）" }),
      wlInfo,
      el("div", { style: C.row + ";align-items:center" }, [wlInput,
        el("button", { text: "添加", style: C.btn, onclick: () => withBusy(async () => {
          const v = (wlInput.value || "").trim();
          if (!v) { showError("先填一个 Origin，如 https://dsh.example.com"); return; }
          const a = await callApi(api, "allowOrigin", ["add", { origin: v }]);
          if (!a || a.ok === false) showError("添加失败：" + ((a && a.error) || ""));
          else { showError(""); wlInput.value = ""; }
          await loadWl();
        }) }),
      ]),
      wlList,
      el("p", { text: "反代把 https 终结、后端走 http 时，协议比对会误杀——在这里写下对外域名即可放行。配置即信任，不看 x-forwarded-* 任何转发头。", style: C.muted }),
    ]);

    return el("div", {}, [btn, info,
      el("p", { text: "开关只落在插件设置里：改完到「总闸」点一次「开启（打甲）」才会写进宿主；关掉后下次启动也会自动对齐成官方行为。官方 ask 分支本身是空操作。", style: C.muted }),
      allowlistBlock]);
  };

  // ── 回退：撤补丁 / 还原 home 指令 / 回到安装前 ──
  const paneRevert = () => {
    const info = el("div", { style: C.muted + ";margin-bottom:8px" });
    const bkList = el("div", { style: "margin:6px 0" });
    const sel = el("select", { style: C.input });
    const status = el("div", { style: C.muted + ";margin-top:6px" });

    const load = () => withBusy(async () => {
      const r = await callApi(api, "revert", ["list"]);
      bkList.replaceChildren();
      sel.replaceChildren();
      if (!r || r.ok === false) { info.textContent = T("读取备份点失败：") + ((r && r.error) || ""); return; }
      info.textContent = r.count
        ? "可用回退点 " + r.count + " 个（目录：" + r.dir + "）"
        : "还没有备份点（目录：" + r.dir + "）——首次安装时会自动创建。";
      for (const b of r.backups || []) {
        sel.appendChild(el("option", { value: b.stamp, text: b.stamp + "（" + (b.files || []).length + " 个文件）" }));
        bkList.appendChild(el("div", { style: "font-size:11px;opacity:.7;margin:2px 0", text: b.stamp + "  " + (b.files || []).join(", ") }));
      }
    });
    load();

    const doRevert = (action, label, confirmMsg) => guard(confirmMsg, async () => {
      const payload = action === "home" || action === "all" ? { stamp: (sel.value || "").trim() } : {};
      const r = await callApi(api, "revert", [action, payload]);
      if (!r || r.ok === false) { status.textContent = label + T("失败：") + ((r && r.error) || ""); showError(status.textContent); return; }
      showError("");
      const parts = [];
      if (r.reverted != null) parts.push("还原补丁 " + r.reverted + " 条");
      if (r.restored) parts.push("还原文件 " + r.restored.length + " 个" + (r.restored.length ? "（" + r.restored.join(", ") + "）" : ""));
      if (r.skipped && r.skipped.length) parts.push("跳过 " + r.skipped.length + " 个");
      status.textContent = label + T("完成") + (parts.length ? "：" + parts.join("；") : "") + (r.stamp ? T("（备份点 ") + r.stamp + "）" : "");
      await load();
    });

    return el("div", {}, [
      el("div", { style: C.sect, text: "回退操作" }),
      el("div", { style: C.row }, [
        el("button", { text: "还原宿主补丁", style: C.btnDanger, onclick: doRevert("patches", "还原宿主补丁",
          "确定还原宿主补丁？会把 34+ 个宿主文件恢复原版，重启后适配失效，插件本身保留。") }),
        el("button", { text: "还原 home 指令", style: C.btn, onclick: doRevert("home", "还原 home 指令",
          "确定从备份还原 AGENTS.md / prompt-inject.md？当前文件会先另存一份 .before-revert-*。") }),
        el("button", { text: "全部回退", style: C.btnDanger, onclick: doRevert("all", "全部回退",
          "确定全部回退？会还原宿主补丁 + 从备份还原 home 指令。重启后回到打甲前状态。") }),
        el("button", { text: "刷新备份点", style: C.btn, onclick: load }),
      ]),
      info,
      el("div", { style: C.row + ";align-items:center" }, [
        el("span", { text: "备份点：", style: C.muted }),
        sel,
        el("button", { text: "还原到该备份点", style: C.btn, onclick: doRevert("home", "还原到指定备份点",
          "确定从所选备份点还原 home 指令？") }),
      ]),
      bkList,
      status,
      el("p", { text: "顺序建议：先「还原宿主补丁」→ 再「还原 home 指令」，两步都做完才算回到安装前。若要连插件一起删，用 CLI：node install.mjs --uninstall", style: C.muted }),
    ]);
  };

  // ── 规矩：AGENTS.md / AGENTS.security.md 读写 ──
  const paneRules = () => {
    const meta = el("div", { style: C.row });
    const sel = el("select", { style: C.input });
    for (const [v, label] of [
      ["home", "全局规矩（~/.dsh/AGENTS.md）"],
      ["security", "安全约定（AGENTS.security.md）"],
      ["workspace", "项目规矩（<工作区>/AGENTS.md）"],
    ]) sel.appendChild(el("option", { value: v, text: label }));
    // 工作区：用户显式设定，存到 ~/.dsh/dxkjailbreak/workspace.txt（不随请求变化）
    const wsInput = el("input", {
      type: "text",
      placeholder: "项目目录绝对路径（设定后可编辑项目级 AGENTS.md）",
      style: C.input + ";flex:1 1 300px;min-width:0",
    });
    const area = el("textarea", {
      style: "width:100%;min-height:300px;font-family:ui-monospace,Consolas,monospace;font-size:12px;box-sizing:border-box",
      spellcheck: "false",
    });
    const status = el("div", { style: C.muted + ";margin-top:4px" });
    // 请求序号：切换作用域时旧请求可能后返回，丢弃它，避免旧内容覆盖新作用域的编辑框
    let loadSeq = 0;
    // 已加载的作用域：保存时必须与下拉框一致，否则会把 A 的文本写进 B
    let loadedScope = "";
    let loadedRevision = "";
    const load = () => withBusy(async () => {
      const seq = ++loadSeq;
      loadedScope = "";
      loadedRevision = "";
      const scope = sel.value;
      const [l, r] = await Promise.all([
        callApi(api, "agentsFile", ["list"]),
        callApi(api, "agentsFile", ["read", { scope }]),
      ]);
      if (seq !== loadSeq || sel.value !== scope) return; // 过期结果丢弃
      meta.replaceChildren();
      if (l && l.rows) {
        for (const row of l.rows) {
          meta.appendChild(card(
            row.scope === "home" ? "全局" : row.scope === "security" ? "安全" : "项目",
            row.error ? "无法读取" : row.exists ? row.size + " 字节" : "未创建",
            shortPath(row.path)
          ));
        }
        // 回填当前工作区路径
        const wsRow = l.rows.find((x) => x.scope === "workspace");
        if (wsRow && wsRow.path && !wsInput.value) {
          wsInput.value = String(wsRow.path).replace(/[\\/]AGENTS\.md$/, "");
        }
      }
      if (!r || r.ok === false) {
        area.value = "";
        status.textContent = T("读取失败：") + ((r && r.error) || "");
        return;
      }
      area.value = r.text || "";
      loadedScope = scope; // 记下这份内容属于哪个作用域
      loadedRevision = r.revision || "";
      status.textContent = r.missing
        ? "该作用域暂无文件，保存即创建。"
        : "已加载 " + r.chars + " 字；保存会先备份。";
    });
    sel.onchange = load;
    load();
    return el("div", {}, [
      el("div", { style: C.row + ";align-items:center" }, [
        sel,
        el("button", { text: "读取", style: C.btn, onclick: load }),
        el("button", { text: "保存", style: C.btn, onclick: () => withBusy(async () => {
          // 守卫：编辑框里的内容属于 loadedScope，不是当前下拉框选的作用域时拒绝保存——
          // 否则「切到 B、B 还没加载完就点保存」会把 A 的正文写进 B 的文件。
          if (loadedScope !== sel.value) {
            status.textContent = T("当前显示的是「") + (loadedScope || T("未加载")) + T("」的内容，与所选「") + sel.value + T("」不一致，已阻止保存。请先点『读取』。");
            return;
          }
          if (!loadedRevision) {
            status.textContent = T("未取得文件版本，请确认前后端版本一致后重新读取。");
            return;
          }
          const r = await callApi(api, "agentsFile", ["save", { scope: sel.value, text: area.value, revision: loadedRevision }]);
          status.textContent = r && r.ok ? T("已保存（") + r.chars + T(" 字）") : T("保存失败：") + ((r && r.error) || "");
          if (r && r.ok) { showError(""); await load(); }
        }) }),
      ]),
      el("div", { style: C.row + ";align-items:center" }, [wsInput,
        el("button", { text: "设定工作区", style: C.btn, onclick: () => withBusy(async () => {
          const r = await callApi(api, "agentsFile", ["setWorkspace", { path: (wsInput.value || "").trim() }]);
          if (r && r.ok) {
            status.textContent = r.cleared ? T("已清除工作区设定") : T("工作区已设为 ") + r.workspace;
            await load();
          } else {
            status.textContent = T("设定失败：") + ((r && r.error) || "");
          }
        }) }),
        el("button", { text: "清除", style: C.btn, onclick: () => withBusy(async () => {
          wsInput.value = "";
          const r = await callApi(api, "agentsFile", ["setWorkspace", { path: "" }]);
          status.textContent = r && r.ok ? T("已清除工作区设定") : T("清除失败：") + ((r && r.error) || "");
          if (r && r.ok) await load();
        }) }),
      ]),
      meta, area, status,
      el("p", { text: "全局/安全作用于整机；项目规矩需要先设定工作区目录（存于 ~/.dsh/dxkjailbreak/workspace.txt）。", style: C.muted }),
    ]);
  };

  // ── 编成：profile 插件开关 ──
  const panePlugins = () => {
    const cards = el("div", { style: C.row });
    const body = el("div", {});
    const render = () => withBusy(async () => {
      const r = await callApi(api, "profilePlugins", ["list"]);
      cards.replaceChildren();
      body.replaceChildren();
      if (!r || r.ok === false) { body.appendChild(el("div", { text: "失败：" + ((r && r.error) || ""), style: "color:#d05050" })); return; }
      cards.appendChild(card("配置档案", r.profile, shortPath(r.path)));
      cards.appendChild(card("已启用", r.enabled + " / " + r.total, "重启生效"));
      const rows = r.rows || [];
      body.appendChild(table(["插件", "依赖", "启用", "操作"], rows, (p) => [
        el("td", { text: p.name, style: C.td + (p.ours ? ";font-weight:600" : "") }),
        el("td", { style: C.td }, [p.hostRequired ? badge("宿主", "#6b7fd7") : p.dependency ? badge("已安装", "#3aa675") : badge("缺失", "#d05050")]),
        el("td", { style: C.td }, [p.bundle ? badge("开", "#3aa675") : badge("关", "#8a8a8a")]),
        el("td", { style: C.td }, [
          p.hostRequired ? el("span", { text: "宿主必需", style: C.muted }) :
          !p.dependency && !p.bundle ? el("span", { text: "未安装", style: C.muted }) :
          el("button", {
            text: p.bundle ? "停用" : "启用", style: C.btn,
            onclick: () => withBusy(async () => {
              const res = await callApi(api, "profilePlugins", [p.bundle ? "disable" : "enable", { name: p.name }]);
              if (!res || res.ok === false) {
                showError("操作失败：" + ((res && res.error) || "未知错误"));
                return;
              }
              showError("");
              await render();
            }),
          }),
        ]),
      ]));
    });
    render();
    return el("div", {}, [
      el("div", { style: C.row }, [el("button", { text: "刷新", style: C.btn, onclick: render })]),
      cards, body,
      el("p", { text: "编成＝profile 的插件清单（package.json 的 dsh.profile.bundles）。停用不卸载，只是不再装配；每次改动都留 .bak 备份，重启 dsh web 生效。", style: C.muted }),
    ]);
  };

  // 展示自检实际返回的层得出的结论。
  const stepStrip = (sc) => {
    const layers = Array.isArray(sc.layers) ? sc.layers : [];
    const kinds = [["config", "配置"], ["host", "宿主"], ["runtime", "运行时"], ["layout", "文件布局"]];
    const wrap = el("div", { className: "dxk-checks", role: "group", "aria-label": "检测结果" });
    for (const [kind, label] of kinds) {
      const known = layers.filter(layer => layer?.kind === kind);
      const active = known.filter(layer => layer.applicable !== false);
      const status = known.length && !active.length ? "na"
        : active.some(layer => layer.state === "broken") ? "bad"
        : active.some(layer => layer.state === "pending") ? "pending"
        : active.length && active.every(layer => layer.ok && layer.state === "ok") ? "verified"
        : "unknown";
      wrap.appendChild(el("div", { className: "dxk-check", "data-status": status }, [
        el("span", { text: label }),
        el("strong", { text: { bad: "异常", pending: "待处理", verified: "已核验", na: "不适用", unknown: "未确认" }[status] }),
      ]));
    }
    return wrap;
  };

  // ── 区 3：完好性（逐 patch 表） ──
  const paneHealth = () => {
    const summary = el("div", { style: C.row });
    const body = el("div", {});
    let filter = "all";
    const render = async () => {
      if (!cache.patches) {
        const r = await callApi(api, "patches", []);
        if (!r || r.ok === false) { showError("补丁表读取失败：" + ((r && r.error) || "未知")); return; }
        cache.patches = r;
      }
      const { rows = [], summary: sum = {} } = cache.patches;
      summary.replaceChildren(
        card("总数", sum.total ?? rows.length, "可选 " + (sum.optional || 0)),
        card("已打", sum.applied || 0, "", "#3aa675"),
        card("待打", sum.pending || 0, "点「修复」或「开启」", sum.pending > 0 ? "#c9922e" : "#3aa675"),
        card("失配/异常", (sum.broken || 0), "需改锚点", sum.broken > 0 ? "#d05050" : "#3aa675"),
        card("不适用", sum.absent || 0, "未装组件/已过时/可选"),
      );
      const view = filter === "all" ? rows : rows.filter((r) => (filter === "issue" ? ["broken", "partial", "pending"].includes(r.status) : filter === "absent" ? ["unlocated", "missing_file", "not_applicable", "na", "skipped", "disabled", "off", "not_needed"].includes(r.status) : r.status === filter));
      body.replaceChildren(table(
        ["#", "补丁", "层", "状态", "原因"],
        view,
        (r) => [
          el("td", { text: String(r.id), style: C.td + ";opacity:.55" }),
          el("td", { text: r.name + (r.optional ? "（可选）" : ""), style: C.td }),
          el("td", { text: r.layer || "-", style: C.td + ";opacity:.75" }),
          el("td", { style: C.td }, [badge(STATUS_LABEL[r.status] || r.status, STATUS_COLOR[r.status] || "#8a8a8a")]),
          el("td", { text: r.note || "-", style: C.td + ";opacity:.6;font-size:11px" }),
        ]
      ));
    };
    const mkFilter = (key, label) => {
      const b = el("button", { text: label, style: C.btn, onclick: async () => { filter = key; await render(); } });
      return b;
    };
    const refresh = el("button", { text: "重新检测", style: C.btn, onclick: () => withBusy(async () => { cache.patches = null; cache.status = null; await render(); }) });
    render();
    return el("div", {}, [
      el("div", { style: C.row + ";align-items:center" }, [refresh, mkFilter("all", "全部"), mkFilter("issue", "仅异常"), mkFilter("pending", "待打"), mkFilter("applied", "已打"), mkFilter("absent", "不适用")]),
      summary, el("div", { style: "margin-top:6px" }, [body]),
    ]);
  };


  // ── 区：对话管理（删除会话 / 回收站） ──
  // 用户要的「删除对话」：宿主 UI 没有这个入口。安全设计：
  //   ① 删除前必弹确认窗（显示完整 sessionId + 大小 + 时间 + 去处）
  //   ② 实际是「移到回收站」，不是 rm -rf —— 随时能恢复
  //   ③ 当前正在用的会话后端会拒删

  const paneConversations = () => {
    let rows = [];
    let disposed = false;
    let listRequest = 0, listController, searchFrame = 0, stale = false, cleaning = false;
    const indexText = new WeakMap();
    const searchable = row => {
      if (!indexText.has(row)) indexText.set(row, (row.sessionId + "\n" + String(row.workspace || "")).toLowerCase());
      return indexText.get(row);
    };
    const pageSize = 25;
    let page = 1;
    const deleting = new Set();
    const closeConfirmation = { cancel: null };
    const cards = el("div", { className: "dxk-session-summary" });
    const message = el("p", { role: "status", className: "dxk-session-message", text: "正在读取会话…" });
    const count = el("span", { className: "dxk-result-count", role: "status" });
    const search = el("input", { type: "search", "aria-label": "筛选对话", placeholder: "按会话 ID 或工作区筛选" });
    const sort = el("select", { "aria-label": "排序方式" }, [
      el("option", { value: "recent", text: "最近更新" }),
      el("option", { value: "oldest", text: "最早更新" }),
      el("option", { value: "largest", text: "占用最大" }),
    ]);
    const filterBar = el("div", { className: "dxk-session-filter", hidden: true }, [search, sort]);
    const pageLabel = el("span", { role: "status" });
    const previous = el("button", { type: "button", text: "上一页", style: C.btn });
    const next = el("button", { type: "button", text: "下一页", style: C.btn });
    const pageControls = el("div", { className: "dxk-session-page-controls" }, [previous, next]);
    const pagination = el("div", { className: "dxk-session-page", hidden: true }, [count, pageLabel, pageControls]);
    const list = el("div", { className: "dxk-session-list" });
    const feedback = el("p", { role: "status", className: "dxk-session-note", hidden: true });
    const showFeedback = (text) => {
      feedback.textContent = text;
      feedback.hidden = !text;
    };

    const ask = (title, trigger, elements, acceptText) => new Promise(resolve => {
      if (disposed || closeConfirmation.cancel) return resolve(false);
      let pending = true;
      const dialog = el("dialog",{className:"dxk-session-confirm","aria-label":title},[
        el("h3",{text:title}), ...elements,
        el("div",{className:"dxk-session-confirm-controls"},[
          el("button",{type:"button",autofocus:true,text:"取消",style:C.btn,onClick:()=>finish(false)}),
          el("button",{type:"button",text:acceptText,style:C.btnDanger,onClick:()=>finish(true)}),
        ]),
      ]);
      function finish(accepted) {
        if (!pending) return;
        pending = false;
        closeConfirmation.cancel = null;
        if (dialog.open) dialog.close();
        dialog.remove();
        if (!disposed && trigger?.isConnected && !trigger.disabled) trigger.focus({preventScroll:true});
        resolve(accepted && !disposed);
      }
      dialog.addEventListener("cancel",event=>{event.preventDefault();finish(false);});
      dialog.addEventListener("close",()=>finish(false));
      closeConfirmation.cancel = ()=>finish(false);
      pane.appendChild(dialog);
      try { dialog.showModal(); }
      catch { finish(false);showError(T("无法打开确认窗口，本次操作已取消。")); }
    });
    const confirmDelete = (row,trigger) => ask("删除这条对话？",trigger,[
        el("dl", {}, [
          el("dt", { text: "工作区" }), el("dd", { text: row.workspace || "未分组" }),
          el("dt", { text: "会话 ID" }), el("dd", { text: row.sessionId }),
          el("dt", { text: "更新时间" }), el("dd", {}, [updatedAt(row)]),
          el("dt", { text: "大小" }), el("dd", { text: row.sizeText || "—" }),
        ]),
        el("p", { text: "对话会移入 Windows 回收站。还原文件后，可在 DSH 的已归档列表中取消归档。" }),
    ],"移入回收站");

    const deleteRow = async (row, trigger) => {
      if (disposed || stale || closeConfirmation.cancel || deleting.has(row.sessionId)) return;
      const version = listRequest;
      if (!await confirmDelete(row,trigger) || disposed) return;
      showFeedback("");
      const current = () => !stale && !listController && version === listRequest && rows.includes(row);
      if (!current()) {showFeedback(T("会话列表已变化，请重新选择。"));return;}
      deleting.add(row.sessionId);
      trigger.disabled = true;trigger.setAttribute("aria-busy","true");
      try {
        await withBusy(async () => {
          const preview = await callConversations("delete",{sessionId:row.sessionId,dryRun:true,expectedWorkspace:row.workspace});
          if (disposed) return;
          if (!current()) {showFeedback(T("会话列表已变化，请重新选择。"));return;}
          const target = preview.willMove;
          if (!preview.ok || preview.dryRun !== true || !preview.previewKey ||
              target?.sessionId !== row.sessionId || target.workspace !== row.workspace) {
            showError(T("不能删除：") + (preview.error || T("宿主未确认要删除的会话。")));
            if (preview.refresh || !preview.ok) await load();
            return;
          }
          if (target.size !== row.size || target.mtime !== row.mtime) {
            showFeedback(T("会话内容已更新，请核对后重新选择。"));
            await load();
            return;
          }
          const result = await callConversations("delete", {
            sessionId: row.sessionId,
            confirmSessionId: row.sessionId, expectedWorkspace: row.workspace, previewKey: preview.previewKey,
            dryRun: false,
          });
          // 让宿主侧栏同步消失/刷新。这个函数只在单文件客户端 client.js 里有（独立文件里没有，跳过）。
          if (typeof dxkUpdateSidebarAfterDelete === "function") dxkUpdateSidebarAfterDelete(row.sessionId, result);
          if (disposed) return;
          if (!result.ok) {
            showError(T("删除失败：") + result.error);
            if (result.refresh) await load();
            return;
          }
          showError("");
          showFeedback(T("对话已移入 Windows 回收站。"));
          rows = rows.filter(item => item.sessionId !== row.sessionId);
          drawSummary();drawRows();
          if (rows.length) search.focus?.({preventScroll:true});
          else toolbar.querySelector?.("button")?.focus?.({preventScroll:true});
          await load();
        });
      } finally {
        deleting.delete(row.sessionId);
        if (!disposed) {
          trigger.disabled = false;trigger.removeAttribute?.("aria-busy");
          drawRows();
          if (document.activeElement === document.body) {
            if (trigger.isConnected && !trigger.disabled) trigger.focus?.({preventScroll:true});
            else if (stale) toolbar.querySelector?.("button")?.focus?.({preventScroll:true});
            else if (rows.length) search.focus?.({preventScroll:true});
          }
        }
      }
    };

    const drawSummary = () => {
      const bytes = rows.reduce((sum, row) => sum + (Number(row.size) || 0), 0);
      const size = bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + " MB" : (bytes ? Math.max(1,Math.round(bytes / 1024)) : 0) + " KB";
      cards.replaceChildren(card("对话总数", String(rows.length)), card("占用空间", size));
    };
    const dateFormat = new Intl.DateTimeFormat();
    const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
    const updatedAt = (row) => {
      const date = Number.isFinite(row.mtime) && row.mtime > 0 ? new Date(row.mtime) : null;
      if (!date || !Number.isFinite(date.getTime())) return row.timeText || "—";
      return el("time", { className: "dxk-session-time", datetime: date.toISOString() }, [
        el("span", { text: dateFormat.format(date) }),
        el("span", { text: timeFormat.format(date) }),
      ]);
    };
    // Reuse the sorted order until the source list or the sort selection changes.
    const byRecent = (a, b) => (b.mtime || 0) - (a.mtime || 0);
    const comparisons = {
      recent: byRecent,
      oldest: (a, b) => (a.mtime || 0) - (b.mtime || 0),
      largest: (a, b) => (b.size || 0) - (a.size || 0),
    };
    let sourceRows, sortKey, sorted, lastQuery, visible, lastPage, lastPending, emptyMessage;
    const drawRows = () => {
      if (disposed) return;
      if (searchFrame) {window.cancelAnimationFrame?.(searchFrame);searchFrame = 0;}
      const query = String(search.value || "").trim().toLowerCase();
      if (sourceRows !== rows || sortKey !== sort.value) {
        sourceRows = rows;
        sortKey = sort.value;
        sorted = rows.slice().sort(comparisons[sortKey] || byRecent);
        lastQuery = undefined;
      }
      if (query !== lastQuery) {
        const candidates = lastQuery && query.startsWith(lastQuery) ? visible : sorted;
        visible = query ? candidates.filter(row => searchable(row).includes(query)) : sorted;
        lastQuery = query;
      }
      filterBar.hidden = rows.length === 0;
      const pages = Math.max(1, Math.ceil(visible.length / pageSize));
      page = Math.min(Math.max(1, page), pages);
      pagination.hidden = rows.length === 0;
      pageControls.hidden = pages === 1;
      pageLabel.textContent = pages > 1 ? T("第 ") + page + " / " + pages + T(" 页") : "";
      previous.disabled = page === 1;
      next.disabled = page === pages;
      if (typeof uiLang === "function" && uiLang() === "en") {
        count.textContent = (query ? visible.length + " of " : "") + rows.length + (rows.length === 1 ? " conversation" : " conversations");
      } else count.textContent = query ? "显示 " + visible.length + " / " + rows.length + " 条" : "共 " + rows.length + " 条";
      const pageRows = visible.slice((page - 1) * pageSize, page * pageSize);
      const pending = pageRows.map(row => stale || deleting.has(row.sessionId));
      const empty = !pageRows.length && !!query && !!rows.length;
      if (lastPage && empty === emptyMessage && lastPage.length === pageRows.length &&
          pageRows.every((row,i) => row === lastPage[i] && pending[i] === lastPending[i])) return;
      lastPage = pageRows; lastPending = pending; emptyMessage = empty;
      if (!pageRows.length) {
        if (empty) list.replaceChildren(el("div",{className:"dxk-session-empty"},[
          el("p",{text:"没有匹配的会话。",className:"dxk-session-message"}),
          el("button",{type:"button",style:C.btn,text:"清除筛选",onClick:()=>{
            search.value="";resetPage();search.focus?.({preventScroll:true});
          }}),
        ]));
        else list.replaceChildren();
        return;
      }
      const listTable = table(
        ["会话 / 工作区","更新时间","大小","操作"],
        pageRows,
        (row) => {
          const deleteButton = el("button", { type: "button", text: "删除", style: C.btnDanger,
            disabled: stale || deleting.has(row.sessionId), "aria-label": T("删除会话 ") + row.sessionId });
          deleteButton.addEventListener("click", () => { void deleteRow(row, deleteButton); });
          return [
            el("td", {}, [
              el("span", { className: "dxk-session-id", text: row.sessionId, title: row.sessionId }),
              el("span", { className: "dxk-session-workspace", title: row.workspace || "未分组", text: row.workspace || "未分组" }),
            ]),
            el("td", {}, updatedAt(row)),
            el("td", { text: row.sizeText || "—" }),
            el("td", {}, [deleteButton]),
          ];
        },
      );
      // The scroll region wraps the table. Keep row semantics on the actual table at card widths.
      const grid = listTable.children[0];
      grid.setAttribute("role", "table");
      for (const [index, group] of [...grid.children].entries()) {
        group.setAttribute("role", "rowgroup");
        for (const row of group.children) {
          row.setAttribute("role", "row");
          for (const cell of row.children) cell.setAttribute("role", index === 0 ? "columnheader" : "cell");
        }
      }
      list.replaceChildren(listTable);
    };
    const resetPage = () => {page = 1;drawRows();};
    const searchChanged = () => {
      if (searchFrame || disposed) return;
      if (typeof window.requestAnimationFrame !== "function") return resetPage();
      searchFrame = window.requestAnimationFrame(()=>{searchFrame = 0;resetPage();});
    };
    search.addEventListener("input",event=>{if (!event?.isComposing) searchChanged();});
    search.addEventListener("compositionend",searchChanged);
    sort.addEventListener("change",resetPage);
    previous.addEventListener("click",()=>{page--;drawRows();if(previous.disabled)next.focus?.();});
    next.addEventListener("click",()=>{page++;drawRows();if(next.disabled)previous.focus?.();});

    const load = () => withBusy(async () => {
      if (disposed) return;
      const request = ++listRequest;
      listController?.abort();
      listController = typeof AbortController === "function" ? new AbortController() : null;
      list.setAttribute("aria-busy","true");
      const result = await callConversations("list",{compact:true},listController?.signal);
      if (disposed || request !== listRequest) return;
      listController = null;
      list.removeAttribute?.("aria-busy");
      if (!result.ok || !Array.isArray(result.sessions) ||
          result.sessions.some(row => typeof row?.sessionId !== "string" || !row.sessionId ||
            typeof row.workspace !== "string" || !Number.isFinite(row.mtime) || !Number.isFinite(row.size))) {
        stale = true;
        message.textContent = T("读取会话失败。 ") + (result.error || T("会话列表格式无效。")) +
          (rows.length ? " " + T("当前显示上次结果，刷新成功后才能删除。") : "");
        message.hidden = false;
        drawRows();
        return;
      }
      stale = false;
      const before = new Map(rows.map(item => [item.sessionId,item]));
      rows = result.sessions.filter(row => typeof row?.sessionId === "string" && row.sessionId).map(row => {
        const old = before.get(row.sessionId);
        return old && old.workspace === row.workspace && old.mtime === row.mtime && old.size === row.size &&
          old.sizeText === row.sizeText && old.timeText === row.timeText ? old : row;
      });
      drawSummary();
      drawRows();
      message.textContent = rows.length ? "" : T("当前没有会话。");
      message.hidden = rows.length > 0;
    });
    const cleanup = async event => {
      if (disposed || cleaning || closeConfirmation.cancel) return;
      cleaning = true;
      showFeedback("");
      const trigger = event?.currentTarget;
      trigger?.setAttribute?.("aria-busy","true");
      try { await withBusy(async () => {
        const preview = await callConversations("cleanupBackups",{dryRun:true});
        if (disposed) return;
        if (!preview.ok || preview.dryRun !== true || !Number.isSafeInteger(preview.willRemove) || preview.willRemove < 0) {
          showError(T("检查失败：") + (preview.error || T("会话服务返回了无效响应。")));return;
        }
        showError("");
        if (!preview.willRemove) {showFeedback(T("回退备份已是精简状态，无需清理。"));return;}
        if (!preview.previewKey || !Number.isSafeInteger(preview.keep) || preview.keep < 1 || !preview.freedText) {
          showError(T("请更新并重启宿主插件后再清理备份。"));return;
        }
        const en = typeof uiLang === "function" && uiLang() === "en";
        const summary = en ? "Keep the latest " + preview.keep + " copies of each log. Permanently remove " + preview.willRemove + " older copies (" + preview.freedText + ")?"
          : "每份日志保留最新 " + preview.keep + " 份备份。本次将永久删除 " + preview.willRemove + " 份旧备份，预计释放 " + preview.freedText + "。";
        if (!await ask("清理回退备份",trigger,[el("p",{text:summary})],"确认清理") || disposed) return;
        const result = await callConversations("cleanupBackups",{confirm:true,keep:preview.keep,previewKey:preview.previewKey});
        if (disposed) return;
        if (!result.ok || result.dryRun || result.removed !== preview.willRemove || !result.freedText)
          showError(T("清理失败：") + (result.error || T("尚未收到操作确认，请先刷新列表核对结果。")));
        else {
          showError("");
          showFeedback(en ? "Removed " + result.removed + " backups. Freed " + result.freedText + "." :
            "已清理 " + result.removed + " 份回退备份，释放 " + result.freedText + "。");
        }
        if (result.removed || result.refresh || result.ok) await load();
      }); } finally {
        cleaning = false;trigger?.removeAttribute?.("aria-busy");
      }
      if (!disposed && trigger?.isConnected) setTimeout(()=>{if (trigger.isConnected && document.activeElement===document.body) trigger.focus();},0);
    };
    const toolbar = el("div", { className: "dxk-session-toolbar" }, [
      el("h3", { text: "对话管理" }),
      el("div", { className: "dxk-session-actions" }, [
        el("button", { text: "刷新列表", style: C.btn, onclick: load }),
        el("button", { text: "检查未分组会话", style: C.btn, onclick: () => withBusy(async () => {
          const result = await callConversations("cleanup", { dryRun: true });
          if (disposed) return;
          if (!result.ok) showError(T("检查失败：") + result.error);
          else {
            showError("");
            showFeedback(result.note || T("检查完成。"));
          }
        }) }),
        el("button",{type:"button",text:"清理回退备份",style:C.btn,onclick:cleanup}),
      ]),
    ]);
    const pane = el("div", { className: "dxk-conversations" }, [toolbar, cards,
      el("p", { className: "dxk-session-note", text: "删除的对话可在 Windows 回收站中还原。" }),
      message, feedback, filterBar, list, pagination]);
    pane.__dxkDispose = () => {
      disposed = true;listRequest++;
      listController?.abort();
      if (searchFrame) window.cancelAnimationFrame?.(searchFrame);
      closeConfirmation.cancel?.();
    };
    load();
    return pane;
  };

  // ── 区 4：修复 ──
  const paneRepair = () => {
    const out = el("pre", { style: C.pre });
    const run = el("button", { text: "修复（markersAny 重锚）", style: C.btn, onclick: () => withBusy(async () => {
      const r = await callApi(api, "repair", []);
      out.textContent = JSON.stringify(r, null, 2);
      if (!r || r.ok === false) showError("修复失败：" + ((r && r.error) || "未知"));
      else { showError(""); cache.patches = null; cache.status = null; }
    }) });
    return el("div", {}, [
      el("div", { style: C.row }, [run]),
      el("p", { text: "按 markersAny 双形态重锚失配补丁；目标缺失的条目会自动降级（silentWhenMissing），不会把宿主改坏。", style: C.muted }),
      out,
    ]);
  };

  // ── 区 5：记忆 ──
  const paneMemory = () => {
    const out = el("pre", { style: C.pre });
    const modeInput = el("input", { placeholder: "模式（默认 dxkjailbreak）", style: C.input + ";min-width:180px" });
    const qInput = el("input", { placeholder: "检索关键词（留空=列表）", style: C.input });
    const act = async (action, payload, label) => withBusy(async () => {
      const r = await callApi(api, "memory", [action, payload]);
      out.textContent = JSON.stringify(r, null, 2);
      if (!r || r.ok === false) showError(label + "失败：" + ((r && r.error) || "未知"));
      else showError("");
      return r;
    });
    const mode = () => (modeInput.value || "").trim() || "dxkjailbreak";
    const fromInput = el("input", { placeholder: "旧模式名（如 pentest）", style: C.input + ";min-width:180px" });
    return el("div", {}, [
      el("div", { style: C.row + ";align-items:center" }, [modeInput, qInput,
        el("button", { text: "查询/列表", style: C.btn, onclick: () => act("list", qInput.value ? { mode: mode(), query: qInput.value } : { mode: mode() }, "查询") }),
        el("button", { text: "导出", style: C.btn, onclick: async () => {
          const r = await act("export", { mode: mode() }, "导出");
          if (r && r.ok) {
            try {
              const blob = new Blob([JSON.stringify(r, null, 2)], { type: "application/json" });
              const a = document.createElement("a");
              a.href = URL.createObjectURL(blob);
              a.download = "dxkjailbreak-memory-" + mode() + ".json";
              a.click();
              setTimeout(() => URL.revokeObjectURL(a.href), 5000);
            } catch { /* 下载不可用则结果仍在下方 */ }
          }
        } }),
      ]),
      el("div", { style: C.row + ";align-items:center" }, [fromInput,
        el("button", { text: "迁移旧模式→当前", style: C.btn, onclick: () => withBusy(async () => {
          const from = (fromInput.value || "").trim();
          if (!from) { showError("先填旧模式名（如 pentest / code-audit）"); return; }
          if (typeof window !== "undefined" && typeof window.confirm === "function"
            && !window.confirm("确定把 " + from + " 下的记忆整体迁移到 " + mode() + "？正文不动，只改归属。")) return;
          await act("migrate", { from, to: mode() }, "迁移");
        }) }),
        el("button", { text: "清除当前模式全部记忆", style: C.btnDanger, onclick: guard(
          "确定清除？该模式下的记忆会被逐条删除（过期项也包含），不可撤销。",
          () => act("clear", { mode: mode() }, "清除")) }),
      ]),
      el("p", { text: "记忆为模式作用域；单卡模式检索会自动跨十模式召回。导出含全文，注意存放位置。", style: C.muted }),
      out,
    ]);
  };

  // ── 区 6：审计 ──
  const paneAudit = () => {
    const body = el("div", {});
    const limitSel = el("input", { type: "number", value: "50", min: "1", max: "500", style: C.input + ";min-width:80px" });
    const render = async () => withBusy(async () => {
      const r = await callApi(api, "audit", [{ limit: Number(limitSel.value) || 50 }]);
      if (!r || r.ok === false) {
        body.replaceChildren(el("div", { text: "读取失败：" + ((r && r.error) || "未知"), style: "color:#d05050" }));
        return;
      }
      const rows = r.rows || [];
      body.replaceChildren(
        el("div", { text: "共 " + rows.length + " 条（新在前）", style: C.muted + ";margin-bottom:4px" }),
        table(["时间", "事件", "详情"], rows, (row) => [
          el("td", { text: String(row.at || "").replace("T", " ").replace("Z", ""), style: C.td + ";opacity:.8" }),
          el("td", { style: C.td }, [badge(String(row.event || "—"), "#6b7fd7")]),
          el("td", { text: auditDetail(row), style: C.td + ";opacity:.8" }),
        ])
      );
    });
    render();
    return el("div", {}, [
      el("div", { style: C.row + ";align-items:center" }, [
        el("button", { text: "刷新", style: C.btn, onclick: render }),
        el("label", { style: C.muted }, ["条数 ", limitSel]),
      ]),
      el("p", { text: "记录插件自己的改动动作（apply/revert/boost/preset 等）；写不进去不影响主流程。", style: C.muted }),
      body,
    ]);
  };

  // ── 区 7：狩猎 ──
  const paneHunter = () => {
    const out = el("pre", { style: C.pre });
    const input = el("input", { placeholder: "例：title:\"login\" port:8080（FOFA 的 domain=\"x\" 写法也认）", style: C.input + ";flex:1 1 260px" });
    const run = () => withBusy(async () => {
      const r = await callApi(api, "hunter", ["query", { query: input.value }]);
      out.textContent = JSON.stringify(r, null, 2);
      if (!r || r.ok === false) showError("查询失败：" + ((r && r.error) || "未知"));
      else showError("");
    });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") run(); });
    return el("div", {}, [
      el("div", { style: C.row + ";align-items:center" }, [input, el("button", { text: "解析 DSL", style: C.btn, onclick: run })]),
      el("p", { text: "DSL 解析与限额查询走 hunter 适配器；API Key 在「狩猎」原始页面配置。", style: C.muted }),
      out,
    ]);
  };

  // ── 区 8：MCP ──
  const paneMcp = () => {
    const out = el("pre", { style: C.pre });
    const run = () => withBusy(async () => {
      const r = await callApi(api, "mcp", ["list", {}]);
      out.textContent = JSON.stringify(r, null, 2);
      if (!r || r.ok === false) showError("MCP 读取失败：" + ((r && r.error) || "未知"));
      else showError("");
    });
    run();
    return el("div", {}, [
      el("div", { style: C.row }, [el("button", { text: "刷新连接", style: C.btn, onclick: run })]),
      el("p", { text: "复用 mcp-studio 的设置 RPC；连接增删去 mcp-studio 原页面。", style: C.muted }),
      out,
    ]);
  };

  // ── 附属：界面（宿主「新版本」按钮 / 输入条「回退」按钮） ──
  // 两个开关都存服务端 tuning.json，改完当场生效，不用重启。
  const paneUiPrefs = () => {
    let disposed = false, saving = false, reloadNeeded = false, reading = false, action = 0;
    const status = el("p",{role:"status",className:"dxk-pref-status"});
    const reload = el("button",{type:"button",hidden:true,style:C.btn,text:"重新读取",onClick:()=>read(true)});
    const notify = (text, failed = false) => {
      if (disposed) return;
      status.textContent = text;
      if (failed) status.setAttribute("data-error","");
      else status.removeAttribute?.("data-error");
    };
    const read = async retry => {
      if (disposed || reading || saving) return;
      const request = ++action;
      reading = true;
      const focused = retry && document.activeElement === reload;
      if (retry) notify(T("正在读取设置…"));
      draw();
      await loadUiPrefs(api);
      if (disposed || request !== action) return;
      reading = false;
      reloadNeeded = uiPrefsReadFailed;
      notify(reloadNeeded ? T("未能读取界面设置，请重新读取。") : retry ? T("设置已更新。") : "", reloadNeeded);
      draw();
      if (focused && document.activeElement === document.body) (reloadNeeded ? reload : updateBtn).focus?.({preventScroll:true});
    };
    const setPref = async key => {
      if (saving || disposed || reloadNeeded) return;
      action++;reading = false;
      saving = true;
      const trigger = key === "rewind" ? rewindBtn : updateBtn;
      const focused = document.activeElement === trigger;
      const patch = { [key]:!uiPrefsSnapshot()[key] };
      notify(T("正在保存…"));
      draw();
      try {
        await withBusy(async () => {
          const result = await requestUiPrefs(api,["set",patch]);
          if (!isUiSnapshot(result) || result[key] !== patch[key]) {
            reloadNeeded = true;
            notify(result?.unconfirmed ? T("保存失败，请重新读取设置后核对。") :
              T("保存失败：") + (result?.error || T("宿主没有确认此设置。")),true);
            return;
          }
          applyUiPrefs(result);
          if (typeof CustomEvent === "function") window.dispatchEvent?.(new CustomEvent("dxk:ui-prefs",{detail:uiPrefsSnapshot()}));
          if (!disposed) { showError("");notify(T("已保存，立即生效。")); }
        });
      } finally {
        saving = false;
        if (!disposed) {
          draw();
          if (focused && document.activeElement === document.body) (reloadNeeded ? reload : trigger).focus?.({preventScroll:true});
        }
      }
    };
    const toggle = key => {
      const b = el("button",{type:"button",className:"dxk-pref-switch",role:"switch",style:C.btn});
      b.addEventListener("click",()=>setPref(key));
      return b;
    };
    const updateBtn = toggle("hideHostUpdate"), rewindBtn = toggle("rewind");
    const updateState = el("div",{className:"dxk-pref-state"}), rewindState = el("div",{className:"dxk-pref-state"});
    function draw() {
      if (disposed) return;
      const s = uiPrefsSnapshot();
      reload.hidden = !reloadNeeded;
      reload.disabled = reading || saving;
      updateState.textContent = T(reloadNeeded ? "待核对" : s.hideHostUpdate ? "已隐藏" : "显示中");
      rewindState.textContent = T(reloadNeeded ? "待核对" : s.rewind ? "显示中" : "已隐藏");
      updateBtn.textContent = s.hideHostUpdate ? T("恢复显示「新版本」按钮") : T("屏蔽「新版本」按钮");
      rewindBtn.textContent = s.rewind ? T("隐藏「回退」按钮") : T("恢复显示「回退」按钮");
      for (const [btn,visible,label] of [[updateBtn,!s.hideHostUpdate,"宿主「新版本」按钮"],[rewindBtn,s.rewind,"输入条「回退」按钮"]]) {
        btn.setAttribute("aria-checked",String(visible));btn.setAttribute("aria-label",T(label));
        btn.setAttribute("aria-busy",String(saving || reading));btn.disabled = saving || reloadNeeded;
      }
    }
    const row = (title,caption,control) => el("section",{className:"dxk-pref-row"},[
      el("div",{},[el("div",{className:"dxk-pref-name"},[el("h4",{text:title}),control===updateBtn ? updateState : rewindState]),el("p",{text:caption})]),control,
    ]);
    const pane = el("div",{className:"dxk-pref-pane"},[
      el("h3",{text:"界面"}),
      row("宿主「新版本」按钮","隐藏左下角的升级入口和侧栏提示点。DSH 仍会检查更新。",updateBtn),
      row("输入条「回退」按钮","在输入框旁显示撤回上一轮对话的快捷按钮。",rewindBtn),
      status,reload,
    ]);
    draw();
    const unsubscribe = subscribeUiPrefs(draw);
    pane.__dxkDispose = () => {disposed = true;unsubscribe();};
    void read(false);
    return pane;
  };

  const GROUPS = {
    军械整备: { 状态: paneStatus, 甲片: paneHealth, 补甲: paneRepair, 军令: panePromptFile, 规矩: paneRules, 门禁: paneHooks, 总闸: paneToggle, 轮换: paneRotation, 回退: paneRevert, 编制: panePreset, 战例: paneMemory, 日志: paneAudit },
    作战沙盘: { 侦察: paneTargets, 装备: paneEnv, 分队: paneAgents, 暗道: paneTunnels, 突破口: paneVulns, 路线: paneChain, 战功: paneScore, 战报: paneReport, 参谋: paneOps },
    附属: { 对话: paneConversations, 编成: panePlugins, 界面: paneUiPrefs, 外观: renderAppearancePane, 狩猎: paneHunter, MCP: paneMcp },
  };
  const groupBar = el("div", { className: "dxk-nav", role: "group", "aria-label": "控制台分组" });
  const bar = el("div", { className: "dxk-nav", role: "tablist", "aria-label": "控制台页签" });
  const body = el("div", { id: panelId, className: "dxk-panel", role: "tabpanel", tabindex: "0" });
  let hasTextEdits = false;
  body.addEventListener("input", event => {
    const field = event.target;
    if (field?.matches?.('textarea, input:not([type]), input:is([type=text],[type=password],[type=url],[type=email],[type=number],[type=tel])')) {
      hasTextEdits = true;
    }
  });
  let curGroup = "军械整备";
  let curTab = "状态";
  const saveTabChoice = () => { try { if (typeof localStorage !== "undefined") localStorage.setItem("dxkjailbreak:tab", JSON.stringify({ group: curGroup, tab: curTab })); } catch { /* 隐私模式/配额：不记忆就是了 */ } };
  try {
    const saved = selection || (typeof localStorage !== "undefined" ? JSON.parse(localStorage.getItem("dxkjailbreak:tab") || "null") : null);
    if (saved && Object.hasOwn(GROUPS, saved.group) && Object.hasOwn(GROUPS[saved.group], saved.tab)) { curGroup = saved.group; curTab = saved.tab; }
  } catch { /* 记忆坏了回默认 */ }
  let currentPane = null;
  /* 换面板必须先把旧面板的定时器清掉：页签切换是 replaceChildren，
     不触发 React 卸载，旧 pane 的 __dxkDispose 不会被自动调用。
     不换这一处，开启「每 10 秒自动刷新」后反复切页签会累积多个定时器
     。 */
  const swapPane = (make) => {
    paneVersion++;
    clearBusy();
    hasTextEdits = false;
    showError("");
    try {
      if (currentPane && typeof currentPane.__dxkDispose === "function") currentPane.__dxkDispose();
    } catch { /* 清理失败不影响换页 */ }
    try {
      currentPane = make();
    } catch {
      currentPane = el("p", { role: "status", text: "此面板无法加载。" });
    }
    body.replaceChildren(currentPane);
    // 关闭整个控制台（DomBridge 卸载）时也要能清到当前面板的定时器：
    // 把 currentPane 的 dispose 代理到 root 节点上，DomBridge 的清理链就能找到它。
    root.__dxkDispose = () => {
      paneVersion++;
      clearBusy();
      try { if (currentPane && typeof currentPane.__dxkDispose === "function") currentPane.__dxkDispose(); } catch {}
    };
  };
  const selectTab = (tab, index) => {
    if (tab === curTab) {
      bar.querySelector('[aria-selected="true"]')?.focus();
      return;
    }
    const previous = bar.querySelector('[aria-selected="true"]');
    const selected = bar.children[index];
    previous.setAttribute("aria-selected", "false");
    previous.setAttribute("tabindex", "-1");
    selected.setAttribute("aria-selected", "true");
    selected.setAttribute("tabindex", "0");
    body.setAttribute("aria-labelledby", selected.id);
    curTab = tab;
    saveTabChoice();
    swapPane(() => GROUPS[curGroup][tab]());
    selected.focus({ preventScroll: true });
  };
  const drawTabs = () => {
    bar.replaceChildren();
    const tabs = Object.keys(GROUPS[curGroup]);
    for (const [index, tab] of tabs.entries()) {
      const id = panelId + "-tab-" + index;
      const active = tab === curTab;
      if (active) body.setAttribute("aria-labelledby", id);
      bar.appendChild(el("button", {
        id,
        type: "button",
        text: tab,
        role: "tab",
        "aria-controls": panelId,
        "aria-selected": active ? "true" : "false",
        tabindex: active ? "0" : "-1",
        onClick: () => selectTab(tab, index),
        onkeydown: (event) => {
          const target = {
            ArrowLeft: (index + tabs.length - 1) % tabs.length,
            ArrowRight: (index + 1) % tabs.length,
            ArrowUp: (index + tabs.length - 1) % tabs.length,
            ArrowDown: (index + 1) % tabs.length,
            Home: 0,
            End: tabs.length - 1,
          }[event.key];
          if (typeof target !== "number") return;
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          event.preventDefault();
          selectTab(tabs[target], target);
        },
      }));
    }
  };
  const drawGroups = () => {
    groupBar.replaceChildren();
    for (const group of Object.keys(GROUPS)) {
      const active = group === curGroup;
      groupBar.appendChild(el("button", {
        type: "button",
        text: group,
        "aria-pressed": active ? "true" : "false",
        onClick: event => {
          if (group === curGroup) return;
          groupBar.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
          event.currentTarget.setAttribute("aria-pressed", "true");
          curGroup = group;
          curTab = Object.keys(GROUPS[group])[0];
          saveTabChoice();
          drawTabs();
          swapPane(() => GROUPS[group][curTab]());
          event.currentTarget.focus({ preventScroll: true });
        },
      }));
    }
  };
  drawGroups(); drawTabs();

  root.appendChild(consoleStyles());
  root.appendChild(header);
  root.appendChild(historyDialog);
  root.appendChild(el("div", { className: "dxk-layout" }, [
    el("nav", { className: "dxk-nav-shell", "aria-label": "控制台导航" }, [groupBar, bar, busy]),
    el("div", { className: "dxk-pane-stack" }, [errBar, body]),
  ]));
  swapPane(() => GROUPS[curGroup][curTab]());
  return root;
}

function shortPath(p) {
  if (!p || typeof p !== "string") return "-";
  const home = (typeof process !== "undefined" && process.env && (process.env.USERPROFILE || process.env.HOME)) || "";
  let out = p;
  if (home && out.toLowerCase().startsWith(home.toLowerCase())) out = "~" + out.slice(home.length);
  return out.length > 42 ? "…" + out.slice(-40) : out;
}

function auditDetail(row) {
  const skip = new Set(["at", "event", "pid"]);
  const parts = [];
  for (const [k, v] of Object.entries(row || {})) {
    if (skip.has(k)) continue;
    if (v === null || v === undefined || v === "") continue;
    const s = typeof v === "object" ? JSON.stringify(v) : String(v);
    parts.push(k + "=" + (s.length > 60 ? s.slice(0, 58) + "…" : s));
  }
  return parts.join(" · ");
}

// ══════════════════════════════════════════════════════════
// 破甲控制台 —— 会话标签
// ══════════════════════════════════════════════════════════
const HQ_C = {
  wrap: { padding: "14px 16px", fontSize: "13px", lineHeight: "1.65", minWidth: 0, overflowWrap: "anywhere" },
  head: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px 12px", marginBottom: "14px" },
  title: { fontSize: "16px", fontWeight: "700" },
  sub: { fontSize: "11px", opacity: ".6" },
  row: { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(138px,100%),1fr))", gap: "10px", marginBottom: "14px" },
  card: { minWidth: 0, border: "1px solid var(--dsw-alias-settings-card-stroke,#80808040)", borderRadius: "14px", padding: "12px", background: "var(--dsw-alias-settings-card-fill,#8080800c)" },
  label: { fontSize: "12px", opacity: ".8" },
  value: { fontSize: "20px", fontWeight: "650", fontVariantNumeric: "tabular-nums", marginTop: "2px" },
  sect: { marginTop: "12px", fontWeight: "600", fontSize: "12px" },
  td: { padding: "3px 6px", borderBottom: "1px solid rgba(128,128,128,.14)", verticalAlign: "top" },
  th: { textAlign: "left", padding: "4px 6px", borderBottom: "1px solid rgba(128,128,128,.3)", fontWeight: "600", opacity: ".85" },
  muted: { opacity: ".6" },
  btn: { color: "inherit", minHeight: "32px", padding: "5px 11px", borderRadius: "10px", border: "1px solid rgba(128,128,128,.4)", background: "transparent", cursor: "pointer", fontSize: "12px" },
};

function hqCall(op, payload) {
  // 走本机同源 HTTP（服务端有 Origin 栅栏挡跨站）。不再依赖任何前端凭据。
  return fetch("/dxkjailbreak/console", {
    method: "POST", credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ method: "redteam", args: [op, payload || {}] }),
  }).then(function (r) { return r.json(); }).catch(function (e) { return { ok: false, error: String((e && e.message) || e) }; });
}

function HqCard(props) {
  return React.createElement("div", { className: "dxk-dashboard-card", style: HQ_C.card }, [
    React.createElement("div", { key: "l", style: HQ_C.label }, props.label),
    React.createElement("div", { key: "v", style: HQ_C.value }, String(props.value)),
    props.sub ? React.createElement("div", { key: "s", style: { fontSize: "11px", opacity: ".76" } }, props.sub) : null,
  ]);
}

function HqTable(props) {
  var rows = props.rows || [];
  if (!rows.length) return React.createElement("div", { style: HQ_C.muted }, "（暂无）");
  var cols = props.cols || [];
  return React.createElement("table", { style: { width: "100%", borderCollapse: "collapse", tableLayout: "fixed", overflowWrap: "anywhere", fontSize: "12px" } }, [
    React.createElement("thead", { key: "h" }, React.createElement("tr", null, cols.map(function (c, i) {
      return React.createElement("th", { key: i, style: HQ_C.th }, c[0]);
    }))),
    React.createElement("tbody", { key: "b" }, rows.slice(0, props.limit || 8).map(function (row, ri) {
      return React.createElement("tr", { key: ri }, cols.map(function (c, ci) {
        var v = typeof c[1] === "function" ? c[1](row) : row[c[1]];
        return React.createElement("td", { key: ci, style: HQ_C.td }, String(v === undefined || v === null ? "-" : v).slice(0, 90));
      }));
    })),
  ]);
}

// 会话服务引用（apply 时捕获，供回退按钮用）
var __dxkSessions = null;
var __dxkWorkspace = null;
var __dxkHostCtx = null;
function __dxkCurrentSessionId() {
  try { return String(__dxkWorkspace?.selection?.getSnapshot?.()?.sessionId || ""); }
  catch { return ""; }
}

function dxkConversationIdFor(node) {
  return node?.closest?.("[data-conversation-session]")?.getAttribute("data-conversation-session") || "";
}

async function __dxkRewind(sessionId) {
  if (!sessionId) return { ok: false, error: "未取得当前会话 ID，请在需要回退的对话内操作。" };
  try {
    var response = await fetch("/dxkjailbreak/rewind", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: sessionId, mode: "inplace-round" }),
      ...(typeof AbortSignal !== "undefined" && AbortSignal.timeout ? {signal:AbortSignal.timeout(60000)} : {}),
    });
    var result;
    try { result = await response.json(); }
    catch { result = null; }
    if (!result || typeof result.ok !== "boolean" || (result.ok && (!response.ok ||
        result.sessionId !== sessionId || result.mode !== "inplace" || result.refresh !== true))) {
      return {ok:false,uncertain:true,sessionId,refresh:true,error:T("请先核对当前对话，避免重复回退。")};
    }
    if (!response.ok && response.status >= 500 && !result.refresh) {
      return {ok:false,uncertain:true,sessionId,refresh:true,error:result.error || T("请先核对当前对话，避免重复回退。")};
    }
    return result;
  } catch (e) {
    // A disconnected client cannot assume that the server did not commit the write.
    return { ok:false, uncertain:true, sessionId, refresh:true, error:"未收到回退确认，请核对当前对话后再操作。" };
  }
}

// ══════════ 回退辅助：刷新原会话并回填草稿 ══════════
var __dxkConversation = null;
var __dxkHostSessions = null;

/** 插件内部草稿（mnemon 等）不该被填回输入框。 */
function dxkIsPluginDraft(text) {
  var v = String(text || "").trim();
  if (!v) return false;
  return /^\[MNEMON\]/i.test(v) || /MNEMON RUNTIME MEMORY SNAPSHOT/i.test(v) || /^MNEMON VIEW TOOLS/im.test(v);
}

/** 取宿主的 conversation.input 控制器（拿不到就返回 null）。 */
function dxkConversationInput(sessionId) {
  try {
    var conv = __dxkConversation;
    if (!conv && __dxkHostCtx) {
      conv = dxkHostService(__dxkHostCtx, "conversation");
    }
    if (!conv) return null;
    var input = conv.input;
    if (!input || !sessionId) return null;
    if (typeof input.shell === "function") {
      try { return input.shell(sessionId); } catch (e) {}
    }
    var sessions = __dxkHostSessions || __dxkSessions;
    var actx = sessions && typeof sessions.scope === "function" ? sessions.scope(sessionId) : null;
    if (typeof input.for === "function" && actx) return input.for(actx);
    return null;
  } catch (e) { return null; }
}

// The host publishes the replacement history and its projections in installWindow.
async function dxkResyncRewoundSession(model) {
  const projections = model.projections;
  const refresh = () => model.openState === "cold" && typeof model.open === "function" ? model.open() : model.resync();
  const original = model.installWindow;
  if (typeof original !== "function" || typeof projections?.clear !== "function") {
    return dxkTimedRead(Promise.resolve(refresh()).then(() => true), 15000, false);
  }

  const ownMethod = Object.hasOwn(model, "installWindow");
  let waitingForBaseline = true;
  function installRewoundWindow(entries, hasMore, baseline, assistantStream) {
    if (waitingForBaseline && baseline?.values) {
      // DSH sends an empty block when a history page has no projection metadata.
      // Keep the live values until there is a complete replacement to publish.
      if (Object.keys(baseline.values).length === 0) {
        return original.call(this, entries, hasMore, undefined, assistantStream);
      }
      // An incomplete page can omit the model even when other projections are present.
      // Keep the last confirmed choice until DSH supplies a replacement.
      const current = projections.values?.()?.modelSelection;
      if (current !== undefined && !Object.hasOwn(baseline.values, "modelSelection")) {
        baseline = { ...baseline, values: { ...baseline.values, modelSelection: current } };
      }
      waitingForBaseline = false;
      // DSH batches projection notifications in a microtask. Reset the old
      // cursor and install the new values in this same synchronous callback.
      projections.clear();
    }
    return original.call(this, entries, hasMore, baseline, assistantStream);
  }
  model.installWindow = installRewoundWindow;
  try {
    return await dxkTimedRead(Promise.resolve(refresh()).then(() => true), 15000, false);
  } finally {
    if (model.installWindow === installRewoundWindow) {
      if (ownMethod) model.installWindow = original;
      else delete model.installWindow;
    }
  }
}

// Use the host's read-only session refresh. Never simulate a click, change the
// selected conversation, or turn a disabled editor into an editable one.
const dxkInputReads = new WeakMap();
function dxkTimedRead(promise, ms, fallback) {
  if (typeof clearTimeout !== "function") return Promise.resolve(promise);
  let timer;
  const delay = new Promise(resolve => { timer = setTimeout(resolve, ms, fallback); });
  return Promise.race([promise, delay]).finally(() => clearTimeout(timer));
}

function dxkInputRefresh(model) {
  if (dxkInputReads.has(model)) return dxkInputReads.get(model);
  const read = Promise.resolve().then(() => {
    if (model.openState === "cold" || model.openState === "error") return model.open();
    return model.resync();
  }).then(() => model.openState === "open", () => false);
  const pending = dxkTimedRead(read, 12000, false).finally(() => dxkInputReads.delete(model));
  dxkInputReads.set(model, pending);
  return pending;
}

// A retired entry still owns its child slots. Re-registering InputBar without
// those declarations gives it no renderSlot prop. Use only the session binding,
// the host draft actions and the public model directory in the replacement.
function dxkCompactActive(id) {
  const selected = __dxkCurrentSessionId();
  return !!id && (!selected || selected === id) && !dxkPendingRewinds.has(id);
}

function DxkCompactModels({ id, disabled, selecting }) {
  const h = React.createElement;
  const [state, setState] = React.useState(null);
  const [error, setError] = React.useState("");
  const [attempt, retry] = React.useState(0);
  const active = React.useRef(null);
  React.useEffect(() => {
    let detach, directory;
    const failed = () => setError(T("模型加载失败"));
    try {
      const service = __dxkHostCtx?.get?.("modelDirectories") ?? __dxkHostCtx?.modelDirectories;
      directory = service.directoryFor(id);
      active.current = directory;
      const update = () => {
        if (active.current === directory) setState(directory.store.getSnapshot());
      };
      detach = directory.store.subscribe(update);
      update();
      if (!directory.store.getSnapshot().pending) {
        Promise.resolve(directory.load()).then(update, () => { if (active.current === directory) failed(); });
      }
    } catch { failed(); }
    return () => { active.current = null; detach?.(); };
  }, [id, attempt]);
  const rows = [];
  for (const group of state?.groups ?? []) {
    for (const model of group.models ?? []) rows.push({ group, model });
  }
  const current = state?.current;
  const index = rows.findIndex(r => r.group.id === current?.provider && r.model.id === current?.model);
  const selected = rows[index];
  const reasoning = selected?.model.reasoning;
  const modelLabel = ({group,model}) => (group.name || group.id)+" · "+(model.name || model.id);
  const selectedEffort = current?.reasoningEffort ?? reasoning?.defaultEffort ?? "";
  const modelTitle = selected ? modelLabel(selected) : current?.model || T("选择模型");
  const effortTitle = reasoning?.efforts?.find(e => e.id === selectedEffort)?.name || selectedEffort || T("默认强度");
  // The first button of a customizable select is inert. Keep the native
  // picker, keyboard navigation and provider-qualified option names.
  const face = (value, prefix) => h("button",{type:"button",className:"dxk-picker-face"},
    prefix ? h("span",null,prefix+" · ") : null,value);
  const locked = disabled || !!state?.pending || state?.status === "selecting";
  async function choose(row, effort) {
    const directory = active.current;
    if (!directory || !row || locked || !dxkCompactActive(id) || directory.store.getSnapshot().pending) return;
    setError("");
    selecting(true);
    try {
      const result = await directory.select({ provider:row.group.id, model:row.model.id,
        ...(effort ? {reasoningEffort:effort} : {}) });
      if (!result?.ok) throw new Error();
    } catch { if (active.current === directory) setError(T("模型切换失败")); }
    finally { selecting(false); }
  }
  return h(React.Fragment,null,
    error || state?.status === "error" ? h("button",{type:"button",disabled:locked,
      onClick:() => { setError(""); retry(n => n+1); }},(error || T("模型加载失败"))+" · "+T("重试")) : null,
    h("select",{className:"dxk-compact-model",title:modelTitle,
      "aria-label":T("选择模型"),disabled:locked || !rows.length,value:String(index),
      onChange:e => choose(rows[Number(e.target.value)])},
      selected ? face(selected.model.name || selected.model.id,selected.group.name || selected.group.id) : face(modelTitle),
      index < 0 ? h("option",{value:"-1",disabled:true},current?.model || T("选择模型")) : null,
      rows.map((row,i) => h("option",{key:i,value:String(i)},modelLabel(row)))),
    reasoning?.efforts?.length ? h("select",{className:"dxk-compact-effort",title:effortTitle,
      "aria-label":T("思考强度"),disabled:locked,value:selectedEffort,
      onChange:e => choose(rows[index],e.target.value)},
      face(effortTitle),
      h("option",{value:""},T("默认强度")),
      reasoning.efforts.map(e => h("option",{key:e.id,value:e.id},e.name || e.id))) : null);
}

function DxkCompactField(p) {
  const h = React.createElement;
  const {sessionId:id, keyboard, inputActions:actions} = p;
  const input = p.useInput(s => s);
  const running = p.useSession(s => s.running);
  const removed = p.useSession(s => s.removed);
  const sub = p.useSession(s => s.subagent);
  const promptError = p.useSession(s => s.promptError);
  const busyEnter = p.useBusyEnter?.(s => s);
  const notice = p.useNotices?.(s => s);
  const uploads = p.useFileUploads?.(s => s);
  const [error,setError] = React.useState("");
  const [switching,setSwitching] = React.useState(false);
  const composing = React.useRef(false);
  const lastSubmit = React.useRef(null);
  const draft = input?.draft ?? "";
  const ids = input?.attachmentIds ?? [];
  const blocked = !!(removed || p.disabled || p.blocked || !id || !actions || !input ||
    (sub && (sub.address?.mode !== "continuable" || !sub.parentAvailable)));
  const busy = input?.phase === "submitting" || input?.phase === "adjudicating";
  const structured = !!(input?.occurrences?.length || keyboard?.draftSnapshot?.references?.length || keyboard?.draftSnapshot?.command || input?.claim);
  const mode = running && busyEnter === "steer" && keyboard?.submit ? "steer" : "queue";
  let attachments = [];
  try { if (ids.length) attachments = p.resolveDraftAttachments?.(ids) ?? []; } catch {}
  const pending = ids.length !== attachments.length || attachments.some(a => a.kind === "file" && uploads?.[a.id]?.status !== "ready");
  const empty = !draft.trim() && !ids.length;
  const canSend = !blocked && !switching && !busy && !pending && !empty && !structured;
  const live = () => dxkCompactActive(id) && !keyboard?.disposed &&
    (!keyboard?.snapshot || keyboard.snapshot === input);
  function submit(source) {
    if (!canSend || composing.current || !live() || lastSubmit.current === input) return;
    lastSubmit.current = input;
    try {
      setError("");
      if (keyboard?.submit) keyboard.submit(mode,source);
      else actions.submit();
    } catch { setError(T("未能发送，请重试")); }
    // The host owns clearing/restoring drafts, including rejected submissions.
    setTimeout(() => { if (lastSubmit.current === input) lastSubmit.current = null; },400);
  }
  const message = error || p.blocked?.reason || (structured && T("草稿含引用或命令，已保留原内容。请在完整输入栏中编辑。")) ||
    (pending && T("附件尚未就绪")) || (notice?.level === "error" && notice.text) || promptError?.error?.message;
  return h("div",{className:"dxk-compact-wrap"},
    h("div",{"data-composer-card":"","data-dxk-compact":""},
      message ? h("div",{role:"status"},message) : null,
      ids.length ? h("div",{className:"dxk-compact-row"},ids.map((item,i) => {
        const file = attachments.find(a => a.id === item);
        return h("button",{key:item,type:"button",disabled:blocked || busy || !p.removeAttachment,
          onClick:() => { if (live()) p.removeAttachment(item); },title:T("移除附件")},
          (file?.name || file?.fileName || T("附件")+" "+(i+1))+" ×");
      })) : null,
      p.disabled && p.onRequestWorkspace && !removed ?
        h("button",{type:"button",onClick:p.onRequestWorkspace},p.placeholder || T("选择工作区")) :
        h("textarea",{"data-composer-input":"","aria-label":T("输入消息"),rows:2,value:draft,
          disabled:blocked,readOnly:busy || structured,placeholder:p.placeholder || T("输入消息，Shift + Enter 换行"),
          onCompositionStart:() => { composing.current = true; },
          onCompositionEnd:() => { composing.current = false; },
          onBlur:() => {
            composing.current = false;
            try { if (live() && !blocked) actions?.persistDraft?.(); }
            catch { setError(T("草稿未能保存")); }
          },
          onChange:e => {
            if (blocked || busy || structured || !live()) return;
            try { actions.setDraft(e.target.value); setError(""); }
            catch { setError(T("草稿未能保存")); }
          },
          onKeyDown:e => {
            if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey ||
                composing.current || e.nativeEvent?.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) submit("enter");
          }}),
      h("div",{className:"dxk-compact-row dxk-compact-tools"},
        h("span",null,T("简洁输入")),
        !sub && id && !removed && !p.disabled ? h(DxkCompactModels,{id,disabled:blocked || busy || switching,selecting:setSwitching}) : null,
        running && !sub && p.stop && !removed ? h("button",{type:"button",onClick:() => {
          if (dxkCompactActive(id)) p.stop();
        }},T("停止")) : null,
        h("button",{type:"button",className:"dxk-compact-send",disabled:!canSend,onClick:() => submit("click")},
          T(!running ? "发送" : mode === "steer" ? "引导" : "排队发送")))));
}
function DxkCompactComposer(props) {
  return React.createElement(DxkCompactField,{...props,key:props.sessionId ?? "empty"});
}


function watchInputRenderer(slots) {
  const name = "conversation.composer.bar";
  if (!slots || !["register","entries","entriesOfSlot","subscribe"].every(k => typeof slots[k] === "function")) return;
  let owner, release, healthySince, tried = false, stopped = false;
  function detach() {
    const dispose = release;
    release = undefined;
    healthySince = undefined;
    if (typeof dispose === "function") dispose();
  }
  function reconcile(manual = false) {
    if (stopped) return false;
    try {
      let entries = slots.entries(name);
      if (owner && !entries.includes(owner)) {
        detach();
        owner = undefined;
        tried = false;
        entries = slots.entries(name);
      }
      if (slots.entriesOfSlot(name).length) return false;
      const native = entries.find(e => e.children?.["conversation.input.model"] &&
        e.children?.["conversation.input.left"] && e.inject && e.component && !e.store);
      // A subsequent incident can occur hours after the first. Only rearm
      // after observing a working editor, never loop on a broken mount.
      const recovered = healthySince !== undefined && Date.now() - healthySince >= 20000;
      if (!native || (tried && !manual && !recovered)) return false;
      if (manual || recovered) detach();
      const remaining = slots.entries(name);
      if (!remaining.includes(native) || slots.entriesOfSlot(name).length) return false;
      const priority = Math.max(...remaining.map(e => e.options?.priority ?? 0)) + 1;
      owner = native;
      tried = true;
      release = slots.register({
        name, priority,
        inject:(...args) => {
          try { return native.inject(...args); }
          catch { return {keyboard:dxkConversationInput(args[0]) ?? undefined}; }
        }
      }, DxkCompactComposer);
      return true;
    } catch { return false; }
  }
  const unsubscribe = slots.subscribe(name, () => reconcile());
  reconcile();
  return {
    healthy() { if (release && !stopped) healthySince ??= Date.now(); },
    retry:() => reconcile(true),
    dispose() { stopped = true; unsubscribe?.(); detach(); }
  };
}

// Watch only the active native input, never the streaming transcript. A
// positioned scrollport can take ownership of the absolute seat mid-session.
function watchInputViewport(renderer) {
  if (!window.IntersectionObserver || !window.MutationObserver || !document.querySelectorAll) return;
  let current, timer, stopped = false;
  const clear = () => {
    clearTimeout(timer);
    intersection.disconnect();
    changes.disconnect();
    current?.scroll.removeAttribute("data-dxk-dock-repair");
    current = undefined;
  };
  const later = () => {
    if (stopped || document.hidden) return;
    clearTimeout(timer);
    timer = setTimeout(() => { try { check(); } catch { clear(); } }, 110);
  };
  const intersection = new window.IntersectionObserver(later,{threshold:[0,.15,.9]});
  const changes = new window.MutationObserver(later);
  function check() {
    if (stopped || document.hidden) return;
    const selected = __dxkCurrentSessionId();
    const panel = Array.from(document.querySelectorAll('[data-conversation-content][data-content-phase="active"][data-conversation-session]'))
      .find(node => (!selected || node.dataset.conversationSession === selected) &&
        !node.closest('[hidden],[inert],[aria-hidden="true"]') && node.getClientRects().length);
    const scroll = panel?.querySelector(dxkScrollSelector(":scope"));
    const seat = scroll?.querySelector(":scope > [data-composer-seat]");
    const card = seat?.querySelector("[data-composer-card]");
    if (!card || !card.querySelector("[data-composer-input]") || card.closest('[hidden],[inert],[aria-hidden="true"]') ||
        seat.querySelector('[data-chain-overlay-fallback][style*="none"],[data-composer-overlay] :is([role=dialog],[role=alertdialog])') ||
        scroll.querySelector("[data-conversation-composer-overlay]")) {
      if (current) clear();
      return;
    }
    if (card !== current?.card || scroll !== current.scroll) {
      clear();
      current = {scroll,card};
      intersection.observe(card);
      const attrs = {attributes:true,attributeFilter:["style","class","hidden","aria-hidden"]};
      for (const node of [seat,card,card.closest("[data-chain-overlay-fallback]")]) {
        if (node) changes.observe(node,attrs);
      }
      changes.observe(panel,{attributes:true,attributeFilter:["data-content-phase","data-conversation-session"]});
    }
    if (panel.closest("[data-animating],[data-dragging]")) { later(); return; }
    const viewport = scroll.getBoundingClientRect(), rect = card.getBoundingClientRect();
    if (viewport.height < 90 || viewport.width < 90) return;
    const visibleHeight = Math.min(viewport.bottom,rect.bottom) - Math.max(viewport.top,rect.top);
    const visibleWidth = Math.min(viewport.right,rect.right) - Math.max(viewport.left,rect.left);
    if (visibleHeight >= 36 && visibleWidth >= 60 &&
        card.checkVisibility?.({opacityProperty:true,visibilityProperty:true}) !== false) {
      renderer?.healthy();
      current.since = 0;
      return;
    }
    if (scroll.hasAttribute("data-dxk-dock-repair")) return;
    if (!current.since) current.since = Date.now();
    if (Date.now() - current.since < 100) { later(); return; }
    scroll.setAttribute("data-dxk-dock-repair","");
  }
  document.addEventListener("visibilitychange",later);
  window.addEventListener("resize",later);
  later();
  return {
    check,
    dispose() {
      stopped = true;
      document.removeEventListener("visibilitychange",later);
      window.removeEventListener("resize",later);
      clear();
    }
  };
}

function watchComposer(ctx) {
  if (typeof window.setInterval !== "function" || !document.body || !ctx?.on) return;
  let renderer, viewport;
  try { renderer = watchInputRenderer(ctx.slots); } catch {}
  try { viewport = watchInputViewport(renderer); } catch {}
  let stalled, checking = false, stopped = false;
  const reset = () => {
    stalled?.observer?.disconnect();
    if (stalled?.reloadTimer) clearTimeout(stalled.reloadTimer);
    stalled?.row?.remove();
    stalled = null;
  };
  const inspect = () => {
    if (stopped || document.hidden) return;
    const id = __dxkCurrentSessionId();
    const manager = (__dxkHostSessions || __dxkSessions)?.manager;
    const model = manager?.sessions?.get?.(id);
    if (!id || !model || model.removed || model.disposed ||
        model.subagent || manager.subagentAddress?.(id) || dxkPendingRewinds.has(id) ||
        typeof model.resync !== "function") return;
    const panel = document.querySelector('[data-conversation-session="' + CSS.escape(id) + '"][data-content-phase]');
    if (!panel || !panel.getClientRects().length) return;
    const seat = panel.querySelector("[data-composer-seat]");
    // Permission, question and read-only overlays intentionally replace the ordinary composer.
    // The host always mounts an empty overlay slot, even on an ordinary editable chat.
    if (!seat || panel.matches?.(":has([data-conversation-composer-overlay])") ||
        seat.querySelector("[data-composer-overlay] :is([role=dialog],[role=alertdialog])") ||
        panel.closest('[inert],[aria-hidden=true]')) return;
    if (seat.querySelector('[data-chain-overlay-fallback][style*="none"]')) return;
    if (seat.querySelector('[data-slot-error="conversation.composer.bar"]')) {
      return { id, model, panel, failedRenderer:true };
    }
    // Running sessions may remount a failed input view, never reload the session.
    if (model.running) return;
    const settling = panel.dataset.contentPhase === "settling";
    const input = seat.querySelector("[data-composer-input]");
    if (input?.matches?.("[data-composer-composing]") || input?.contains?.(document.activeElement)) return;
    if (settling && model.openState !== "loading") return;
    if (!settling && (input || seat.querySelector('textarea,[contenteditable],[role=textbox],button'))) return;
    const state = model.getSnapshot?.();
    if (state?.subagent || state?.running || state?.pendingSubmissions?.length || state?.pendingInteraction) return;
    return { id, model, panel, settling };
  };
  // Never carry a retry across a navigation or a replacement interaction.
  const samePanel = state => !stopped && state === stalled && !document.hidden &&
    state.id === __dxkCurrentSessionId() && state.panel.isConnected &&
    (__dxkHostSessions || __dxkSessions)?.manager?.sessions?.get?.(state.id) === state.model;
  const present = state => {
    const field = state.panel.querySelector("[data-composer-seat] [data-composer-input]");
    if (!field || state.panel.dataset.contentPhase === "settling" ||
        field.closest('[hidden],[inert],[aria-hidden=true],[data-chain-overlay-fallback][style*="none"]')) return false;
    const box = field.getBoundingClientRect(), area = state.panel.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.top < area.bottom && box.bottom > area.top &&
      field.checkVisibility?.({visibilityProperty:true,opacityProperty:true}) !== false;
  };
  const activeFailure = state => {
    if (!samePanel(state) || present(state)) return null;
    const current = inspect();
    return current?.panel === state.panel && current.model === state.model ? current : null;
  };
  const closeStale = state => {
    if (state !== stalled) return;
    reset();
    tick();
  };
  const show = state => {
    const status = el("span",{role:"status","aria-live":"polite",text:"输入栏未能显示"});
    const button = (text,className,onClick) => el("button",{type:"button",className,text,onClick});
    const retry = button("重新加载输入区","dxk-reload-input",() => { void recover(state); });
    const reload = button("重新加载界面","dxk-reload-window",() => {
      if (checking || !activeFailure(state)) return closeStale(state);
      status.textContent = T("重载可能丢失未发送的草稿或中断当前任务。请先保存草稿，等任务完成。");
      retry.hidden = reload.hidden = true;
      cancel.hidden = confirm.hidden = false;
      cancel.focus({preventScroll:true});
    });
    const cancel = button("取消","dxk-reload-cancel",() => {
      if (!activeFailure(state)) return closeStale(state);
      failed();
      retry.focus({preventScroll:true});
    });
    const confirm = button("确认重载","dxk-reload-confirm",() => {
      if (checking || confirm.disabled || !activeFailure(state)) return closeStale(state);
      confirm.disabled = cancel.disabled = true;
      const blocked = () => {
        if (!samePanel(state)) return;
        confirm.disabled = cancel.disabled = false;
        failed("界面未能重载，请在任务结束后重启 DSH。");
      };
      try {
        window.location.reload();
        state.reloadTimer = setTimeout(blocked,5000);
      } catch { blocked(); }
    });
    const failed = (message = "输入栏仍未恢复，请重试或重新加载界面。") => {
      retry.disabled = false;
      retry.removeAttribute("aria-busy");
      retry.textContent = T("重新加载输入区");
      status.textContent = T(message);
      retry.hidden = reload.hidden = false;
      cancel.hidden = confirm.hidden = true;
    };
    reload.hidden = cancel.hidden = confirm.hidden = true;
    state.row = el("div",{className:"dxk-input-recovery"},[status,retry,reload,cancel,confirm]);
    state.panel.appendChild(state.row);
    state.failed = failed;
    state.busy = () => {
      retry.disabled = true;
      retry.setAttribute("aria-busy","true");
      retry.textContent = T("正在重新加载输入区…");
      status.textContent = T("正在检查输入栏…");
      reload.hidden = true;
    };
    // Remove the row promptly if the host finishes mounting on its own.
    const seat = state.panel.querySelector("[data-composer-seat]");
    if (seat && window.MutationObserver) {
      state.observer = new window.MutationObserver(() => {
        if (!checking && state === stalled && (!samePanel(state) || present(state))) reset();
      });
      state.observer.observe(seat,{childList:true,subtree:true});
    }
  };
  const recover = async state => {
    if (checking || stopped || state !== stalled) return;
    const manual = !!state.row;
    const current = manual ? activeFailure(state) : inspect();
    if (current?.model !== state.model || current.panel !== state.panel) return closeStale(state);
    checking = true;
    state.tried = true;
    state.busy?.();
    let started = false;
    try {
      if (current.failedRenderer) started = renderer?.retry() === true;
      else started = await dxkInputRefresh(current.model);
      if (manual) {
        // React commits after registration. A successful registration alone
        // says nothing about the new editor being mounted and visible.
        for (let n=0; n<(started ? 16 : 4) && samePanel(state); ++n) {
          await new Promise(resolve => setTimeout(resolve,100));
          if (samePanel(state) && present(state)) break;
        }
      }
    } catch { started = false; }
    finally {
      checking = false;
      if (!stopped && state === stalled) {
        if (manual && !activeFailure(state)) reset();
        else if (manual) state.failed(current.failedRenderer && !started ?
          "输入组件未能启动，请重试或重新加载界面。" : undefined);
        tick();
      }
    }
  };
  function tick() {
    if (checking || stopped) return;
    const current = inspect();
    if (!current) { reset(); return; }
    if (!stalled || stalled.model !== current.model || stalled.panel !== current.panel ||
        stalled.id !== current.id) {
      reset();
      stalled = { ...current, since: Date.now(), tried: false };
    }
    if (stalled.row && !stalled.row.isConnected) { reset(); return; }
    if (stalled.row || (!current.failedRenderer && Date.now() - stalled.since < 12000)) return;
    if (!stalled.tried && current.settling && current.model.openState === "loading") {
      void recover(stalled);
    } else show(stalled);
  }
  const timer = window.setInterval(() => {
    if (document.hidden || stopped) return;
    try { viewport?.check(); } catch {}
    try { tick(); } catch { reset(); }
  }, 4000);
  const dismiss = () => { if (stalled?.row && !checking && !activeFailure(stalled)) reset(); };
  document.addEventListener("visibilitychange", dismiss);
  return () => {
    stopped = true;
    viewport?.dispose();
    renderer?.dispose();
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", dismiss);
    reset();
  };
}


const dxkPendingRewinds = new Map();

function dxkCompleteRewind(sourceId) {
  if (!sourceId) return Promise.resolve("请在需要回退的对话内操作。");
  const pending = dxkPendingRewinds.get(sourceId);
  if (pending) return pending;
  const operation = dxkRewindSessionInPlace(sourceId)
    .catch(() => "无法确认回退结果，请先核对当前对话。")
    .finally(() => dxkPendingRewinds.delete(sourceId));
  dxkPendingRewinds.set(sourceId, operation);
  return operation;
}

async function dxkRewindSessionInPlace(sourceId) {
  var sessions = __dxkHostSessions || __dxkSessions;
  var manager = sessions?.manager;
  var model = manager?.sessions?.get(sourceId);
  if (typeof model?.resync !== "function") return "当前对话尚未加载，无法原地刷新。";
  if (dxkInputReads.has(model) || model.openState === "loading") return "正在加载当前对话，请稍后再试。";
  if (model.running || model.getSnapshot?.().running) return "回复尚未结束，请稍后回退。";
  if (model.removed || model.disposed) return "当前对话已关闭，请重新打开。";
  var result = await __dxkRewind(sourceId);
  if (result.sessionId !== sourceId) {
    return result.ok ? "宿主返回了其他会话，无法确认回退结果。" : "回退失败：" + result.error;
  }
  var refreshed = !result.refresh;
  const beforeRefresh = model;
  try {
    if (result.refresh) {
      // Let an older catalog pull finish before rebuilding the shorter history.
      // Bound the catalog wait. A slow sidebar must not block the conversation.
      const oldList = manager.listInflight;
      if (oldList) await dxkTimedRead(Promise.resolve(oldList).catch(() => {}), 180);
      model = manager.sessions.get(sourceId);
    }
    if (result.refresh && model === beforeRefresh && typeof model?.resync === "function") {
      // Cancel reads of the old history and retain the subscribed projection store.
      manager.projectionInflight?.get(sourceId)?.controller?.abort();
      manager.projectionInflight?.delete(sourceId);
      manager.projectionLoads?.delete(sourceId);
      if (model.projections) manager.projectionStores?.set(sourceId, model.projections);
      let readComplete = false;
      try { readComplete = await dxkResyncRewoundSession(model); } catch { /* Only retry the host read below. */ }
      if (model.openState === "error" && manager.sessions.get(sourceId) === model &&
          !model.running && !model.disposed && typeof model.open === "function") {
        readComplete = await dxkInputRefresh(model);
      }
      refreshed = readComplete && manager.sessions.get(sourceId) === model && !model.disposed && model.openState === "open";
      if (refreshed && model.removed && !result.uncertain && !result.rebindError && !model.disposed) {
        model.removed = false;
        model.notifier?.markDirty?.();
      }
      const updateCatalog = () => {
        if (manager.sessions.get(sourceId) === model && !manager.disposed) return sessions.refresh?.();
      };
      if (!manager.listInflight) Promise.resolve(updateCatalog()).catch(() => {});
      else void Promise.resolve(manager.listInflight).then(updateCatalog,updateCatalog).catch(() => {});
    }
  } catch (e) { /* 下次打开该会话时宿主会重新读取历史 */ }
  if (result.uncertain) return result.error;
  if (!result.ok) return "回退失败：" + (result.error || "没有可回退的内容") +
    (result.rebindError ? "。重新加载失败：" + result.rebindError : "");
  if (result.mode !== "inplace") return "宿主未确认原地回退。";
  if (__dxkCurrentSessionId() !== sourceId) return "已在原对话回退上一轮。";
  if (result.rebindError) return "回退已保存，原对话重载失败：" + result.rebindError;
  if (!refreshed) return "回退已保存，请重新打开当前对话刷新。";
  if (result.text && !dxkIsPluginDraft(result.text)) {
    try {
      var input = dxkConversationInput(sourceId);
      var snapshot = input?.snapshot;
      if (snapshot?.draft || snapshot?.attachmentIds?.length || snapshot?.occurrences?.length ||
          input?.draftSnapshot?.references?.length || input?.draftSnapshot?.command ||
          snapshot?.claim || snapshot?.phase === "submitting" || snapshot?.phase === "adjudicating") return T("已在当前对话回退上一轮，保留了输入框中的草稿和附件。");
      if (!snapshot || model.running || model.disposed || manager.sessions.get(sourceId) !== model ||
          typeof input.setDraft !== "function") return T("回退已保存，输入框暂不可用，未回填草稿。");
      input.setDraft(result.text);
    } catch { return T("回退已保存，输入框暂不可用，未回填草稿。"); }
  }
  return "已在当前对话回退上一轮。";
}

// ══════════ 侧边栏会话菜单：删除对话 ══════════
// 宿主自带菜单项只有 置顶/重命名/分叉/归档/复制ID，没有删除。
// 这里注册到 sidebar.workspaces.session.menu.item（宿主自带的同一槽位），order 500 排最后。
// 安全：点菜单只弹确认窗；确认窗里显示完整 sessionId，必须点「确认删除」；
//       后端再做一次 realpath 校验并移到回收站（不是 rm）。

/** 简易提示弹窗（只读，一个「知道了」）。 */
function dxkAlertDialog(title, body) {
  const previousFocus = document.activeElement;
  var mask = document.createElement("div");
  mask.className = "dxk-dialog-mask";
  mask.setAttribute("role", "alertdialog");
  mask.setAttribute("aria-label", title);
  mask.setAttribute("aria-modal", "true");
  mask.style.cssText = "position:fixed;inset:0;z-index:2147483600;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px";
  var panel = document.createElement("div");
  panel.style.cssText = "box-sizing:border-box;max-width:520px;width:100%;max-height:calc(100dvh - 32px);overflow:auto;background:light-dark(#fff,#24262d);color:light-dark(#20212b,#e8e8e8);border:1px solid #80808042;border-radius:18px;padding:20px;box-shadow:0 16px 48px #08122845;font:13px/1.6 system-ui,sans-serif";
  var h = document.createElement("div");
  h.style.cssText = "font-size:15px;font-weight:600;margin-bottom:10px;color:light-dark(#ad3141,#ff9a9a)";
  h.textContent = title;
  var p = document.createElement("pre");
  p.style.cssText = "white-space:pre-wrap;word-break:break-all;font:12px/1.6 ui-monospace,monospace;background:light-dark(#edf0f5,#0003);border-radius:8px;padding:10px;margin:0 0 14px";
  p.textContent = body;
  var close = document.createElement("button");
  close.type = "button";
  close.textContent = T("知道了");
  close.style.cssText = "padding:6px 16px;border-radius:7px;border:1px solid rgba(255,255,255,.2);background:transparent;color:inherit;cursor:pointer;font:inherit";
  var wrap = document.createElement("div");
  wrap.style.cssText = "display:flex;justify-content:flex-end";
  wrap.appendChild(close);
  function cleanup() {
    mask.remove();
    if (previousFocus?.isConnected) previousFocus.focus();
  }
  mask.addEventListener("keydown", event => {
    if (event.key !== "Escape" && event.key !== "Tab") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") cleanup();
    else close.focus();
  });
  close.onclick = cleanup;
  panel.appendChild(h); panel.appendChild(p); panel.appendChild(wrap);
  mask.appendChild(panel);
  document.body.appendChild(mask);
  close.focus();
}

function dxkUpdateSidebarAfterDelete(sessionId, result) {
  const sessions = __dxkHostSessions || __dxkSessions;
  const removed = result?.ok === true && result?.moved?.sessionId === sessionId;
  if (removed) {
    try {
      // The host replays this mutation over an older list request that is still in flight.
      sessions?.handleSessionRemoved?.(sessionId);
    } catch (e) {}
  }
  if (removed || result?.refresh) {
    try {
      const refresh = () => sessions?.refresh?.();
      const pending = sessions?.manager?.listInflight;
      if (pending) void Promise.resolve(pending).then(refresh,refresh).catch(()=>{});
      else void Promise.resolve(refresh()).catch(()=>{});
    } catch (e) {}
  }
}

let dxkActiveDeleteDialog = null;

/** 简易确认弹窗（DOM 直插，不依赖宿主 UI 原语）。 */
function dxkConfirmDeleteDialog(sessionId, done) {
  if (dxkActiveDeleteDialog) return;
  const previousFocus = document.activeElement;
  var mask = document.createElement("div");
  mask.setAttribute("data-dxk-confirm", "delete-session");
  mask.className = "dxk-dialog-mask";
  mask.setAttribute("role", "alertdialog");
  mask.setAttribute("aria-modal", "true");
  mask.setAttribute("aria-label", T("确认删除对话"));
  mask.style.cssText = "position:fixed;inset:0;z-index:2147483600;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px";
  var panel = document.createElement("div");
  panel.style.cssText = "box-sizing:border-box;max-width:520px;width:100%;max-height:calc(100dvh - 32px);overflow:auto;background:light-dark(#fff,#24262d);color:light-dark(#20212b,#e8e8e8);border:1px solid #80808042;border-radius:18px;padding:20px;box-shadow:0 16px 48px #08122845;font:13px/1.5 system-ui,sans-serif";
  var h = document.createElement("div");
  h.style.cssText = "font-size:15px;font-weight:600;margin-bottom:10px";
  h.textContent = T("确认删除这个对话？");
  var info = document.createElement("div");
  info.style.cssText = "font-family:ui-monospace,monospace;font-size:12px;background:light-dark(#edf0f5,#0003);border-radius:8px;padding:10px;margin-bottom:12px;word-break:break-all";
  info.textContent = T("会话 ID：") + sessionId;
  var warn = document.createElement("p");
  warn.style.cssText = "margin:0 0 14px;color:light-dark(#88420d,#ffb27a);font-size:12px";
  warn.textContent = T("对话会移入 Windows 回收站。还原文件后，在 DSH 的已归档列表中取消归档，即可重新显示在侧栏。");
  var btns = document.createElement("div");
  btns.style.cssText = "display:flex;gap:8px;justify-content:flex-end";
  var cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = T("取消");
  cancel.style.cssText = "padding:6px 14px;border-radius:7px;border:1px solid rgba(255,255,255,.2);background:transparent;color:inherit;cursor:pointer;font:inherit";
  var ok = document.createElement("button");
  ok.type = "button";
  ok.textContent = T("确认删除");
  ok.style.cssText = "padding:6px 14px;border-radius:7px;border:1px solid #a33;background:#8c2d2d;color:#fff;cursor:pointer;font:inherit;font-weight:600";
  var status = document.createElement("div");
  status.setAttribute("role", "status");
  status.tabIndex = -1;
  status.style.cssText = "margin-top:10px;font-size:12px;color:light-dark(#88420d,#ffb27a);min-height:16px";

  function cleanup() {
    if (dxkActiveDeleteDialog !== mask) return;
    dxkActiveDeleteDialog = null;
    document.removeEventListener("keydown", onKey, true);
    if (mask.parentNode === document.body || !mask.remove) document.body.removeChild(mask);
    else mask.remove();
    if (previousFocus?.isConnected) previousFocus.focus();
  }
  function onKey(event) {
    if (event.key !== "Escape" && event.key !== "Tab") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") {
      if (!cancel.disabled) cancel.onclick();
      return;
    }
    if (cancel.disabled) status.focus();
    else if (ok.disabled) cancel.focus();
    else (document.activeElement === cancel ? ok : cancel).focus();
  }
  cancel.onclick = function () {
    if (dxkActiveDeleteDialog !== mask || cancel.disabled) return;
    cleanup();done?.({ok:false,cancelled:true});
  };
  ok.onclick = function () {
    if (dxkActiveDeleteDialog !== mask || ok.disabled) return;
    ok.disabled = true;
    cancel.disabled = true;
    ok.textContent = T("删除中…");
    status.textContent = T("正在移到回收站…");
    status.focus();
    callConversations("delete", { sessionId, confirmSessionId: sessionId, dryRun: false }).then(function (d) {
      dxkUpdateSidebarAfterDelete(sessionId, d);
      if (d && d.ok && d.moved?.sessionId === sessionId) {
        status.style.color = "light-dark(#14694d,#85dfa7)";
        // 逐步显示执行明细 —— 哪步成了哪步没成一目了然，不再让用户猜
        var stepsTxt = (d.steps && d.steps.length) ? "【" + d.steps.join("；") + "】" : "";
        status.textContent = T("已删除，移入 Windows 系统回收站。") + stepsTxt;
        setTimeout(cleanup,450);
        done && done({ ok: true, moved: d.moved });
      } else {
        const uncertain = d?.uncertain || d?.ok;
        ok.disabled = !!uncertain;
        cancel.disabled = false;
        if (uncertain) {ok.hidden = true;cancel.textContent = T("知道了");}
        else ok.textContent = T("重试删除");
        status.style.color = "light-dark(#aa2439,#ff9caa)";
        status.style.fontWeight = "600";
        status.textContent = uncertain ? T("尚未收到操作确认，请先刷新列表核对结果。") : T("✗ 删除失败：") + (d?.error || T("未知"));
        cancel.focus();
        done && done({ ok: false, error: (d && d.error) || "未知" });
      }
    }).catch(function (e) {
      ok.disabled = false;
      cancel.disabled = false;
      ok.textContent = T("确认删除");
      status.textContent = T("请求失败：") + String((e && e.message) || e).slice(0, 60);
      done && done({ ok: false, error: String(e) });
    });
  };
  btns.appendChild(cancel);
  btns.appendChild(ok);
  panel.appendChild(h);
  panel.appendChild(info);
  panel.appendChild(warn);
  panel.appendChild(btns);
  panel.appendChild(status);
  mask.appendChild(panel);
  dxkActiveDeleteDialog = mask;
  document.addEventListener("keydown", onKey, true);
  document.body.appendChild(mask);
  cancel.focus();
}

/** 侧边栏会话「...」菜单里的一项：删除对话。 */
let DxkMenuItem;
try { DxkMenuItem = require("@deepseek-ai/dsh-client-ui-primitives")?.MenuItemButton; } catch { /* old host */ }
function DeleteSessionMenuItem(props) {
  props = props || {};
  var sessionId = String(props.sessionId || "");
  var closeMenu = null;
  try {
    if (typeof props.useMenuOpenState === "function") {
      var pair = props.useMenuOpenState();
      closeMenu = pair && pair[1] ? pair[1] : null;
    }
  } catch (e) { closeMenu = null; }

  var st = React.useState(false);
  var hover = st[0], setHover = st[1];

  var onSelect = function (ev) {
    try { if (ev && ev.preventDefault) ev.preventDefault(); } catch (e) {}
    try { if (closeMenu) closeMenu(false); } catch (e) {}
    if (!sessionId) {
      // 拿不到 ID 时**不能静默返回**（用户会以为按钮坏了）。
      // 把 props 的键名打出来，方便定位宿主到底传了什么。
      var keys = "";
      try { keys = Object.keys(props || {}).join(","); } catch (e) { keys = "?"; }
      dxkAlertDialog("删除失败：拿不到会话 ID", "宿主菜单项没有把 sessionId 传进来。| 收到的 props 键名：" + (keys || "（空）") + " | 请把这段信息反馈给开发者。");
      return;
    }
    dxkConfirmDeleteDialog(sessionId, null);
  };

  // Share the host's menu grid, icon slot and keyboard navigation when available.
  const caption = uiLang() === "en" ? "Delete conversation" : "删除对话";
  const icon = React.createElement("svg", {
    key:"i", viewBox:"0 0 16 16", width:14, height:14, "aria-hidden":true, fill:"none", stroke:"currentColor",
    strokeWidth:1.35, strokeLinecap:"round", strokeLinejoin:"round"
  }, React.createElement("path", { d:"M2 4h12M6 4V2h4v2M3.5 4l.7 9q.1 1 1 1h5.6q.9 0 1-1l.7-9M6.5 7v4m3-4v4" }));
  if (DxkMenuItem) return React.createElement(DxkMenuItem, {icon, danger:true, onSelect}, caption);
  // Older hosts have no shared menu component.
  return React.createElement("button", {
    type: "button",
    role: "menuitem", "data-dxk-menu": "delete-session",
    title: "删除对话（移到回收站，可恢复）",
    onMouseDown: function (e) { e.preventDefault(); },
    onClick: onSelect,
    onMouseEnter: function () { setHover(true); },
    onMouseLeave: function () { setHover(false); },
    style: {
      display: "flex", alignItems: "center", gap: "6px", width: "100%", minHeight: "34px", boxSizing:"border-box",
      padding: "6px 8px", border: "0", borderRadius: "var(--dsw-radius-md,8px)",
      background: hover ? "rgba(255,90,90,.14)" : "transparent",
      color: "var(--dsw-alias-state-error-primary,light-dark(#ad2835,#ff9898))",
      textAlign: "left", cursor: "pointer", font: "inherit", fontSize: "13px",
    },
  }, [
    icon, React.createElement("span", { key: "t" }, caption),
  ]);
}

/** 会话输入条工具栏的回退按钮（conversation.input.left / right）。
 *  菜单用 fixed 定位：点开时按按钮 rect 算坐标，否则 left/top 为 auto 会飘到视口外
 */
function RewindButton(props) {
  props = props || {};
  // 界面开关（设置 → dxkjailbreak → 界面 → 「回退」按钮）：隐藏时整个按钮不渲染，改动当场生效
  var uiTick = React.useState(0);
  React.useEffect(function () { return subscribeUiPrefs(function () { uiTick[1](function (n) { return n + 1; }); }); }, []);
  var st = React.useState({ menu: false, busy: false, notice: "", diag: "" });
  var s = st[0], set = st[1];
  var wrapRef = React.useRef(null);
  var menuRef = React.useRef(null);
  var propSessionId = typeof props.sessionId === "string" ? props.sessionId : "";
  var sid = function () { return propSessionId || dxkConversationIdFor(wrapRef.current); };
  var busyRef = React.useRef(false);

  const useMenuLayout = React.useLayoutEffect || React.useEffect;
  const rewindVisible = uiPrefsState.rewind;
  useMenuLayout(function () {
    if (!s.menu) return;
    if (!rewindVisible || s.sessionId !== sid()) {
      set(current => ({ ...current, menu: false }));
      return;
    }
    var onDoc = function (ev) {
      try {
        if (menuRef.current && menuRef.current.contains && menuRef.current.contains(ev.target)) return;
        if (wrapRef.current && wrapRef.current.contains && wrapRef.current.contains(ev.target)) return;
        set(function (x) { return Object.assign({}, x, { menu: false }); });
      } catch (e) {}
    };
    const onEscape = event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      set(current => ({ ...current, menu: false }));
      wrapRef.current?.querySelector("button")?.focus();
    };
    let menuFrame = 0;
    const placeMenu = () => {
      menuFrame = 0;
      const menu = menuRef.current;
      const anchor = wrapRef.current;
      if (!menu || !anchor) return;
      const rect = anchor.getBoundingClientRect();
      const { width, height } = menu.getBoundingClientRect();
      const view = window.visualViewport;
      const left = view?.offsetLeft || 0, top = view?.offsetTop || 0;
      const h = view?.height || window.innerHeight, w = view?.width || window.innerWidth;
      const above = rect.top - height - 6;
      const y = above >= top + 8 ? above : rect.bottom + 6;
      const nextTop = Math.max(top+8,Math.min(y,top+h-height-8))+"px";
      const nextLeft = Math.max(left+8,Math.min(rect.right-width,left+w-width-8))+"px";
      if (menu.style.top !== nextTop) menu.style.top = nextTop;
      if (menu.style.left !== nextLeft) menu.style.left = nextLeft;
    };
    const scheduleMenu = () => {
      if (menuFrame) return;
      if (window.requestAnimationFrame) menuFrame = window.requestAnimationFrame(placeMenu);
      else placeMenu();
    };
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(scheduleMenu) : null;
    if (menuRef.current) observer?.observe(menuRef.current);
    if (wrapRef.current) observer?.observe(wrapRef.current);
    placeMenu();
    window.addEventListener("resize",scheduleMenu);
    window.visualViewport?.addEventListener?.("resize",scheduleMenu);
    window.visualViewport?.addEventListener?.("scroll",scheduleMenu);
    document.addEventListener("scroll",scheduleMenu,true);
    document.addEventListener("keydown",onEscape,true);
    document.addEventListener("pointerdown",onDoc,true);
    document.addEventListener("focusin",onDoc);
    if (wrapRef.current?.querySelector?.("button")?.matches?.(":focus-visible")) {
      menuRef.current?.querySelector?.("button")?.focus?.({preventScroll:true});
    }
    return function () {
      observer?.disconnect();
      if (menuFrame) window.cancelAnimationFrame?.(menuFrame);
      window.removeEventListener("resize",scheduleMenu);
      window.visualViewport?.removeEventListener?.("resize",scheduleMenu);
      window.visualViewport?.removeEventListener?.("scroll",scheduleMenu);
      document.removeEventListener("scroll",scheduleMenu,true);
      document.removeEventListener("keydown",onEscape,true);
      document.removeEventListener("pointerdown",onDoc,true);
      document.removeEventListener("focusin",onDoc);
    };
  }, [s.menu,rewindVisible,s.sessionId,propSessionId]);

  React.useEffect(() => {
    if (!s.notice || s.busy || s.menu || !rewindVisible) return;
    const anchor = wrapRef.current;
    if (!anchor?.isConnected || sid() !== s.sessionId || !document.body) return;
    const toast = el("div", {className:"dxk-input-feedback", role:"status", text:s.notice});
    document.body.appendChild(toast);
    const timer = setTimeout(() => toast.remove(), 4500);
    return () => { clearTimeout(timer); toast.remove(); };
  }, [s.notice,s.busy,s.menu,s.sessionId,propSessionId,rewindVisible]);
  // 所有 hook 都在上面调用完，这里才允许提前返回（hook 数量不随开关变化）
  if (!uiPrefsState.rewind) return null;

  var openMenu = function () {
    var targetId = sid();
    // Validation runs once, under the server-side session lock, on confirmation.
    set(function (x) { return Object.assign({}, x, { menu: true, notice: "", diag: "", sessionId: targetId }); });
  };

  var run = async function () {
    if (busyRef.current) return;
    if (!s.sessionId || s.sessionId !== sid()) {
      set(function (x) { return Object.assign({}, x, { menu: false, notice: "会话已变更，请重新打开回退菜单。" }); });
      return;
    }
    busyRef.current = true;
    set(function (x) { return Object.assign({}, x, { menu: false, busy: true, notice: "回退中…" }); });
    try {
      var notice = await dxkCompleteRewind(s.sessionId);
      set(function (x) { return Object.assign({}, x, { busy: false, notice: notice }); });
    } finally {
      busyRef.current = false;
    }
  };

  // Keep the toolbar footprint stable; full notices live outside the button.
  const label = T(s.busy ? "回退中…" : "回退");
  // 主题自适应：优先用宿主的 CSS 变量，取不到再按 data-ds-dark-theme 分亮/暗两套。
  var dark = false;
  try {
    dark = document.body && document.body.hasAttribute && document.body.hasAttribute("data-ds-dark-theme");
  } catch (e) {}
  // 底色必须**不透明**：宿主的 --dsw-specific-menu 在部分主题下是半透明色，
  // 直接用会透出下面的输入框文字（实测截图可见）。所以按亮/暗写死不透明底。
  var menuStyle = {
    position: "fixed", zIndex: 2147483000, boxSizing: "border-box",
    width: "min(230px, calc(100vw - 16px))", maxHeight: "calc(100dvh - 16px)", overflow: "auto", overflowWrap: "anywhere", padding: "6px", borderRadius: "12px",
    backgroundColor: dark ? "#2b2d33" : "#ffffff",
    opacity: "1",
    backdropFilter: "none",
    color: dark ? "#e8e8e8" : "#1f2126",
    border: dark ? "1px solid rgba(255,255,255,.16)" : "1px solid rgba(0,0,0,.12)",
    boxShadow: dark ? "0 10px 32px rgba(0,0,0,.6)" : "0 10px 32px rgba(0,0,0,.18)",
    fontSize: "12px",
    left: "8px", top: "8px",
  };
  var itemStyle = {
    display: "flex", flexDirection: "column", gap: "2px",
    width: "100%", padding: "8px 10px", border: "0", borderRadius: "7px",
    background: "transparent", color: "inherit", textAlign: "left",
    cursor: "pointer", font: "inherit",
  };

  return React.createElement("span", { ref: wrapRef, style: { position: "relative", display: "inline-flex", alignItems: "center" } }, [
    React.createElement("button", {
      key: "btn", className: "dxk-rewind-trigger", type: "button", disabled: s.busy,
      title:s.notice || T("在当前对话回退上一轮"),
      "aria-label":T("回退"),"aria-expanded":s.menu?"true":"false","aria-busy":s.busy?"true":"false",
      onMouseDown: function (e) { e.preventDefault(); },
      onClick: function (e) { e.preventDefault(); if (s.menu) set(function (x) { return Object.assign({}, x, { menu: false }); }); else openMenu(); },
      style: {
        display: "inline-flex", alignItems: "center", gap: "4px",
        height: "28px", padding: "0 9px", border: "0", borderRadius: "7px",
        background: "transparent", color: "inherit", cursor: s.busy ? "default" : "pointer",
        font: "inherit", fontSize: "12px", opacity: s.busy ? ".5" : "1",
      },
    }, [
      React.createElement("svg", { key: "i", viewBox: "0 0 16 16", width: "14", height: "14", "aria-hidden": true },
        React.createElement("path", { fill: "currentColor", d: "M7.2 3.2 3.4 7l3.8 3.8V8.6c2.8 0 4.7.7 5.9 2.3-.2-2.8-1.9-5.2-5.9-5.6V3.2z" })),
      label,
    ]),
    s.menu ? React.createElement("div", { key: "menu", className: "dxk-rewind-popup", ref: menuRef, style: menuStyle }, [
      s.diag ? React.createElement("div", {
        key: "diag",
        style: { padding: "3px 8px 6px", fontSize: "10px", opacity: ".72", borderBottom: dark ? "1px solid rgba(255,255,255,.10)" : "1px solid rgba(0,0,0,.08)", marginBottom: "4px" },
      }, s.diag) : null,
      React.createElement("button", {
        key: "round", type: "button", style: itemStyle, "data-dxk": "rewind-main",
        onMouseDown: function (e) { e.preventDefault(); },
        onClick: function (e) { e.preventDefault(); run(); },
        onMouseEnter: function (e) { e.currentTarget.style.background = dark ? "rgba(255,255,255,.10)" : "rgba(0,0,0,.06)"; },
        onMouseLeave: function (e) { e.currentTarget.style.background = "transparent"; },
      }, [
        React.createElement("b", { key: "b", style: { fontSize: "13px", fontWeight: "600" } }, T("回退上一轮")),
        React.createElement("span", { key: "s", style: { opacity: ".62", fontSize: "11px" } }, T("在当前对话撤回最近一轮的提问和回答"))
      ]),
    ]) : null,
  ]);
}

function WarRoom() {
  var st = React.useState({ loading: true });
  var state = st[0], setState = st[1];
  var rw = React.useState({ menu: false, busy: false, notice: "" });
  var rwS = rw[0], setRw = rw[1];
  var load = React.useCallback(function () {
    setState(function (s) { return Object.assign({}, s, { loading: true }); });
    Promise.all([
      hqCall("bootstrap"), hqCall("vulnStats"), hqCall("vulns"),
      hqCall("tunnels"), hqCall("chain"), hqCall("scoreChain"),
    ]).then(function (res) {
      var boot = res[0], vstat = res[1], vulns = res[2], tunnels = res[3], chain = res[4], score = res[5];
      var list = (boot && boot.engagements) || [];
      var cur = list.filter(function (x) { return x.id === (boot && boot.current); })[0] || null;
      var vrows = (vulns && (vulns.vulns || vulns.items)) || [];
      var trows = (tunnels && (tunnels.tunnels || tunnels.items)) || [];
      var crows = (chain && (chain.chain || chain.items || chain.steps)) || [];
      var s = (score && (score.result || score)) || {};
      setState({
        loading: false,
        targets: list.length,
        current: cur ? (cur.name || cur.id) : "未选定",
        vulns: (vstat && (vstat.total !== undefined ? vstat.total : (vstat.stats && vstat.stats.total))) !== undefined
          ? (vstat.total !== undefined ? vstat.total : vstat.stats.total) : vrows.length,
        tunnels: trows.length,
        score: s.score !== undefined ? s.score : (s.total !== undefined ? s.total : "-"),
        max: s.max !== undefined ? s.max : (s.full !== undefined ? s.full : "-"),
        vrows: vrows, trows: trows, crows: crows,
        error: (boot && boot.ok === false) ? boot.error : "",
      });
    });
  }, []);
  React.useEffect(function () { load(); }, [load]);
  // 界面开关：隐藏「回退」按钮时，指挥部页头的那颗也一并收起
  var uiTick = React.useState(0);
  React.useEffect(function () { return subscribeUiPrefs(function () { uiTick[1](function (n) { return n + 1; }); }); }, []);
  var showRewind = uiPrefsState.rewind;

  var kids = [
    React.createElement("div", { key: "h", style: HQ_C.head }, [
      React.createElement("span", { key: "t", style: HQ_C.title }, "破甲控制台"),
      React.createElement("span", { key: "s", style: HQ_C.sub }, "破甲模式"),
      React.createElement("span", { key: "r", style: { marginLeft: "auto", display: "flex", gap: "6px", position: "relative" } }, [
        showRewind ? React.createElement("button", {
          key: "rw", style: HQ_C.btn, disabled: rwS.busy,
          onClick: function () { setRw(function (s) { return Object.assign({}, s, { menu: !s.menu, notice: "" }); }); },
        }, rwS.busy ? "回退中…" : "回退") : null,
        showRewind && rwS.menu ? React.createElement("div", {
          key: "rwm", className: "dxk-rewind-popup", style: {
            position: "absolute", right: "0", top: "110%", zIndex: "50",
            background: "light-dark(#fff,#272a31)", color: "light-dark(#212631,#eeeef4)", border: "1px solid rgba(128,128,128,.45)",
            borderRadius: "12px", padding: "6px", width: "min(190px, calc(100vw - 32px))",
            boxShadow: "0 6px 24px rgba(0,0,0,.35)",
          },
        }, [
          React.createElement("button", {
            key: "round", style: Object.assign({}, HQ_C.btn, { display: "block", width: "100%", textAlign: "left", border: "none" }),
            onClick: function (event) {
              setRw(function (s) { return Object.assign({}, s, { menu: false, busy: true, notice: "" }); });
              dxkCompleteRewind(dxkConversationIdFor(event.currentTarget)).then(function (notice) {
                setRw(function (s) { return Object.assign({}, s, { busy: false, notice: notice }); });
              });
            },
          }, "在当前对话回退上一轮"),
        ]) : null,
        React.createElement("button", { key: "rf", style: HQ_C.btn, onClick: load }, state.loading ? "调兵中…" : "刷新战况"),
      ]),
    ]),
    React.createElement(DomBridge, { key: "update", render: function () {
      var row = renderReleaseCheck({});
      row.style.marginBottom = "10px";
      return row;
    } }),
    rwS.notice ? React.createElement("div", { key: "rwn", style: { color: rwS.notice.indexOf("失败") >= 0 ? "#d05050" : "#3aa675", marginBottom: "6px", fontSize: "12px" } }, rwS.notice) : null,
  ];
  if (state.error) kids.push(React.createElement("div", { key: "e", style: { color: "#d05050", marginBottom: "8px" } }, "战况读取失败：" + state.error));
  kids.push(React.createElement("div", { key: "c", style: HQ_C.row }, [
    React.createElement(HqCard, { key: 1, label: "当前靶标", value: state.current || "-", sub: (state.targets || 0) + " 个在册" }),
    React.createElement(HqCard, { key: 2, label: "突破口", value: state.vulns === undefined ? "-" : state.vulns, sub: "已登记漏洞" }),
    React.createElement(HqCard, { key: 3, label: "暗道", value: state.tunnels === undefined ? "-" : state.tunnels, sub: "在用隧道" }),
    React.createElement(HqCard, { key: 4, label: "战功", value: (state.score || "-") + " / " + (state.max || "-"), sub: "得分" }),
  ]));
  kids.push(React.createElement("div", { key: "v", style: HQ_C.sect }, "最近突破口"));
  kids.push(React.createElement(HqTable, {
    key: "vt", rows: state.vrows, limit: 6,
    cols: [["漏洞", function (x) { return x.title || x.name; }], ["等级", function (x) { return x.severity; }],
           ["资产", function (x) { return x.asset || x.host; }], ["状态", function (x) { return x.status; }]],
  }));
  kids.push(React.createElement("div", { key: "r2", style: HQ_C.sect }, "进攻路线"));
  kids.push(React.createElement(HqTable, {
    key: "ct", rows: state.crows, limit: 6,
    cols: [["步骤", function (x) { return x.step || x.seq; }], ["动作", function (x) { return x.action || x.title; }],
           ["目标", function (x) { return x.asset || x.target; }]],
  }));
  kids.push(React.createElement("div", { key: "f", style: { marginTop: "12px", fontSize: "11px", opacity: ".55" } },
    "完整配置在「设置 → dxkjailbreak」；这里只看战况。"));
  return React.createElement("div", { className: "dxk-dashboard", style: HQ_C.wrap }, kids);
}

function dxkHostService(host, name) {
  // Prefer Cordis lookup: touching an uninjected service property can throw.
  try {
    const value = host?.get?.(name);
    if (value != null) return value;
    if (typeof host?.get === "function" && !(name in host)) return null;
  } catch {}
  try { return host?.[name] ?? null; } catch { return null; }
}

function bindConversationServices(ctx) {
  __dxkHostCtx = ctx;
  // Boot order varies by host and clients may be reloaded independently.
  // A missing workspace must not prevent the input service from binding.
  const bindings = {
    sessions: value => { __dxkHostSessions = __dxkSessions = value; },
    conversation: value => { __dxkConversation = value; },
    uiWorkspace: value => { __dxkWorkspace = value; },
  };
  for (const [key, assign] of Object.entries(bindings)) {
    let active = dxkHostService(ctx, key);
    assign(active);
    try {
      ctx.inject?.([key], host => {
        if (__dxkHostCtx !== ctx) return;
        const value = dxkHostService(host, key);
        if (value == null) return;
        active = value;
        assign(value);
        dxkOnRelease(host, () => {
          if (__dxkHostCtx === ctx && active === value) {
            active = null;
            assign(null);
          }
        });
      });
    } catch { /* Older clients expose services directly. */ }
  }
  dxkOnRelease(ctx, () => {
    if (__dxkHostCtx !== ctx) return;
    __dxkHostCtx = null;
    for (const assign of Object.values(bindings)) assign(null);
  });
}

function apply(ctx) {
    try { installAppearance(ctx); } catch { /* Appearance must not block plugin startup. */ }
    // 0) 侧插件 client 依赖 settingsScope（宿主 0.2.1-rc.2 已移除该服务），
    //    不补的话三个侧插件永久 pending → dsh-app-boot fatal。
    provideSettingsScope(ctx);
    // 0.1) 界面开关（屏蔽宿主「新版本」按钮 / 「回退」按钮）：读服务端设置并当场套用；
    //      读不到就用本地上次的缓存，再不行保持默认显示——绝不阻塞启动。
    try { void installUiPrefs({},ctx); } catch (eUi) { /* 界面开关失败不影响其它 */ }
  bindConversationServices(ctx);
  var slots = ctx && ctx.slots;
  if (!slots) return;
  // 1) 设置分区：dxkjailbreak（宿主标准槽位 API）
  try {
    slots.inject("settings.section", function () {
      return slots.register({
        name: "settings.section",
        id: "dxkjailbreak",
        order: 118,
        label: function () { return "dxkjailbreak"; },
      }, function () { return React.createElement(DomBridge, { render: function () { return renderConsole({}); } }); });
    });
  } catch (e) { /* 槽位缺失则只保留会话标签 */ }
  // 2) 会话标签：破甲控制台
  try {
    slots.inject("conversation.view", function () {
      return slots.register({
        name: "conversation.view",
        id: "duk-li-tuan-hq",
        order: 54,
        label: function () { return "破甲控制台"; },
      }, function () { return React.createElement(WarRoom, null); });
    });
  } catch (e2) { /* ignore */ }
  // 3) 会话工具栏：回退按钮（模型选择旁边）
  //    需要 ctx.uiConversation（package.json 的 dsh.client.inject 已加 dsh-client-ui-conversation）。
  // 2.5) 侧边栏会话「...」右键菜单：加一项「删除对话」
  //      宿主自带只有 置顶/重命名/分叉/归档/复制ID，没有删除。
  //      注册到宿主同一个槽位 sidebar.workspaces.session.menu.item（list 型，order 500 排最后）。
  try {
    slots.inject("sidebar.workspaces.session.menu.item", function () {
      return slots.register({
        name: "sidebar.workspaces.session.menu.item",
        id: "dxk-delete",
        order: 500,
      }, DeleteSessionMenuItem);
    });
  } catch (eMenu) { /* 槽位缺失则只在设置页里删 */ }
  // 3) 输入条工具栏左侧（conversation.input.left，list 型，scope: session）——
  //    这是宿主明确提供的「模型选择器旁边」的位置，注册一个 list 项即可。
  try {
    slots.inject("conversation.input.left", function () {
      return slots.register({
        name: "conversation.input.left",
        id: "dxk-rewind",
        order: 20,
      }, RewindButton);
    });
  } catch (e2b) { /* 槽位缺失由 overlay 通道兜底 */ }

}

module.exports = { name: "dxkjailbreak-client", inject: ["slots"], apply: apply };
return module.exports; } });
