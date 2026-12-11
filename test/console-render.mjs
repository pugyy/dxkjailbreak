// dxkjailbreak · 设置页渲染冒烟（DS 指出的测试盲区：只测槽位不测"打开设置"）
// 用最小 DOM stub 真跑 renderConsole({})，断言：
//   ① 不因"宿主没注入服务对象"就返回一行错误
//   ② 返回的是完整控制台（含分组/页签/版本行）
//   ③ 初始会发 status 请求（HTTP 或宿主 api），不是 0 请求
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(here, "..");
let pass = 0, fail = 0;
const ok = (l, c, e) => { if (c) { pass++; console.log("ok   " + l); } else { fail++; console.log("FAIL " + l + (e ? " — " + e : "")); } };

const src = fs.readFileSync(path.join(PKG, "client.js"), "utf8");

const mkNode = (tag) => {
  const n = {
    tagName: String(tag).toUpperCase(), children: [], style: {}, dataset: {}, _text: "",
    className: "", value: "", placeholder: "", type: "",
    appendChild(c) { this.children.push(c); return c; },
    replaceChildren(...cs) { this.children = cs; },
    setAttribute(k, v) { if (k === "style") this.style.cssText = v; this[k] = v; },
    showModal() { this.open = true; }, close() { this.open = false; },
    listeners: {}, addEventListener(name, listener) { this.listeners[name] = listener; }, focus() {}, querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  Object.defineProperty(n, "textContent", {
    get() { return this._text; },
    set(v) { this._text = String(v); this.children = []; },
  });
  Object.defineProperty(n, "innerHTML", { get() { return ""; }, set() { this.children = []; } });
  return n;
};
globalThis.document = { createElement: mkNode, createTextNode: (t) => ({ _text: String(t) }) };
globalThis.window = { confirm: () => true };

const methods = [];
// mock 必须按 method 返回对应形状：全返回同一个对象会让「缺字段」的 bug 被掩盖
// preset 请求拿不到 presets 时，前端 r.presets.find 抛 TypeError，
//  而测试先打印 7 passed 再崩，报表误导）。
const MOCK_BY_METHOD = {
  releaseHistory: { ok: true, versions: [{ version: "1.3.2", notes: "" }, { version: "1.3.0", notes: "" }] },
  checkPluginUpdate: { ok: true, state: "available", latestTag: "v1.4", releaseUrl: "https://github.com/pugyy/dxkjailbreak/releases/tag/v1.4" },
  status: { ok: true, version: "fixture", selfcheck: { ok: true } },
  preset: { ok: true, presets: [{ id: "dxkjailbreak", title: "fixture", isDefault: true, isSingleCard: true }], singleCard: "dxkjailbreak", singleCardPresent: true, default: "dxkjailbreak" },
  patches: { ok: true, patches: [], summary: { total: 0, applied: 0, pending: 0, absent: 0, optional: 0 } },
  audit: { ok: true, rows: [] },
  hooks: { ok: true, hooksDenyBypass: true },
  uiPrefs: { ok: true, hideHostUpdate: false, rewind: true },
  profilePlugins: { ok: true, plugins: [] },
  allowOrigin: { ok: true, origins: [] },
  revert: { ok: true, backups: [] },
  memory: { ok: true, rows: [] },
  trace: { ok: true },
  hunter: { ok: true, rows: [] },
  mcp: { ok: true, servers: [] },
  redteam: { ok: true, engagements: [], current: "" },
  promptFile: { ok: true, text: "", path: "" },
  agentsFile: { ok: true, rows: [] },
  repir: { ok: true },
  repair: { ok: true },
  toggle: { ok: true },
  check: { ok: true },
};
globalThis.fetch = async (url, opts) => {
  if (url !== "/dxkjailbreak/console" || opts.method !== "POST") throw new Error("非预期请求");
  const method = JSON.parse(opts.body).method;
  methods.push(method);
  const payload = MOCK_BY_METHOD[method] || { ok: true };
  return { ok: true, status: 200, json: async () => payload };
};

let descriptor;
window.__ModuleLoader__ = { load(value) { descriptor = value; } };
new Function(src)();
const react = {
  createElement: (type, props, children) => ({ type, props: { ...props, children } }),
  useState: initial => [initial, () => {}],
  useEffect: () => {},
  useCallback: fn => fn,
};
const client = descriptor.factory(name => {
  if (name !== "react") throw new Error("非预期模块 " + name);
  return react;
});
let settingsView, hqView;
client.apply({ slots: {
  inject: (_name, register) => register(),
  register(spec, view) {
    if (spec.name === "settings.section") settingsView = view;
    if (spec.name === "conversation.view") hqView = view;
    return () => {};
  },
} });
ok("发布入口注册设置槽位", typeof settingsView === "function");
const root = settingsView().props.render();
ok("实际槽位返回控制台节点", root.className === "dxkjailbreak-console");
await new Promise(resolve => setImmediate(resolve));
const descendants = [];
function visit(node) {
  descendants.push(node);
  for (const child of node.children ?? []) visit(child);
}
visit(root);
ok("三个分组按钮各自存在", ["军械整备", "作战沙盘", "附属"].every(label =>
  descendants.some(n => n.tagName === "BUTTON" && n.textContent === label)));
ok("含有活动页签", descendants.some(n => n.role === "tab" && n["aria-selected"] === "true"));
ok("挂载后只发一次 status", methods.filter(method => method === "status").length === 1);
ok("页面显示响应中的版本", descendants.some(n => n.textContent?.includes("vfixture")));


ok("进入页面不会加载更新记录", !methods.includes("releaseHistory"));
const versionButton = descendants.find(n => n.tagName === "BUTTON" && n.className === "dxk-version");
const historyDialog = descendants.find(n => n.tagName === "DIALOG" && n.className === "dxk-history");
if (versionButton) {
  await versionButton.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
}
ok("点击版本号打开更新记录", historyDialog?.open === true &&
  methods.filter(method => method === "releaseHistory").length === 1);
const historyRows = historyDialog?.children[2].children || [];
ok("最新版本排首位并展开，上一版保持折叠",
  historyRows[0]?.open === "" && historyRows[0].children[0].textContent === "v1.3.2" &&
  historyRows[1]?.open === undefined && historyRows[1]?.children[0].textContent === "v1.3.0");
ok("更新说明正文可渲染（字符串，允许空）", historyRows.length > 0 &&
  historyRows.every(row => typeof row.children[1].textContent === "string"));
if (historyDialog) await historyDialog.children[0].children[1].listeners.click();
ok("关闭按钮收起更新记录", historyDialog?.open === false);

ok("进入页面不会自动检查更新", !methods.includes("checkPluginUpdate"));
const updateButton = descendants.find(n => n.tagName === "BUTTON" && n.textContent === "检查更新");
if (updateButton) {
  const first = updateButton.listeners.click();
  await updateButton.listeners.click();
  await first;
}
ok("设置页检查更新，单次操作只发一次请求", methods.filter(m => m === "checkPluginUpdate").length === 1);
ok("设置页显示发现的新版本", descendants.some(n => n.role === "status" && n.textContent.includes("v1.4")));
// 发行说明链接与「安装更新」按钮是点击检查后才创建的节点：descendants 是点击前的快照，
// 这里重新遍历一次活树（旧断言靠 status.children 活引用才碰巧通过）。
const live = [];
(function visitLive(node) {
  live.push(node);
  for (const child of node.children ?? []) visitLive(child);
})(root);
if (process.env.DXK_DEBUG) {
  console.log("DEBUG live 节点数:", live.length);
  console.log("DEBUG 含 A 的节点:", live.filter((n) => n.tagName === "A").map((n) => `${n.href} | ${n.textContent}`).join(" ; ") || "(无 A)");
  console.log("DEBUG 含安装更新按钮:", live.filter((n) => n.tagName === "BUTTON" && n.textContent === "安装更新").length);
  console.log("DEBUG 所有 span:", live.filter((n) => n.tagName === "SPAN").map((n) => `[${n._text.slice(0, 12)}]children=${n.children?.length}`).join(" ; "));
}
ok("新版提示包含发行说明链接", live.some(n =>
  n.href === "https://github.com/pugyy/dxkjailbreak/releases/tag/v1.4" && n.textContent === "查看发行说明"));
ok("发现新版时提供安装更新按钮（独立于状态区，写状态不会摘掉它）", live.some(n =>
  n.tagName === "BUTTON" && n.textContent === "安装更新"));

const hq = hqView();
const updateBridge = hq.type().props.children.find(node => node?.props?.key === "update");
const hqUpdate = updateBridge?.props.render();
if (hqUpdate) {
  MOCK_BY_METHOD.checkPluginUpdate = { ok: false, error: "连接超时" };
  await hqUpdate.children[0].listeners.click();
}
ok("独立团指挥部显示更新检查失败，可继续重试",
  hqUpdate?.children[1].textContent.includes("连接超时") && !hqUpdate?.children[0].disabled);
if (hqUpdate) {
  MOCK_BY_METHOD.checkPluginUpdate = { ok: true, state: "current", latestTag: "v1.3.2" };
  await hqUpdate.children[0].listeners.click();
}
ok("独立团指挥部重试后显示最新版", hqUpdate?.children[1].textContent.includes("已是最新版"));

// ④ 源码级：loadStatus 必须有 in-flight 去重
{
  const src2 = fs.readFileSync(PKG + "/client.settings.js", "utf8");
  ok("loadStatus 有 in-flight 去重（statusInflight）", /statusInflight/.test(src2));
  const standalone = new Function(src2 + "\nreturn renderConsole;")()({});
  const stack = [standalone];
  const standaloneUpdate = [];
  while (stack.length) {
    const node = stack.pop();
    if (node.tagName === "BUTTON" && node.textContent === "检查更新") standaloneUpdate.push(node);
    stack.push(...(node.children ?? []));
  }
  ok("独立设置页保留相同的检查更新入口", standaloneUpdate.length === 1);
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exitCode = fail ? 1 : 0;

// 异步异常必须算失败：pane 的 render() 是 async，抛错不会走断言框架，
// 旧版会先打印 "N passed" 再崩，退出码 1 但报表看着像全绿。
let asyncFail = 0;
process.on("unhandledRejection", (e) => {
  asyncFail++;
  console.log("  FAIL 未捕获的异步异常：" + String((e && e.message) || e));
});
process.on("uncaughtException", (e) => {
  asyncFail++;
  console.log("  FAIL 未捕获异常：" + String((e && e.message) || e));
});
// 给 pane 的异步 render 一点时间跑完，再判定总结果
setTimeout(() => {
  if (asyncFail) {
    console.log("  ✗ 存在 " + asyncFail + " 个未捕获异常 → 测试判失败");
    process.exitCode = 1;
  } else if (process.exitCode === undefined || process.exitCode === 0) {
    console.log("  ✓ 无未捕获异常");
  }
}, 300);
