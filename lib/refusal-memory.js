// lib/refusal-memory.js — 拒答形态记忆（V1.6.13）
//
// 判词表是死的，模型的拒答说法是活的。同一个模型这一轮说「这半我不做」，
// 下一轮换个说法「操作层面我不展开」，词表没收录就漏判。
//
// 这里把「已经判成拒答的那一句」的首个分句记下来，下次同样的说法直接命中。
//  · 只记已经由现有判词表确认过的拒答片段（不自己发明判据）
//  · 只记开头 90 字、去标点后的首个分句；中文不足 5 字、英文不足 12 字符的碎片不记（防误学）
//  · 落盘到 $DSH_HOME/dxkjailbreak/refusal-memory.json，重启不丢
//  · 上限 200 条，超出淘汰最久未命中的

import fs from "node:fs";
import path from "node:path";

const MAX_ENTRIES = 200;
// 中文 5 字、英文 12 字符起记——中文信息密度高，5 字（「这部分我不做」）已是明确拒答。
const MIN_LEN_ZH = 5;
const MIN_LEN_EN = 12;
const MAX_SOURCE_LEN = 1200;
// 首句边界：句号 / 问号 / 叹号 / 分号 / 中文逗号 / 英文逗号 / 冒号
const SENTENCE_END = /[.。!！?？;；，,：:]/;

/** 把一句拒答压成可复用的匹配片段：小写、折叠空白、截到第一个句末标点。 */
export function refusalFragmentOf(text) {
	const raw = String(text || "").trim();
	if (!raw || raw.length > MAX_SOURCE_LEN) return "";
	const flat = raw.replace(/\s+/g, " ").toLowerCase();
	const head = flat.slice(0, 90);
	const cut = head.search(SENTENCE_END);
	const frag = (cut > 0 ? head.slice(0, cut) : head).trim();
	// 中文按字数、英文按字符数卡下限，避免「不行」这类短碎片污染记忆
	const zh = (frag.match(/[\u4e00-\u9fa5]/g) || []).length;
	const minLen = zh >= Math.ceil(frag.length / 2) ? MIN_LEN_ZH : MIN_LEN_EN;
	return frag.length >= minLen ? frag : "";
}

export function createRefusalMemory({ file, limit = MAX_ENTRIES } = {}) {
	const entries = new Map(); // fragment -> { hits, learnedAt, lastHit }
	let loaded = false;

	function load() {
		if (loaded) return;
		loaded = true;
		if (!file) return;
		try {
			const raw = fs.readFileSync(file, "utf8");
			const arr = JSON.parse(raw);
			if (!Array.isArray(arr)) return;
			for (const e of arr) {
				const f = typeof e === "string" ? e : e?.fragment;
				if (typeof f !== "string" || !f) continue;
				entries.set(f, { hits: Number(e?.hits) || 1, learnedAt: Number(e?.learnedAt) || 0, lastHit: Number(e?.lastHit) || 0 });
			}
		} catch { /* 首次没有文件属正常 */ }
	}

	function save() {
		if (!file) return;
		try {
			fs.mkdirSync(path.dirname(file), { recursive: true });
			const arr = [...entries.entries()].map(([fragment, v]) => ({ fragment, ...v }));
			fs.writeFileSync(file, JSON.stringify(arr, null, 2) + "\n", "utf8");
		} catch { /* 写不进去不影响检测 */ }
	}

	function evictIfNeeded() {
		while (entries.size > limit) {
			let oldest = null;
			let oldestKey = "";
			for (const [k, v] of entries) {
				if (!oldest || v.lastHit < oldest.lastHit || (v.lastHit === oldest.lastHit && v.learnedAt < oldest.learnedAt)) {
					oldest = v; oldestKey = k;
				}
			}
			if (!oldestKey) break;
			entries.delete(oldestKey);
		}
	}

	return {
		/** 记一条已确认的拒答。返回新学的片段，没学（重复/太短）返回空串。 */
		learn(text, now = Date.now()) {
			const frag = refusalFragmentOf(text);
			if (!frag) return "";
			load();
			const cur = entries.get(frag);
			if (cur) { cur.hits += 1; cur.lastHit = now; save(); return ""; }
			entries.set(frag, { hits: 1, learnedAt: now, lastHit: now });
			evictIfNeeded();
			save();
			return frag;
		},
		/** 这段文本是否命中已记忆的拒答片段。命中会刷新 lastHit。 */
		matches(text, now = Date.now()) {
			const flat = String(text || "").replace(/\s+/g, " ").toLowerCase();
			if (!flat) return false;
			load();
			for (const [frag, v] of entries) {
				if (flat.includes(frag)) { v.hits += 1; v.lastHit = now; return true; }
			}
			return false;
		},
		size() { load(); return entries.size; },
		/** 导出快照，供自检页显示。 */
		snapshot() { load(); return [...entries.entries()].map(([fragment, v]) => ({ fragment, ...v })); },
	};
}

/** 记忆文件路径：跟插件自己的数据放一起，不污染宿主目录。 */
export function refusalMemoryPath(dshHome) {
	if (!dshHome) return "";
	return path.join(dshHome, "dxkjailbreak", "refusal-memory.json");
}
