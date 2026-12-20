import { lockSessionMutation, releaseSessionBeforeRecycle } from "./rewind.js";

const recycleError = cause => String(cause?.message || cause || "未知错误");
function requireRecycleStep(answer, fallback) {
  if (answer === false || answer?.ok === false) throw new Error(answer?.error || fallback);
}
export async function archiveAndRecycle(ctx, sessionId, move) {
  if (!sessionId || typeof move !== "function") return { ok: false, error: "缺少会话或回收站操作。" };
  const registry = ctx?.get?.("workspaceRegistry");
  if (typeof registry?.archiveSession !== "function" ||
      typeof registry?.unarchiveSession !== "function" ||
      !Array.isArray(registry.archivedSessionIds)) {
    return { ok: false, error: "DSH 工作区服务尚未就绪，请稍后重试。" };
  }
  const unlock = lockSessionMutation(sessionId, "recycle");
  if (!unlock) return { ok: false, error: "该对话正在回退或删除，请稍候。" };
  try {
    const wasArchived = registry.archivedSessionIds.includes(sessionId);
    const wasPinned = registry.pinnedSessionIds?.includes(sessionId);
    if (wasPinned && !wasArchived && typeof registry.pinSession !== "function") {
      return { ok: false, error: "当前宿主无法恢复置顶，请先取消置顶再删除。" };
    }
    // 由宿主发布列表变更。正在执行任务的会话由宿主拒绝归档。
    if (!wasArchived) requireRecycleStep(await registry.archiveSession(sessionId), "宿主未同意归档。");
    try {
      await releaseSessionBeforeRecycle(ctx, sessionId);
      requireRecycleStep(await move(), "未确认移入回收站。");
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
