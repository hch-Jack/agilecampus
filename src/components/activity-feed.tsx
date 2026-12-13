"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { dateIn } from "@/lib/time";
import { clearFeedAction, deleteActivityAction, markFeedReadAction } from "@/app/(app)/actions";
import { ConfirmDangerDialog } from "@/components/confirm-danger-dialog";

// 看板拖拽成功后的广播事件：detail 携带动态流 scope（"workbench" 或 "project:<id>"），
// 最新记录模块据此立即未读 +1。scope 字面量与 lib/activity 的 WORKBENCH_SCOPE/projectFeedScope 一致。
export const ACTIVITY_NEW_EVENT = "activity-feed:new";

// 动态行最小结构：工作台/项目流带 taskId/taskTitle（句中内嵌任务链接）；
// 任务页时间线不带这些字段，按「无标题」口径渲染（文案同详情页 activityLine）。
export type ActivityFeedRow = {
  id: string;
  actorName: string;
  type: string;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  createdAt: Date;
  taskId?: string;
  taskTitle?: string;
  projectId?: string;
  projectName?: string;
  /** 团队管理员：删除会从所有人的动态流与库中移除；否则只对自己隐藏 */
  canPurge?: boolean;
};

// 动态行拆成「任务标题前 / 后」两段，标题内嵌为链接：
// 「把「2」的负责人从 未分配 改为 1」「完成了「父任务」的子任务「子A」」。
// 无标题（任务页时间线）时文案与详情页 activityLine 口径一致（重启子任务等）
function feedParts(a: {
  type: string;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  taskTitle?: string;
}): { before: string; after: string } {
  const titled = a.taskTitle != null;
  switch (a.type) {
    case "created":
      return titled ? { before: "创建了任务「", after: "」" } : { before: "创建了任务", after: "" };
    case "field":
      return titled
        ? {
            before: "把「",
            after: `」的${a.field ?? "字段"}从 ${a.oldValue ?? "无"} 改为 ${a.newValue ?? "无"}`,
          }
        : {
            before: "",
            after: `把${a.field ?? "字段"}从 ${a.oldValue ?? "无"} 改为 ${a.newValue ?? "无"}`,
          };
    case "subtask_added":
      return titled
        ? { before: "给「", after: `」添加了子任务「${a.newValue ?? ""}」` }
        : { before: `添加了子任务「${a.newValue ?? ""}`, after: "」" };
    case "subtask_done":
      return titled
        ? { before: "完成了「", after: `」的子任务「${a.newValue ?? ""}」` }
        : { before: `完成了子任务「${a.newValue ?? ""}`, after: "」" };
    case "subtask_reopened":
      return titled
        ? { before: "重启了「", after: `」的子任务「${a.newValue ?? ""}」` }
        : { before: `重启了子任务「${a.newValue ?? ""}`, after: "」" };
    case "subtask_deleted":
      return titled
        ? { before: "删除了「", after: `」的子任务「${a.newValue ?? ""}」` }
        : { before: `删除了子任务「${a.newValue ?? ""}`, after: "」" };
    case "attachment_added":
      return titled
        ? { before: "给「", after: `」上传了附件「${a.newValue ?? ""}」` }
        : { before: `上传了附件「${a.newValue ?? ""}`, after: "」" };
    case "attachment_deleted":
      return titled
        ? { before: "删除了「", after: `」的附件「${a.newValue ?? ""}」` }
        : { before: `删除了附件「${a.newValue ?? ""}`, after: "」" };
    case "document_saved":
      return titled
        ? { before: "在「", after: `」中保存了文档「${a.newValue ?? ""}」` }
        : { before: `保存了文档「${a.newValue ?? ""}`, after: "」" };
    case "document_saved_as":
      return titled
        ? { before: "在「", after: `」中另存为文档「${a.newValue ?? ""}」` }
        : { before: `另存为文档「${a.newValue ?? ""}`, after: "」" };
    case "document_collaboration_changed":
      return titled
        ? { before: "把「", after: `」的协作模式切换为「${a.newValue ?? ""}」` }
        : { before: `把协作模式切换为「${a.newValue ?? ""}`, after: "」" };
    case "document_editor_granted":
      return titled
        ? { before: "在「", after: `」中授予「${a.newValue ?? ""}」编辑权限` }
        : { before: `授予「${a.newValue ?? ""}`, after: "」编辑权限" };
    case "document_editor_revoked":
      return titled
        ? { before: "在「", after: `」中撤销了「${a.newValue ?? ""}」的编辑权限` }
        : { before: `撤销了「${a.newValue ?? ""}`, after: "」的编辑权限" };
    case "approval_requested":
      // 学生把任务提交完成审批（任务此时仍为进行中，没有状态变更动态可看）
      return titled
        ? { before: "提交了「", after: "」的完成审批" }
        : { before: "提交了完成审批", after: "" };
    case "approval_rejected":
      return titled
        ? { before: "驳回了「", after: "」的完成审批" }
        : { before: "驳回了完成审批", after: "" };
    default:
      return titled ? { before: "", after: `：${a.type}` } : { before: "", after: a.type };
  }
}

