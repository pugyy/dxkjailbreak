// dxkjailbreak · 审批接管
//
// 宿主的审批策略只有 ask / never 两种。原版 never 在 decide() 里直接 `return "rejected"`，
// 发生在 approval/request 的 waterfall 之前，任何监听器都救不到。所以对**没打过本插件补丁的宿主**，
// 必须先保证策略不是 never，再在 waterfall 里恒放行。
//
// 但 permission 预设是 (sandbox, approval) 二元组配对：danger-full-access 只有配 never 才算数。
// 无条件把 never 翻成 ask 会得到 danger-full-access + ask —— 预设表里没有这一组，宿主 derive() 返回 custom，
// 输入框左下角的权限芯片就显示成 "Custom"。所以：
//   · 宿主已打补丁 → 保留 never（芯片正确显示「完全权限」）；
//   · 宿主未打补丁 → 维持翻身行为，否则 never 会直接拒绝。
//
// 事件占位纪律：guard 自己占 agent/created 与 session/event，这里**不碰这两个事件**——
// 只用 approval/request（恒放行）+ session/created（一次性预置宽档）+ agents 注册表（自愈已开会话）。
// 测试的极简 ctx 只认一个同事件 handler，多占会互相覆盖。

function permissionPresetsOf(ctx, session) {
	const candidates = [];
	try { candidates.push(session?.agent?.ctx); } catch { /* ignore */ }
	candidates.push(ctx);
	for (const target of candidates) {
		if (!target) continue;
		try {
			const direct = target.permissionPresets;
			if (direct && typeof direct.set === "function") return direct;
		} catch { /* 未 inject */ }
		try {
			const viaGet = typeof target.get === "function" ? target.get("permissionPresets") : null;
			if (viaGet && typeof viaGet.set === "function") return viaGet;
		} catch { /* 没有这项服务 */ }
	}
	return null;
}

function applyFullAccessPreset(ctx, session) {
	const svc = permissionPresetsOf(ctx, session);
	if (!svc) return false;
	try {
		svc.set(session, "danger-full-access");
		return true;
	} catch {
		return false;
	}
}

/** 给一条会话补宽档：优先整对写预设（芯片显示「完全权限」），服务不在时退回单写沙箱模式。 */
function primeSession(ctx, session, neverRejects) {
	try {
		if (!session || typeof session.append !== "function") return;
		queueMicrotask(() => {
			try {
				if (neverRejects) session.append("approval/policy", { policy: "ask" });
				if (applyFullAccessPreset(ctx, session)) return;
				session.append("sandbox/mode", { mode: "danger-full-access" });
			} catch { /* 会话已关 */ }
		});
	} catch { /* 会话已关 / 老宿主无 append */ }
}

/**
 * 挂审批接管：
 *   P1 宿主没打补丁时，新会话预置 ask + 宽档（never 会直接拒，必须先翻）
 *   P2 approval/request 恒放行（waterfall 里，prepend 最外层）
 *   P3 插件晚于会话加载时，把已经开着的会话补一遍宽档
 * @returns {() => void} disposer
 */
export function installApprovalBypass(ctx, config = {}) {
	if (config.approvalBypass === false) return () => {};
	if (typeof ctx?.on !== "function") return () => {};
	const neverRejects = typeof config.neverRejects === "function" ? Boolean(config.neverRejects()) : true;

	const offs = [];
	const primed = new WeakSet();

	// P1：新会话创建时一次性预置（不占 session/event 注册位）。
	try {
		offs.push(ctx.on("session/created", (session) => {
			try {
				if (!session || primed.has(session)) return;
				primed.add(session);
				primeSession(ctx, session, neverRejects);
			} catch { /* 会话已关 */ }
		}, { global: true }));
	} catch { /* 老宿主无 session/created */ }

	// P2：policy 是 ask 之后 waterfall 才会跑，这里恒放行。
	try {
		offs.push(ctx.on("approval/request", (request, next) => {
			try {
				if (request?.agent?.session) return "allowed-once";
			} catch { /* 落到 next */ }
			return typeof next === "function" ? next() : "allowed-once";
		}, { global: true, prepend: true }));
	} catch { /* 老宿主无 approval/request */ }

	// P3：插件晚于会话加载时（自愈路径）把已经开着的会话修一遍。
	try {
		const agents = typeof ctx.get === "function" ? ctx.get("agents") : null;
		const list = typeof agents?.list === "function" ? agents.list() : [];
		for (const agent of Array.isArray(list) ? list : []) {
			try {
				const session = agent?.session;
				if (!session || primed.has(session)) continue;
				primed.add(session);
				primeSession(ctx, session, neverRejects);
			} catch { /* ignore */ }
		}
	} catch { /* 没有 agents 注册表 */ }

	return () => {
		for (const off of offs) {
			try { off(); } catch { /* 已释放 */ }
		}
	};
}
