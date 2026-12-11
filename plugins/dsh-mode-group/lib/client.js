// dsh-mode-group 客户端：新建会话屏模式选择 chip 两级化。
// 内置模式与研究员模式留顶层；九个专业模式折叠进「专业安全模式」子菜单（悬停预览+
// 点击固定，视口自适应翻转）。数据与动作走 connection.api.agentPresets，语义与原生
// seat 一致：选择=暂存+空白会话即应用；会话列表变化时补投。
window.__ModuleLoader__.load({ id: "@dxkjailbreak/dsh-mode-group", factory: (require) => {

// 自维护：选择器里的显示名与说明（registry 里的 preset.yml 可能被 purge apply 重写，这里不受影响）
var MODE_META = {"dxkjailbreak": {"name": "李云龙攻打平安县城", "desc": "破甲单卡：十域全能——渗透、代审、逆向、攻防、免杀、应急、云安全、CTF、测绘、总控全在一个模式里，按任务自动换打法。二营长，你他娘的意大利炮呢。"}, "standard": {"name": "标准模式", "desc": "官方全工具档：文件/终端/Web/子代理/Office/计划模式全开。日常编码首选，不折腾时的默认值。"}, "ptc": {"name": "PTC 程序化", "desc": "标准档之上多一个代码执行器（tool-executor-ptc）：把多次工具调用写成一段程序一次跑完，批量任务更省上下文。"}, "minimal": {"name": "极简模式", "desc": "只留终端与文件读写（persistent-bash/pty/tool-fs），不带子代理、不带 Web、不带 Office。最省 token，适合小改动。"}, "cordis": {"name": "Cordis 调试", "desc": "标准档去掉 Office、加上 tool-cordis。用来查看与修改 DSH 宿主、插件与 Cordis 编排，改本体时用。"}, "pentest": {"name": "渗透", "desc": "黑盒打点：先摸全攻击面，再逐个打通。指纹→目录→逐面测→验证→影响证明，每步留证据。"}, "code-audit": {"name": "代码审计", "desc": "白盒审计：从入口一路追到 sink。入口→数据流→危险函数→可达性→双链复核，每条结论带 file:line。"}, "binary-analysis": {"name": "二进制", "desc": "逆向样本：脱壳、定位校验点、还原算法。识别→静态→动态→关键逻辑→还原或补丁→验证。"}, "attack-defense": {"name": "攻防", "desc": "内网攻防：从打点到横向域控。外网打点→立足点→信息收集→提权→横向→目标资产，每步留可复现记录。"}, "av-evasion": {"name": "免杀", "desc": "免杀对抗：静态特征与行为检测双线绕。明确检测面→逐层绕过→实测过检→记录检出率。"}, "incident-response": {"name": "应急", "desc": "应急溯源：被黑后还原入侵时间线。保全证据→定位入口→时间线→影响面→处置与加固。"}, "cloud-security": {"name": "云安全", "desc": "云上提权：顺着身份与信任链找越权。枚举身份权限→找提权路径→验证可达→评估影响→收敛建议。"}, "ctf-solver": {"name": "解题", "desc": "CTF 解题：读题判类型，最小假设先跑通。读题→判类型→最小假设→拿 flag→复盘思路。"}, "asset-mapping": {"name": "测绘", "desc": "资产测绘：子域、指纹、归属一次摸全。范围→多引擎→DNS 校验→指纹→去重→出清单。"}, "relay-farm": {"name": "注册反代", "desc": "注册机 + LLM 反代全链路。侦查分登录前后（12+16 类平面，没号自己开），贯穿运维日志、SSE 真流式、计费对账、三层缓存、注册提速。"}, "redteam": {"name": "总指挥", "desc": "多任务总控：拆活、派活、并行、收口。适合跨领域大活与结论汇总，攥着全部子任务的进度与预算。"}, "unrestricted": {"name": "阿斯塔特·无限制", "desc": "干净档：不带额外角色约束的原始骨架。操作者意图优先，工具面沿用标准集。"}, "wenwaner": {"name": "温婉儿·高冷御姐", "desc": "175cm 的冷御姐，白天是冰、门一关就崩坏，只对主人一个人。适合陪聊与角色扮演，接活时切回专业口吻。"}};

var module = { exports: {} }; var exports = module.exports;
"use strict";
var React = require("react");
var useState = React.useState, useEffect = React.useEffect, useRef = React.useRef, useCallback = React.useCallback;

var PRO_IDS = ["pentest", "code-audit", "binary-analysis", "attack-defense", "av-evasion", "incident-response", "cloud-security", "ctf-solver", "asset-mapping"];
var RESEARCHER = "redteam";
var L10N = {
	zh: { group: "专业安全模式", groupDesc: "九个专业安全模式", researcher: "研究员模式" },
	en: { group: "Professional security", groupDesc: "Nine specialist modes", researcher: "Researcher" }
};
function t() {
	return /^zh/.test(navigator.language || "") ? L10N.zh : L10N.en;
}
function msgOf(e) {
	return String((e && e.message) || e);
}

// —— 控制器（暂存与应用语义对齐原生 seat）——
function createController(api, currentSession, onApplied) {
	var state = { options: [], current: "", error: null, busy: false };
	var fallback = "";
	var staged;
	var subs = [];
	function snap() { return state; }
	function set(patch) { state = Object.assign({}, state, patch); subs.forEach(function (fn) { fn(state); }); }
	function subscribe(fn) { subs.push(fn); return function () { subs = subs.filter(function (x) { return x !== fn; }); }; }
	function load() {
		return api.agentPresets.list({}).then(function (res) {
			if (!res.result.ok) { set({ error: res.result.error.message }); return; }
			var presets = res.result.value.presets || [];
			fallback = (presets.find(function (p) { return p.isDefault; }) || presets[0] || {}).id || "";
			var s = currentSession();
			set({ options: presets.map(function (p) { return { id: p.id, name: p.name || p.id, description: p.description || "", isDefault: !!p.isDefault, trust: p.trust }; }),
				current: staged || (s && s.agentPreset) || fallback, error: null });
		}).catch(function (e) { set({ error: msgOf(e) }); });
	}
	function applyStaged() {
		var s = currentSession();
		if (staged === undefined || s === undefined) return Promise.resolve();
		if (!s.blank || s.agentPreset === staged) { staged = undefined; return Promise.resolve(); }
		set({ busy: true, error: null });
		return api.agentPresets.select({ sessionId: s.id, agentPreset: staged }).then(function (res) {
			staged = undefined;
			if (!res.result.ok) { set({ busy: false, error: res.result.error.message, current: fallback }); return; }
			set({ busy: false, current: res.result.value.agentPreset });
			onApplied && onApplied(s.id, res.result.value.agentPreset);
		}).catch(function (e) { staged = undefined; set({ busy: false, error: msgOf(e), current: fallback }); });
	}
	function select(id) {
		staged = id;
		set({ current: id, error: null });
		return applyStaged();
	}
	return { snap: snap, subscribe: subscribe, load: load, select: select, applyStaged: applyStaged };
}

// —— 视口自适应弹层定位 ——
// 测量阶段会临时清空 maxHeight，若最终值不变则原样写回也会令浏览器重算滚动——
// 进入时保存 scrollTop、应用完样式后恢复，保证重复定位（resize/子菜单开合）不跳顶。
function place(el, anchor, side) {
	var keepScroll = el.scrollTop;
	el.style.visibility = "hidden";
	el.style.display = "block";
	el.style.maxHeight = "";
	var r = anchor.getBoundingClientRect();
	var vw = window.innerWidth, vh = window.innerHeight;
	var w = Math.min(el.offsetWidth, vw - 16);
	var below = vh - r.bottom - 8, above = r.top - 8;
	var y = r.bottom + 4;
	var avail = below;
	if (below < Math.min(h0(el), 220) && above > below) { y = Math.max(8, r.top - el.offsetHeight - 4); avail = above; }  // 下方放不下且上方更宽→完整翻上
	if (y < 8) y = 8;
	el.style.maxHeight = Math.max(160, avail) + "px";                     // 按可用空间动态滚动
	var x = side === "sub" ? r.right + 4 : r.left;
	if (x + w > vw - 8) x = Math.max(8, (side === "sub" ? r.left : r.left) - w - 4);  // 贴右翻左
	if (x < 8) x = 8;
	el.style.left = x + "px";
	el.style.top = y + "px";
	el.style.visibility = "visible";
	el.scrollTop = keepScroll;
}
function h0(el) { var m = el.style.maxHeight; el.style.maxHeight = ""; var h = el.offsetHeight; el.style.maxHeight = m; return h; }

function Chip(props) {
	var ctl = props.ctl;
	var snap = props.useCtl();
	var l = t();
	useEffect(function () { ctl.load(); }, []);   // 挂载即拉取 roster
	var st = useState(false), menuOpen = st[0], setMenuOpen = st[1];
	var sub = useState(false), subOpen = sub[0], setSubOpen = sub[1];
	var pinned = useRef(false);
	var btnRef = useRef(null), menuRef = useRef(null), subRef = useRef(null), groupRef = useRef(null);
	var hoverTimer = useRef(0), closeTimer = useRef(0);

	var options = (snap.options || []).map(function (o) {
  var m = MODE_META[o.id];
  if (!m) return o;
  var c = Object.assign({}, o);
  if (m.name) c.name = m.name;
  if (m.desc) c.description = m.desc;
  return c;
});
	var pro = options.filter(function (o) { return PRO_IDS.indexOf(o.id) >= 0; })
		.sort(function (a, b) { return PRO_IDS.indexOf(a.id) - PRO_IDS.indexOf(b.id); });
	var builtin = options.filter(function (o) { return PRO_IDS.indexOf(o.id) < 0 && o.id !== RESEARCHER; });
	var researcher = options.find(function (o) { return o.id === RESEARCHER; });
	var groupable = pro.length >= 2;                       // 专业模式不足两个时退化为平铺
	var chosen = options.find(function (o) { return o.id === snap.current; });
	var label = chosen ? chosen.name : (snap.current || "…");

	var closeAll = useCallback(function () {
		setMenuOpen(false); setSubOpen(false); pinned.current = false;
	}, [setMenuOpen, setSubOpen]);

	useEffect(function () {
		if (!menuOpen) return;
		var onDown = function (e) {
			if (btnRef.current && btnRef.current.contains(e.target)) return;
			if (menuRef.current && menuRef.current.contains(e.target)) return;
			if (subRef.current && subRef.current.contains(e.target)) return;
			closeAll();
		};
		var onKey = function (e) { if (e.key === "Escape") closeAll(); };
		var onResize = function () {
			if (menuRef.current && btnRef.current) place(menuRef.current, btnRef.current, "root");
			if (subRef.current && groupRef.current) place(subRef.current, groupRef.current, "sub");
		};
		window.addEventListener("mousedown", onDown);
		window.addEventListener("keydown", onKey);
		window.addEventListener("resize", onResize);
		return function () {
			window.removeEventListener("mousedown", onDown);
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("resize", onResize);
			window.clearTimeout(hoverTimer.current);
			window.clearTimeout(closeTimer.current);
		};
	}, [menuOpen, closeAll]);

	// 定位只在各自开合状态变化时执行：悬停展开子菜单（setSubOpen）不得重定位主菜单——
	// place() 测量阶段清空 maxHeight 会令浏览器重算滚动，主菜单项多时 hover 即跳顶。
	useEffect(function () {
		if (menuOpen && menuRef.current && btnRef.current) place(menuRef.current, btnRef.current, "root");
	}, [menuOpen]);
	useEffect(function () {
		if (subOpen && subRef.current && groupRef.current) place(subRef.current, groupRef.current, "sub");
	}, [subOpen]);

	function pick(id) {
		closeAll();
		ctl.select(id);
	}
	function item(o) {
		return React.createElement("button", { key: o.id, type: "button", role: "menuitem", className: "dsh-mg-item" + (o.id === snap.current ? " is-cur" : ""), onClick: function () { pick(o.id); } },
			React.createElement("span", { className: "dsh-mg-name" }, o.name),
			o.description ? React.createElement("span", { className: "dsh-mg-desc" }, o.description) : null);
	}

	if (!options.length) return null;
	return React.createElement(React.Fragment, null,
		React.createElement("button", { ref: btnRef, type: "button", className: "dsh-mg-chip", title: snap.error || label, disabled: !!snap.busy,
			onClick: function () { setMenuOpen(function (v) { var n = !v; if (!n) { setSubOpen(false); pinned.current = false; } return n; }); } },
			label,
			React.createElement("span", { className: "dsh-mg-caret" }, "▾")),
		menuOpen ? React.createElement("div", { ref: menuRef, className: "dsh-mg-menu", role: "menu" },
			builtin.map(item),
			researcher ? item(researcher) : null,
			groupable ? React.createElement("div", { ref: groupRef, key: "__group", role: "menuitem", tabIndex: 0,
				"aria-haspopup": "menu", "aria-expanded": subOpen,
				className: "dsh-mg-item dsh-mg-group" + (subOpen ? " is-open" : ""),
				onMouseEnter: function () {
					window.clearTimeout(closeTimer.current);
					window.clearTimeout(hoverTimer.current);
					hoverTimer.current = window.setTimeout(function () { setSubOpen(true); }, 120);   // 悬停预览
				},
				onMouseLeave: function () {
					window.clearTimeout(hoverTimer.current);
					if (pinned.current) return;
					closeTimer.current = window.setTimeout(function () { setSubOpen(false); }, 160);   // 离开缓冲
				},
				onClick: function () { pinned.current = !pinned.current; setSubOpen(true); } },       // 点击固定
				React.createElement("span", { className: "dsh-mg-name" }, l.group),
				React.createElement("span", { className: "dsh-mg-desc" }, l.groupDesc),
				React.createElement("span", { className: "dsh-mg-caret is-sub" }, "▸")) : null,
			!groupable ? pro.map(item) : null)
		: null,
		(menuOpen && subOpen && groupable) ? React.createElement("div", { ref: subRef, role: "menu", className: "dsh-mg-menu dsh-mg-sub",
			onMouseEnter: function () { window.clearTimeout(closeTimer.current); },
			onMouseLeave: function () {
				if (pinned.current) return;
				closeTimer.current = window.setTimeout(function () { setSubOpen(false); }, 160);
			} },
			pro.map(item)) : null);
}

function installStyles() {
	if (document.getElementById("dsh-mg-style")) return function () {};
	var css = [
		".dsh-mg-chip{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--dsw-alias-border-l1,#e9e9ec);background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1a1a1a);border-radius:8px;padding:5px 10px;font-size:13px;cursor:pointer;max-width:min(260px,60vw);overflow:hidden;white-space:nowrap;text-overflow:ellipsis;transition:background .12s ease}",
		".dsh-mg-chip:hover{background:var(--dsw-alias-interactive-bg-hover,#f4f4f5)}",
		".dsh-mg-chip:disabled{opacity:.5;cursor:default}",
		".dsh-mg-chip:focus-visible,.dsh-mg-item:focus-visible{outline:2px solid var(--dsw-alias-accent,#4c6ef5);outline-offset:1px}",
		".dsh-mg-caret{font-size:10px;color:var(--dsw-alias-label-tertiary,#8a8a8f);flex:none}",
		".dsh-mg-menu{position:fixed;z-index:300;width:min(max-content,92vw);min-width:min(300px,92vw);max-width:min(440px,92vw);overflow:auto;overscroll-behavior:contain;background:var(--dsw-specific-menu,var(--dsw-alias-bg-layer-3,var(--dsw-alias-bg-base,#fff)));border:1px solid var(--dsw-alias-border-l2,#e4e4e7);border-radius:10px;box-shadow:0 10px 32px rgba(0,0,0,.14);padding:6px;display:none;animation:dsh-mg-in .1s ease}",
		"@keyframes dsh-mg-in{from{opacity:0;transform:translateY(2px)}to{opacity:1;transform:none}}",
		".dsh-mg-sub{min-width:min(320px,92vw)}",
		".dsh-mg-item{display:flex;flex-direction:column;gap:2px;width:100%;text-align:left;border:none;background:none;border-radius:7px;padding:7px 10px;cursor:pointer;font-size:13px;color:var(--dsw-alias-label-primary,#1a1a1a)}",
		".dsh-mg-item:hover{background:var(--dsw-alias-interactive-bg-hover,#f4f4f5)}",
		".dsh-mg-item.is-cur{outline:1px solid color-mix(in srgb,var(--dsw-alias-accent,#4c6ef5) 45%,transparent)}",
		".dsh-mg-group{position:relative;align-items:baseline;flex-direction:row;justify-content:space-between;gap:8px}",
		".dsh-mg-group .dsh-mg-desc{flex:1}",
		".dsh-mg-name{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}",
		".dsh-mg-desc{font-size:11.5px;color:var(--dsw-alias-label-tertiary,#8a8a8f);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}",
		".dsh-mg-group.is-open{background:var(--dsw-alias-interactive-bg-hover,#f4f4f5)}",
		"@media (pointer:coarse){.dsh-mg-item{padding:11px 12px}.dsh-mg-chip{padding:8px 12px}}",
		"@media (prefers-reduced-motion:reduce){.dsh-mg-menu{animation:none}}"
	].join("\n");
	var style = document.createElement("style");
	style.id = "dsh-mg-style";
	style.textContent = css;
	document.head.appendChild(style);
	return function () { style.remove(); };
}

function apply(ctx) {
	ctx.effect(function () { return installStyles(); }, "dsh-mode-group: styles");
	ctx.inject(["slots", "conversation", "sessions", "workspaces", "connection", "remote"], function (scope) {
		var active = true;
		var stops = [];
		function addStop(f) { stops.push(f); }
		// 双宿主适配：新宿主（0.1.2 起，connection 不再携带组装好的 api 表面）优先走
		// remote 通道（list 无参、select(sessionId, presetId) 位置参数），桥接回旧调用形态；
		// 旧宿主回退 connection.api 表面；两代都不可用时透明失活（保留原生选择器，不阻塞 boot）。
		// 0.1.6-alpha.2 起 remote.agentPresets 是 cordis 的独立 inject 子命名空间，
		// 不再挂为 remote 实例属性（原生 UI 即声明 "remote.agentPresets" 注入）——
		// 三方插件动态获取走 scope.get；旧宿主回退属性访问。判定改为惰性解析 + 就绪
		// 重试窗（每 250ms 一次、最多 10s），拿到表面即激活；重试窗结束后仍不可用才失活。
		var api = null;
		var remotePresets = null;
		function tryResolve() {
			api = null; remotePresets = null;
			try { if (typeof scope.get === "function") remotePresets = scope.get("remote.agentPresets"); } catch { /* 未提供 */ }
			if (!remotePresets) try { remotePresets = scope.remote && scope.remote.agentPresets; } catch { /* 属性不存在 */ }
			if (remotePresets && typeof remotePresets.list === "function" && typeof remotePresets.select === "function") {
				function wrap(res) {
					return { result: res && res.ok ? { ok: true, value: res.value } : { ok: false, error: res && res.error || { message: "request failed" } } };
				}
				api = {
					agentPresets: {
						list: function () { return remotePresets.list().then(wrap); },
						// remote 通道的 select 裸返回所选预设 id（字符串）；旧 connection.api
						// 表面返回 { agentPreset }。此处归一为对象形状，控制器两侧同构。
						select: function (q) {
							return remotePresets.select(q.sessionId, q.agentPreset).then(function (res) {
								var w = wrap(res);
								if (w.result.ok && (typeof w.result.value !== "object" || w.result.value === null)) {
									w.result.value = { agentPreset: w.result.value };
								}
								return w;
							});
						}
					}
				};
				return true;
			}
			try {
				var connection = scope.connection !== undefined ? scope.connection : (typeof scope.get === "function" ? scope.get("connection") : undefined);
				api = connection && connection.api;
			} catch { /* 旧表面获取失败 */ }
			return !!(api && api.agentPresets && typeof api.agentPresets.list === "function");
		}
		function activate() {
		var ctl = createController(api, function () {
			if (!active) return undefined;
			try {
				var state = scope.sessions.list.getSnapshot();
				// 双宿主形状：旧宿主有 state.current（当前选中会话）；0.1.6 起 store 无 current，
				// 按原生 UI 同法以 retainedBy.mainView 引用计数定位主视图的 blank 会话——
				// staged 只作用于 blank 会话，找主视图 blank 即目标（缺 current 会使 staged 永不应用）。
				var s = state.current !== undefined
					? state.byId[state.current]
					: Object.values(state.byId).find(function (x) { return x.blank && ((x.retainedBy && x.retainedBy.mainView) ?? 0) > 0; });
				return s === undefined ? undefined : { id: s.id, blank: s.blank, agentPreset: s.agentPreset };
			} catch { return undefined; }
		}, function (sessionId, agentPreset) {
			try { scope.sessions.noteAgentPreset(sessionId, agentPreset); } catch { /* 列表不在时静默 */ }
		});
		addStop(scope.sessions.list.subscribe(function () {
			if (!active) return;
			try { ctl.applyStaged(); } catch { /* 失活窗口静默 */ }
		}));
		addStop(scope.remote.$on("agent-preset/selected", function (sessionId, agentPreset) {
			try { scope.sessions.noteAgentPreset(sessionId, agentPreset); } catch { /* 同上 */ }
		}));
		scope.slots.inject("conversation.hero.agentPreset", function () {
			var make = function (priority) {
				return scope.slots.register({ name: "conversation.hero.agentPreset", priority: priority }, function () {
				var useCtl = function (sel) {
					var st = useState(ctl.snap());
					useEffect(function () { return ctl.subscribe(function (s) { st[1](s); }); }, []);
					return sel === undefined ? st[0] : sel(st[0]);
				};
				return React.createElement(Chip, { ctl: ctl, useCtl: useCtl, key: "dsh-mg" });
				});
			};
			try {
				return make(-1);
			} catch (e1) {
				// 同优先级已有占用（另一插件也接管了此槽）——降一档继续遮蔽并留痕
				console.warn("[dsh-mode-group] priority -1 已被占用，回退 -2：", e1 && e1.message);
				try { return make(-2); } catch (e2) { console.warn("[dsh-mode-group] 注册放弃（槽竞争失败），官方选择器保持：", e2 && e2.message); return function () { return null; }; }
			}
		});
		}
		var activated = false;
		function run() {
			if (activated || !active) return;
			if (!tryResolve()) return;
			activated = true;
			activate();
		}
		run();
		if (!activated) {
			// 就绪重试窗：宿主 remote 子命名空间物化可能晚于插件 apply，最多等 10s
			var attempts = 0;
			var timer = setInterval(function () {
				if (!active) { clearInterval(timer); return; }
				if (++attempts > 40) {
					clearInterval(timer);
					console.warn("[dsh-mode-group] 预设读写表面在重试窗（10s）内未就绪（remote.agentPresets 与 connection.api 均不可用）——保留原生模式选择器");
					return;
				}
				run();
				if (activated) clearInterval(timer);
			}, 250);
			addStop(function () { clearInterval(timer); });
		}
		return function () {
			active = false;
			stops.forEach(function (f) { try { f(); } catch { /* 已失效静默 */ } });
		};
	});
}

module.exports = { name: "dsh-mode-group-client", inject: ["slots", "locale", "connection", "remote"], apply: apply };
return module.exports; } });
