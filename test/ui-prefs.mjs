// dxkjailbreak · 界面开关回归（v1.4.4：屏蔽宿主「新版本」按钮 / 「回退」按钮）
// A 段（服务端）：走真实 lib/index.js 的控制台路由，验证 uiPrefs 读写、校验、落盘、审计与 origin 门分档。
// B 段（客户端）：在假 DOM 里加载真实 client.js，验证启动即套用、设置页「界面」页签开关即时生效、
//                多窗口 storage 同步、隐藏规则文本、回退按钮随开关渲染/收起。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(here, "..");
const flush = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 6; i++) await flush(); };

// ───────────────────────── A 段：服务端 ─────────────────────────
{
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dxk-uiprefs-"));
  process.env.DSH_HOME = home;
  process.env.DSH_PROFILE = "desktop";
  const mod = await import(pathToFileURL(path.join(PKG, "lib", "index.js")).href);
  const routes = new Map();
  const ctx = {
    inject: (names, fn) => fn({ effect: (f) => f(), webServer: { register: (spec) => { routes.set(spec.path, spec.handler); return () => {}; } } }),
    get: () => null,
    on: () => {},
  };
  mod.installWebServer(ctx, { enabled: true });
  const consoleRoute = routes.get("/dxkjailbreak/console");
  assert.equal(typeof consoleRoute, "function", "console 路由已注册");

  const call = async (body, headers = {}) => {
    const request = { method: "POST", url: "/dxkjailbreak/console", headers,
      [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body)); } };
    let code = 0, payload = null;
    const response = { writeHead: (c) => { code = c; }, end: (d) => { payload = d ? JSON.parse(d) : null; } };
    try { await consoleRoute(request, response); } catch { /* 路由异常按 500 记 */ }
    return { code: code || 500, payload };
  };
  const LOCAL = { host: "127.0.0.1:5496", origin: "http://127.0.0.1:5496" };
  const PUBLIC = { host: "hq.example.com", origin: "http://hq.example.com" };
  const pick = (r) => ({ ok: r.payload?.ok, hide: r.payload?.hideHostUpdate, rewind: r.payload?.rewind });

  // 预置一份已有 tuning：新开关落盘时不能冲掉别的键
  fs.mkdirSync(path.join(home, "dxkjailbreak"), { recursive: true });
  const tuningFile = path.join(home, "dxkjailbreak", "tuning.json");
  fs.writeFileSync(tuningFile, JSON.stringify({ boost: false, rewind: true, refusalRetry: true, extraPatches: [18] }, null, 2));

  let r = await call({ method: "uiPrefs", args: ["get"] }, { host: LOCAL.host });
  assert.equal(r.code, 200, "uiPrefs get 走通");
  assert.deepEqual(pick(r), { ok: true, hide: false, rewind: true }, "默认：新版本按钮显示、回退按钮显示");

  r = await call({ method: "uiPrefs", args: ["set", { hideHostUpdate: true }] }, { host: LOCAL.host, origin: LOCAL.origin });
  assert.equal(r.code, 200, "set 走通");
  assert.deepEqual(pick(r), { ok: true, hide: true, rewind: true }, "屏蔽后返回新值，回退不受影响");
  let disk = JSON.parse(fs.readFileSync(tuningFile, "utf8"));
  assert.equal(disk.hideHostUpdate, true, "tuning.json 已落盘 hideHostUpdate=true");
  assert.deepEqual({ boost: disk.boost, refusalRetry: disk.refusalRetry, extraPatches: disk.extraPatches, rewind: disk.rewind },
    { boost: false, refusalRetry: true, extraPatches: [18], rewind: true }, "其它 tuning 键原样保留");

  r = await call({ method: "uiPrefs", args: ["get"] }, { host: LOCAL.host });
  assert.deepEqual(pick(r), { ok: true, hide: true, rewind: true }, "get 读到已保存的值");

  r = await call({ method: "uiPrefs", args: ["set", { rewind: false }] }, { host: LOCAL.host, origin: LOCAL.origin });
  assert.deepEqual(pick(r), { ok: true, hide: true, rewind: false }, "隐藏回退按钮：新版本开关保持");
  r = await call({ method: "uiPrefs", args: ["set", { hideHostUpdate: false, rewind: true }] }, { host: LOCAL.host, origin: LOCAL.origin });
  assert.deepEqual(pick(r), { ok: true, hide: false, rewind: true }, "一次恢复两项");

  // 校验：非布尔 / 空 / 未知 action 一律拒
  for (const bad of [{ hideHostUpdate: "true" }, { hideHostUpdate: 1 }, { rewind: "no" }, {}]) {
    r = await call({ method: "uiPrefs", args: ["set", bad] }, { host: LOCAL.host, origin: LOCAL.origin });
    assert.equal(r.payload?.ok, false, "拒绝非法入参 " + JSON.stringify(bad));
  }
  assert.equal(JSON.parse(fs.readFileSync(tuningFile, "utf8")).hideHostUpdate, false, "非法入参不落盘");
  r = await call({ method: "uiPrefs", args: ["bogus"] }, { host: LOCAL.host, origin: LOCAL.origin });
  assert.equal(r.payload?.ok, false, "未知 action 拒绝");

  // 分档：get 是读（公网代理无 Origin 也放行），set 是写（F2 门拦）
  await call({ method: "allowOrigin", args: ["add", { origin: PUBLIC.origin }] }, { host: LOCAL.host, origin: LOCAL.origin });
  r = await call({ method: "uiPrefs", args: ["get"] }, { host: PUBLIC.host, "sec-fetch-site": "none" });
  assert.equal(r.code, 200, "公网代理无 Origin 读放行");
  r = await call({ method: "uiPrefs", args: ["set", { hideHostUpdate: true }] }, { host: PUBLIC.host, "sec-fetch-site": "none" });
  assert.equal(r.code, 403, "公网代理无 Origin 写 403（F2 门）");
  assert.equal(JSON.parse(fs.readFileSync(tuningFile, "utf8")).hideHostUpdate, false, "被拦的写不落盘");

  // 审计：改动进 audit.jsonl
  const auditText = fs.readFileSync(path.join(home, "dxkjailbreak", "audit.jsonl"), "utf8");
  assert.ok(auditText.includes('"key":"hideHostUpdate"') && auditText.includes('"to":true'), "审计记录 hideHostUpdate 改动");
  assert.ok(auditText.includes('"key":"rewind"'), "审计记录 rewind 改动");

  // tuning 读回：只认真正的 true
  const tuning = await import(pathToFileURL(path.join(PKG, "lib", "tuning.js")).href);
  fs.writeFileSync(tuningFile, JSON.stringify({ hideHostUpdate: "true" }));
  assert.equal(tuning.readTuning(home).hideHostUpdate, false, "字符串 \"true\" 不算开启");
  fs.writeFileSync(tuningFile, JSON.stringify({ hideHostUpdate: true }));
  assert.equal(tuning.readTuning(home).hideHostUpdate, true, "布尔 true 算开启");
  assert.equal(tuning.readTuning(path.join(home, "nope")).hideHostUpdate, false, "无文件时取默认 false");

  fs.rmSync(home, { recursive: true, force: true });
  console.log("A 段（服务端）通过：读写 / 校验 / 落盘 / 保留旧键 / 审计 / origin 分档 / 布尔归一");
}