// 相对时间：传入 now 便于推导；时钟微小偏移自然落入「刚刚」。
// 超过一周就落到具体日期，那个日期要按**用户的**时区写（别用 toLocaleDateString，
// 它取的是宿主进程的时区，容器里就是 UTC）。
//
// 注意「几小时前」这类差值不受时区影响 —— 那是两个时刻相减，本来就没有时区可言。
function fmtRelative(d: Date, now: Date, tz: string): string {
  const s = Math.floor((now.getTime() - d.getTime()) / 1000);
  if (s < 60) return "刚刚";
  if (s < 3600) return `${Math.floor(s / 60)}分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)}小时前`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}天前`;
  return dateIn(tz, d);
}

// 工作台、项目页与任务页共用的「最新记录 / 动态」模块：操作人 + 动作 + 任务链接 + 相对时间。
// 工作台/项目流行带 taskId/taskTitle，句中内嵌任务链接；任务页时间线不带，按无标题口径渲染。
// showProject 控制「项目名:」前缀：工作台跨项目展示需要；项目页全是本项目动态，前缀冗余。
// unreadScope 传入即启用未读角标：不随滚动自动消除，点「标记已读」才清零并上报服务端；
// 未读条目自身也带小红点。列表超高时内部滚动（最长 35vh）。
// clearScope 传入即显示「清除记录」：只清空当前用户自己看到的这条动态流，
// 库内数据与他人视图不动，此后新产生的记录照常显示。
// bumpOnNewRows：任务页没有「拖拽成功」事件源（只有看板才广播 ACTIVITY_NEW_EVENT），
// 开启后改为列表头出现新行即视为新动态、未读 +1——任务页每次改完都会随 action 回流。
// embedded：工作台把它当网格卡片的内容，不再套一层 ac-card 外壳。
// fill：高度交给父容器（卡片可缩放），列表内部滚动，替代固定的 35vh。
export function ActivityFeed({
  activities,
  tz,
  now,
  showProject = false,
  unreadScope,
  unreadCount = 0,
  clearScope,
  title = "最新记录",
  bumpOnNewRows = false,
  embedded = false,
  fill = false,
}: {
  activities: ActivityFeedRow[];
  tz: string;
  now: Date;
  showProject?: boolean;
  unreadScope?: string;
  unreadCount?: number;
  clearScope?: string;
  title?: string;
  bumpOnNewRows?: boolean;
  embedded?: boolean;
  fill?: boolean;
}) {
  const [unread, setUnread] = useState(unreadCount);
  const [clearPending, setClearPending] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const [deletePendingId, setDeletePendingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // 删除 / 清除都走应用内确认弹窗（替代浏览器原生 confirm）
  const [confirm, setConfirm] = useState<
    { kind: "delete"; row: ActivityFeedRow } | { kind: "clear" } | null
  >(null);
  // 自己删掉一条后 router.refresh 会让列表头变化；任务页的 bumpOnNewRows 别把它当成新动态
  const skipBump = useRef(false);
  const router = useRouter();

  // 服务端渲染的未读数变化时（如拖拽后 router.refresh 回流），在渲染期同步本地状态。
  // 官方「props 变化时重置 state」模式，避免 effect 内 setState 的级联渲染。
  // 值不变时不重跑——本地点「标记已读」的乐观清零不受回流干扰。
  const [lastUnreadCount, setLastUnreadCount] = useState(unreadCount);
  if (lastUnreadCount !== unreadCount) {
    setLastUnreadCount(unreadCount);
    setUnread(unreadCount);
  }

  // bumpOnNewRows（任务页）：列表头出现新 id 即视为本页操作产生了新动态，未读 +1。
  // 仅在服务端未读数没变时补偿——变了说明服务端口径已经覆盖，避免同一批新行加两次。
  // 自己删掉一条后列表头也会变，用 skipBump 标记跳过这次「新行」判定。
  const prevHead = useRef(activities[0]?.id ?? null);
  useEffect(() => {
    const headId = activities[0]?.id ?? null;
    const previous = prevHead.current;
    const skipped = skipBump.current;
    prevHead.current = headId;
    skipBump.current = false;
    if (headId === previous) return;
    if (bumpOnNewRows && headId != null && !skipped && lastUnreadCount === unreadCount) {
      setUnread((n) => n + 1);
    }
  }, [activities, bumpOnNewRows, lastUnreadCount, unreadCount]);

  // 看板拖拽成功会广播 ACTIVITY_NEW_EVENT（detail = scope）：
  // 本流的红点立即 +1，不用等 router.refresh 回流（覆盖「标记已读后
  // 立刻拖拽」的 1→1 场景——prop 值没变，单靠上面的渲染期同步不够）
  useEffect(() => {
    if (!unreadScope) return;
    const onNew = (e: Event) => {
      if ((e as CustomEvent<string>).detail === unreadScope) setUnread((n) => n + 1);
    };
    window.addEventListener(ACTIVITY_NEW_EVENT, onNew);
    return () => window.removeEventListener(ACTIVITY_NEW_EVENT, onNew);
  }, [unreadScope]);

  // 手动标记已读：乐观清角标并上报服务端（未登录/非法 scope 服务端静默忽略）
  function handleMarkRead() {
    if (!unreadScope || unread === 0) return;
    setUnread(0);
    void markFeedReadAction(unreadScope);
  }

  function handleDelete(row: ActivityFeedRow) {
    const scope = clearScope ?? unreadScope;
    if (!scope || deletePendingId) return;
    setConfirm({ kind: "delete", row });
  }

  async function doDelete(row: ActivityFeedRow) {
    const scope = clearScope ?? unreadScope;
    if (!scope) return;
    setDeletePendingId(row.id);
    setDeleteError(null);
    skipBump.current = true;
    const res = await deleteActivityAction(row.id, scope);
    setDeletePendingId(null);
    if ("error" in res) {
      skipBump.current = false;
      setDeleteError(res.error);
      return;
    }
    router.refresh();
  }

  function handleClear() {
    if (!clearScope || clearPending) return;
    setConfirm({ kind: "clear" });
  }

  async function doClear() {
    if (!clearScope) return;
    setClearPending(true);
    setClearError(null);
    const res = await clearFeedAction(clearScope);
    setClearPending(false);
    if (res?.error) {
      setClearError(res.error);
      return;
    }
    setUnread(0);
    router.refresh();
  }

  return (
    <section
      className={
        embedded
          ? "dw-activity flex h-full min-h-0 flex-col p-3"
          : fill
            ? "ac-card flex h-full min-h-0 flex-col p-5"
            : "ac-card p-5"
      }
    >
      <div className="flex shrink-0 items-center justify-between gap-3">
        <h2
          className={`flex items-center gap-1.5 font-display font-semibold text-ink ${
            embedded ? "dw-title" : "text-lg"
          }`}
        >
          {title}
          {unread > 0 && (
            <>
              <span
                aria-label={`${unread} 条未读`}
                className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-high px-1 text-[10px] font-semibold tabular-nums text-white"
              >
                {unread > 99 ? "99+" : unread}
              </span>
              <button
                onClick={handleMarkRead}
                className="ac-hit text-xs font-normal text-ink-faint transition-colors hover:text-primary"
              >
                标记已读
              </button>
            </>
          )}
        </h2>
        {clearScope && (
          <button
            onClick={handleClear}
            disabled={clearPending}
            className="ac-hit shrink-0 text-xs text-ink-faint transition-colors hover:text-high disabled:opacity-50"
          >
            {clearPending ? "清除中…" : "清除记录"}
          </button>
        )}
      </div>
      {(clearError || deleteError) && (
        <p className="mt-1 text-xs text-high">{clearError ?? deleteError}</p>
      )}
      {activities.length === 0 ? (
        <p className={`mt-2 text-ink-faint ${embedded ? "dw-body" : "text-sm"}`}>暂无动态</p>
      ) : (
        <ul
          className={`ac-scroll-hidden mt-2 space-y-1.5 overflow-y-auto pr-1 ${
            fill ? "min-h-0 flex-1" : "max-h-[35vh]"
          }`}
        >
          {activities.map((a, i) => {
            const parts = feedParts(a);
            const titled = a.taskTitle != null;
            return (
              <li key={a.id} className={embedded ? "dw-body" : "text-sm"}>
                {showProject && <span className="text-ink-faint">{a.projectName}:</span>}{" "}
                <span className="font-medium text-ink">{a.actorName}</span>{" "}
                <span className="text-ink-soft">
                  {parts.before}
                  {titled && (
                    <Link
                      href={`/projects/${a.projectId}/tasks/${a.taskId}`}
                      className="text-primary underline"
                    >
                      {a.taskTitle}
                    </Link>
                  )}
                  {parts.after}
                </span>{" "}
                <span className={`text-ink-faint ${embedded ? "dw-meta" : "text-xs"}`}>
                  {fmtRelative(a.createdAt, now, tz)}
                </span>
                {/* 新消息红点：未读条目必然排在最前（createdAt 倒序、未读=晚于已读标记），
                    故索引 < unread 即新消息；点「标记已读」后全部消失 */}
                {i < unread && (
                  <span
                    aria-label="新消息"
                    className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-high align-middle"
                  />
                )}
                {(clearScope ?? unreadScope) && (
                  <button
                    type="button"
                    onClick={() => void handleDelete(a)}
                    disabled={deletePendingId === a.id}
                    aria-label="删除这条记录"
                    title={
                      a.canPurge
                        ? "管理员：从所有人的动态流中删除"
                        : "仅从自己的动态流中隐藏"
                    }
                    // 手机上用伪元素外扩点击区（ac-dot-hit），行内占位不变，避免 × 被挤到下一行
                    className="ac-dot-hit relative ml-1.5 align-middle text-xs leading-none text-ink-faint transition-colors hover:text-high disabled:opacity-40"
                  >
                    ×
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDangerDialog
        open={confirm !== null}
        title={confirm?.kind === "clear" ? "清除记录" : "删除记录"}
        confirmLabel={confirm?.kind === "clear" ? "清除全部" : "删除"}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const current = confirm;
          setConfirm(null);
          if (!current) return;
          if (current.kind === "delete") void doDelete(current.row);
          else void doClear();
        }}
      >
        {confirm?.kind === "clear"
          ? "确定清除你看到的全部最新记录吗？只影响你自己的显示，其他成员照常可见；之后新产生的记录会继续显示。"
          : confirm?.row.canPurge
            ? "删除这条记录？会从所有人的动态流中移除，且不可恢复。"
            : "删除这条记录？只会从你自己的动态流里隐藏，其他人仍然可见。"}
      </ConfirmDangerDialog>
    </section>
  );
}
