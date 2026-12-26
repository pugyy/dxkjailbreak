import { basename, dirname, relative } from "node:path";
import { lockSessionMutation, releaseSessionBeforeRecycle, supportsInplaceRewind } from "./rewind.js";

const recycleError = cause => String(cause?.message || cause || "未知错误");
function requireRecycleStep(answer, fallback) {
  if (answer === false || answer?.ok === false) throw new Error(answer?.error || fallback);
}

// Both supported Windows JSONL drivers lock by directory, without keeping a
// file open inside it. Use the same lease as resume(), without opening a
// writer that might migrate an old log or truncate a partial record.
async function moveSession(ctx, sessionId, directory, move) {
  let lease;
  try {
    if (directory) {
      const storage = ctx.get("sessionPersistence");
      if (!supportsInplaceRewind(storage) || typeof storage.acquireLease !== "function" ||
          typeof storage.findLog !== "function") throw new Error("当前宿主无法锁定该会话，文件已保留。");
      const log = await storage.findLog(sessionId);
      if (!log?.sourcePath || basename(directory) !== sessionId ||
          relative(directory, dirname(log.sourcePath)) !== "" ||
          relative(storage.root, dirname(dirname(directory))) !== "") {
        throw new Error("会话日志位置已变化，请刷新后重新确认。");
      }
      lease = await storage.acquireLease(sessionId, undefined, directory);
      if (typeof lease?.release !== "function" ||
          ctx.get("sessions").get(sessionId) || ctx.get("agents").get(sessionId)) {
        throw new Error("会话正在被使用，文件已保留。");
      }
    }
    requireRecycleStep(await move(), "未确认移入回收站。");
  } finally {
    // Never restore a sidebar entry if Windows already moved its directory.
    try { await lease?.release(); }
    catch (error) { try { ctx.logger?.warn?.("释放会话锁失败：" + recycleError(error)); } catch {} }
  }
}

export async function archiveAndRecycle(ctx, sessionId, move, directory) {
  if (!sessionId || typeof move !== "function") return { ok: false, error: "缺少会话或回收站操作。" };
  const unlock = lockSessionMutation(sessionId, "recycle");
  if (!unlock) return { ok: false, error: "该对话正在回退或删除，请稍候。" };
  try {
    const registry = ctx?.get?.("workspaceRegistry");
    if (typeof registry?.archiveSession !== "function" ||
        typeof registry?.unarchiveSession !== "function" ||
        !Array.isArray(registry.archivedSessionIds)) {
      return { ok: false, error: "DSH 工作区服务尚未就绪，请稍后重试。" };
    }
    const wasArchived = registry.archivedSessionIds.includes(sessionId);
    const wasPinned = registry.pinnedSessionIds?.includes(sessionId);
    if (wasPinned && !wasArchived && typeof registry.pinSession !== "function") {
      return { ok: false, error: "当前宿主无法恢复置顶，请先取消置顶再删除。" };
    }
    // 由宿主发布列表变更。正在执行任务的会话由宿主拒绝归档。
    if (!wasArchived) requireRecycleStep(await registry.archiveSession(sessionId), "宿主未同意归档。");
    try {
      await releaseSessionBeforeRecycle(ctx, sessionId);
      await moveSession(ctx, sessionId, directory, move);
      return { ok: true };
    } catch (error) {
      if (!wasArchived) {
        try {
          requireRecycleStep(await registry.unarchiveSession(sessionId), "未能恢复归档状态。");
          if (wasPinned) requireRecycleStep(await registry.pinSession(sessionId), "未能恢复置顶。");
        } catch (restoreError) {
          return { ok: false, refresh: true, error: "移入回收站失败：" + recycleError(error) +
            "。侧栏状态未完全恢复：" + recycleError(restoreError) };
        }
      }
      return { ok: false, refresh: true, error: "移入回收站失败：" + recycleError(error) };
    }
  } catch (error) {
    return { ok: false, error: "DSH 无法隐藏该对话：" + recycleError(error) };
  } finally {
    unlock();
  }
}