// ───────────────────────── B 段：客户端 ─────────────────────────
{
  const source = fs.readFileSync(path.join(PKG, "client.js"), "utf8").replace(/^\uFEFF/, "");
  // 测试钩子：把内部函数挂到导出上（只改测试内加载的副本，不动磁盘文件）
  const marker = "module.exports = { name: \"dxkjailbreak-client\"";
  const hooked = source.replace(marker,
    "module.exports = { __t: { RewindButton: RewindButton, WarRoom: WarRoom, uiPrefsState: uiPrefsState }, name: \"dxkjailbreak-client\"");
  assert.notEqual(hooked, source, "测试钩子已注入");

  const all = (n) => [n, ...(n.children || []).filter((c) => c && typeof c === "object").flatMap(all)];
  function node(tag) {
    return {
      tag, children: [], attrs: {}, listeners: {}, disabled: false, style: {}, value: "", text: "",
      appendChild(child) { this.children.push(child); return child; },
      replaceChildren(...children) { this.children = children; },
      setAttribute(key, value) { if (key === "style") this.style.cssText = String(value); this.attrs[key] = String(value); this[key] = value; },
      removeAttribute(key) { delete this.attrs[key]; delete this[key]; },
      addEventListener(key, callback) { this.listeners[key] = callback; },
      focus() { this.focused = true; },
      querySelector(selector) {
        const match = selector.match(/^\[([^=]+)="([^"]+)"\]$/);
        return match ? all(this).find((n) => n.attrs[match[1]] === match[2]) : null;
      },
      click() { return this.listeners.click?.({ preventDefault() {}, currentTarget: this }); },
      get textContent() { return this.text + this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join(""); },
      set textContent(value) { this.text = String(value); this.children = []; },
    };
  }
  const doc = {
    head: node("head"), body: node("body"), documentElement: node("html"),
    createElement: node, createTextNode: (text) => ({ text: String(text) }),
    getElementById(id) { return all(this.head).find((n) => n.id === id || n.attrs.id === id) || all(this.body).find((n) => n.id === id || n.attrs.id === id) || null; },
  };
  const storage = new Map();
  const localStorage = { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)) };
  const windowListeners = {};
  const server = { hideHostUpdate: true, rewind: true };
  const calls = [];
  let descriptor;
  const ctx = vm.createContext({
    document: doc, localStorage, console,
    window: {
      __ModuleLoader__: { load(value) { descriptor = value; } },
      addEventListener(key, fn) { windowListeners[key] = fn; },
      confirm: () => true,
    },
    fetch: async (url, opts) => {
      assert.equal(url, "/dxkjailbreak/console", "界面开关只走控制台同源通道");
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (body.method === "status") return { ok: true, status: 200, json: async () => ({ ok: true, version: "test", selfcheck: { ok: true } }) };
      assert.equal(body.method, "uiPrefs", "启动阶段只多发一个 uiPrefs 请求");
      const [action, payload] = body.args;
      if (action === "get") return { ok: true, status: 200, json: async () => ({ ok: true, ...server }) };
      Object.assign(server, payload);
      return { ok: true, status: 200, json: async () => ({ ok: true, ...server }) };
    },
    setTimeout, clearTimeout, setInterval, clearInterval, AbortSignal, URL, Blob,
  });
  vm.runInContext(hooked, ctx);
  const react = {
    createElement: (type, props, ...children) => {
      const flat = children.length === 1 ? children[0] : children;
      return { type, props: { ...(props || {}), children: flat } };
    },
    useState: (initial) => [initial, () => {}],
    useRef: (initial) => ({ current: initial }),
    useEffect: () => {},
    useCallback: (fn) => fn,
  };
  const client = descriptor.factory((name) => { if (name === "react") return react; throw new Error("unexpected require " + name); });
  const registered = {};
  client.apply({ slots: {
    inject: (_name, register) => register(),
    register(spec, view) { if (spec.name === "settings.section") registered.view = view; return () => {}; },
  } });
  await settle();

  const html = doc.documentElement;
  assert.equal(html.attrs["data-dxk-hide-host-update"], "1", "启动时按服务端设置屏蔽（html 带标记属性）");
  const styleNode = doc.getElementById("dxk-host-update-hide");
  assert.ok(styleNode && styleNode.tag === "style", "隐藏规则 style 已注入 head");
  assert.equal(all(doc.head).filter((n) => n.id === "dxk-host-update-hide").length, 1, "style 只注入一次");
  const css = styleNode.textContent;
  for (const needle of [
    '[data-dxk-hide-host-update] [class*="_triggerRow"] button[class$="_indicator"]:not([data-phase])',
    'button[class*="_toggle"][class*="_iconButton"] [role="img"][class$="_badge"]',
    '[class*="_triggerRow"] [aria-label$="%"]',
    '[class*="_triggerRow"] button[aria-label="新版本"]',
    '[class*="_triggerRow"] button[aria-label="安装并重启"]',
    '[class*="_triggerRow"] button[aria-label="Retry update"]',
    'button[class*="_toggle"][class*="_iconButton"] [role="img"][aria-label="Update"]',
  ]) assert.ok(css.includes(needle), "隐藏规则包含 " + needle);
  assert.ok(!css.includes('_indicator"],'), "连接状态灯同样带 _indicator：类名规则必须带 :not([data-phase])");
  assert.equal(JSON.parse(storage.get("dxkjailbreak:uiPrefs")).hideHostUpdate, true, "缓存已写 localStorage");

  // 设置页 → 附属 → 界面
  const root = registered.view().props.render();
  await settle();
  const groupButton = all(root).find((n) => n.attrs?.["aria-pressed"] !== undefined && n.textContent === "附属");
  await groupButton.click();
  await settle();
  const tab = all(root).find((n) => n.attrs?.role === "tab" && n.textContent === "界面");
  assert.ok(tab, "附属分组有「界面」页签");
  await tab.click();
  await settle();
  const panel = all(root).find((n) => n.attrs?.role === "tabpanel");
  const byText = (tag, text) => all(panel).find((n) => n.tag === tag && n.children.length === 0 && n.textContent === text);
  assert.ok(byText("div", "已屏蔽"), "卡片显示「已屏蔽」");
  assert.ok(byText("button", "恢复显示「新版本」按钮"), "屏蔽状态下按钮是「恢复显示」");
  assert.ok(byText("button", "隐藏「回退」按钮"), "回退按钮开关也在同一页签");
  let before = calls.length;
  await byText("button", "恢复显示「新版本」按钮").click();
  await settle();
  assert.ok(calls.slice(before).some((c) => c.method === "uiPrefs" && c.args[0] === "set" && c.args[1].hideHostUpdate === false), "点击恢复 → uiPrefs set hideHostUpdate=false");
  assert.equal(html.attrs["data-dxk-hide-host-update"], undefined, "恢复后标记属性已摘掉（不用重启）");
  assert.ok(byText("div", "显示中"), "卡片即时变为「显示中」");
  assert.ok(byText("button", "屏蔽「新版本」按钮"), "按钮文案变为「屏蔽」");
  before = calls.length;
  await byText("button", "屏蔽「新版本」按钮").click();
  await settle();
  assert.equal(html.attrs["data-dxk-hide-host-update"], "1", "再点屏蔽 → 标记属性回来");
  before = calls.length;
  await byText("button", "隐藏「回退」按钮").click();
  await settle();
  assert.ok(calls.slice(before).some((c) => c.method === "uiPrefs" && c.args[0] === "set" && c.args[1].rewind === false), "点击隐藏回退 → uiPrefs set rewind=false");
  assert.ok(byText("div", "已隐藏"), "回退卡片即时变为「已隐藏」");

  // 多窗口：另一个窗口改了，本窗口靠 storage 事件跟上
  windowListeners.storage({ key: "dxkjailbreak:uiPrefs", newValue: JSON.stringify({ hideHostUpdate: false, rewind: true }) });
  assert.equal(html.attrs["data-dxk-hide-host-update"], undefined, "storage 事件同步：摘掉标记");
  windowListeners.storage({ key: "别的键", newValue: "{}" });
  windowListeners.storage({ key: "dxkjailbreak:uiPrefs", newValue: "{坏 json" });
  assert.equal(html.attrs["data-dxk-hide-host-update"], undefined, "无关键 / 坏值不改变现状");
  windowListeners.storage({ key: "dxkjailbreak:uiPrefs", newValue: JSON.stringify({ hideHostUpdate: true, rewind: false }) });
  assert.equal(html.attrs["data-dxk-hide-host-update"], "1", "storage 事件同步：重新屏蔽");

  // 回退按钮：开关控制渲染（直接改状态，组件每次渲染现读）
  const internals = client.__t;
  const hqButtons = () => internals.WarRoom().props.children[0].props.children[2].props.children.filter(Boolean).map((c) => c.props.key).join(",");
  internals.uiPrefsState.rewind = true;
  assert.equal(internals.RewindButton({}).type, "span", "回退开关开启：输入条按钮渲染");
  assert.equal(hqButtons(), "rw,rf", "回退开关开启：指挥部页头有回退 + 刷新");
  internals.uiPrefsState.rewind = false;
  assert.equal(internals.RewindButton({}), null, "回退开关关闭：输入条按钮不渲染");
  assert.equal(hqButtons(), "rf", "回退开关关闭：指挥部页头的也收起");

  // 服务端不可达：保持默认显示，不抛错（换一个上下文重放启动）
  const doc2 = { head: node("head"), body: node("body"), documentElement: node("html"), createElement: node,
    createTextNode: (text) => ({ text: String(text) }), getElementById: () => null };
  let descriptor2;
  const ctx2 = vm.createContext({
    document: doc2, console, setTimeout, clearTimeout, setInterval, clearInterval, AbortSignal,
    window: { __ModuleLoader__: { load(value) { descriptor2 = value; } } },
    fetch: async () => { throw new Error("网络断了"); },
  });
  vm.runInContext(hooked, ctx2);
  const client2 = descriptor2.factory((name) => { if (name === "react") return react; throw new Error("unexpected require " + name); });
  client2.apply({ slots: { inject: (_n, register) => register(), register: () => () => {} } });
  await settle();
  assert.equal(doc2.documentElement.attrs["data-dxk-hide-host-update"], undefined, "服务端不可达：默认不屏蔽");
  // v1.5.0 外观功能：服务端不可达时降级为内置外观，会注入一条外观样式（合理）——
  // 这里只钉「不注入屏蔽规则」这个本职断言，外观样式放行。
  const styles2 = doc2.head.children.filter((n) => n.tag === "style");
  assert.ok(!styles2.some((n) => n.textContent.includes("data-dxk-hide-host-update")), "服务端不可达：不注入屏蔽规则（外观内置样式允许）");

  console.log("B 段（客户端）通过：启动套用 / 规则文本 / 设置页开关即时生效 / storage 同步 / 回退按钮随开关 / 断网默认");
}

console.log("\nui-prefs 全部通过");
