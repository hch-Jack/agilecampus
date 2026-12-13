"use client";

import { useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { deriveColumns, type BoardColumn, type ColumnPatch } from "@/lib/board-columns";
import type { GroupBy } from "@/lib/board-filters";
import type { TaskPriority } from "@/lib/task-constants";
import { moveTaskAction } from "./actions";
import { TaskCard } from "./task-card";
import { ACTIVITY_NEW_EVENT } from "@/components/activity-feed";
import { CompletionRequestModal } from "@/components/completion-request-modal";
import { columnKeyAt } from "@/lib/board-hit-test";

export type Option = { id: string; name: string };

export type BoardTask = {
  id: string;
  title: string;
  description: string | null;
  completionNote: string | null;
  status: "todo" | "doing" | "done";
  priority: TaskPriority;
  startDate: string | null;
  dueDate: string | null;
  assigneeName: string | null;
  assigneeId: string | null;
  milestoneId: string | null;
  labels: { id: string; name: string; color: string }[];
  /** 完成是否需要审批：false 时学生拖到「已完成」直接完成，不弹完成申请 */
  requireApproval: boolean;
  /** 有未决完成申请：卡片归入「待审批」列（状态仍是 todo/doing） */
  pendingApproval?: { requestId: string; canDecide: boolean };
  /** 直接子任务的进度；无子任务时缺省 */
  subTotal?: number;
  subDone?: number;
};

function Column({
  column,
  tasks,
  projectId,
  canWrite,
  stretch,
  highlight,
}: {
  column: BoardColumn;
  tasks: BoardTask[];
  projectId: string;
  canWrite: boolean;
  /** 状态分组四列在宽屏均分整行；其他分组保持固定宽度横向滚动 */
  stretch?: boolean;
  /** 指针命中兜底：dnd-kit 的 over 在缩放/浮层下可能为空 */
  highlight?: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: column.key });

  return (
    <div
      ref={setNodeRef}
      data-board-column={column.key}
      className={`proj-column proj-board-column min-h-40 shrink-0 space-y-2 p-3 transition-colors max-sm:snap-start ${
        stretch ? "w-72 lg:w-auto lg:min-w-[13rem] lg:flex-1" : "w-72"
      } ${isOver || highlight ? "drop" : ""}`}
    >
      <h3 className={`flex items-center gap-2 text-sm font-semibold ${column.tone}`}>
        {column.label}
        <span className="ac-badge bg-surface text-ink-soft">{tasks.length}</span>
      </h3>
      {tasks.map((t) => (
        <TaskCard key={t.id} task={t} projectId={projectId} canWrite={canWrite} />
      ))}
    </div>
  );
}

export function Board({
  projectId,
  tasks,
  groupBy,
  canWrite,
  viewerRole,
  members,
  milestones,
}: {
  projectId: string;
  tasks: BoardTask[];
  groupBy: GroupBy;
  canWrite: boolean;
  /** 看板访问者在团队里的角色：学生拖到「已完成」要走完成申请弹窗 */
  viewerRole: "admin" | "teacher" | "student";
  members: Option[];
  milestones: Option[];
}) {
  const [, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const [optimisticTasks, moveOptimistic] = useOptimistic(
    tasks,
    (current, move: { taskId: string; patch: ColumnPatch; clearPending?: boolean }) =>
      current.map((t) =>
        t.id === move.taskId
          ? {
              ...t,
              ...move.patch,
              // 待审批卡片拖回待办/进行中 = 撤回申请：同步摘掉派生字段，卡片立即回列
              ...(move.clearPending ? { pendingApproval: undefined } : {}),
            }
          : t,
      ),
  );
  const [activeTask, setActiveTask] = useState<BoardTask | null>(null);
  // 浮层宽度取被拖卡片的实际宽度：状态分组下四列均分，卡片不再是固定 288px
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  // 与工作台看板同一套指针命中：dnd-kit 的 over 在嵌套/缩放下可能为空
  const [overKey, setOverKey] = useState<string | null>(null);
  const dragPointRef = useRef<{ x: number; y: number } | null>(null);
  // 学生拖到「已完成」→ 完成申请弹窗（确认 + 完成情况/附件），任务留在原列
  const [completionTask, setCompletionTask] = useState<BoardTask | null>(null);
  // 桌面：按下移动 4px 即拖（与之前完全一致）。
  // 触屏：长按 250ms 才进入拖拽——手指一按就横滑仍然能滚看板列，不会误触发拖拽。
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }),
  );

  // 拖动中用指针位置驱动列高亮，结束时也用它兜底落列（浮层会盖住指针）
  useEffect(() => {
    if (!activeTask) return;
    let raf = 0;
    const onMove = (e: PointerEvent) => {
      dragPointRef.current = { x: e.clientX, y: e.clientY };
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const p = dragPointRef.current;
        setOverKey(p ? columnKeyAt(p.x, p.y) : null);
      });
    };
    window.addEventListener("pointermove", onMove, true);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onMove, true);
      setOverKey(null);
    };
  }, [activeTask]);

  const columns = deriveColumns(groupBy, { members, milestones });

  function handleDragStart(event: DragStartEvent) {
    const taskId = String(event.active.id);
    const task = optimisticTasks.find((t) => t.id === taskId);
    setActiveTask(task ?? null);
    const node = document.querySelector<HTMLElement>(`[data-task-card-id="${taskId}"]`);
    setDragWidth(node?.offsetWidth || event.active.rect.current.initial?.width || null);
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveTask(null);
    setDragWidth(null);
    const taskId = String(event.active.id);
    const point = dragPointRef.current;
    dragPointRef.current = null;
    const over = event.over?.id ?? (point ? columnKeyAt(point.x, point.y) : null);
    if (!over) return;
    const column = columns.find((c) => c.key === String(over));
    const task = optimisticTasks.find((t) => t.id === taskId);
    // 已在目标列则无须提交
    if (!column || !task || column.matches(task)) return;

    // 审批中的卡片只允许拖回待办/进行中（= 撤回申请）；拖到待审批/已完成不作为
    if (task.pendingApproval && column.patch.status === "done") return;

    // 学生把任务拖到「待审批」或「已完成」：需要审批的才弹完成申请窗，
    // 关掉审批的直接落列完成（拖到「待审批」等同拖到「已完成」）。
    if (
      column.patch.status === "done" &&
      viewerRole === "student" &&
      task.status !== "done" &&
      task.requireApproval
    ) {
      setCompletionTask(task);
      return;
    }

    // 待审批卡拖回待办/进行中：服务端 updateTask 会撤掉未决申请，客户端同步清派生字段
    const clearPending =
      task.pendingApproval != null &&
      column.patch.status !== undefined &&
      column.patch.status !== "done";

    startTransition(async () => {
      setError(null);
      moveOptimistic({ taskId, patch: column.patch, clearPending });
      const res = await moveTaskAction({ taskId, projectId, patch: column.patch });
      if (res?.error) {
        setError(res.error);
        return;
      }
      // 数据回流：新动态进最新记录列表、未读红点立即 +1，不等整页刷新
      window.dispatchEvent(
        new CustomEvent<string>(ACTIVITY_NEW_EVENT, { detail: `project:${projectId}` }),
      );
      router.refresh();
    });
  }

  return (
    <DndContext
      id={`board-${projectId}`}
      sensors={sensors}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
    >
      {error && <p className="text-sm text-high">{error}</p>}
      {/* 手机上给一句操作提示（桌面端不需要，隐藏） */}
      <p className="mb-2 text-xs text-ink-faint sm:hidden">
        左右滑动看各列，长按卡片可拖动
      </p>
      {/* 列数随分组维度而变，故横向滚动而非固定三栏；手机上逐列吸附，滑一列停一列。
          拖拽中临时关掉吸附，否则自动滚动每走一步都会被吸回列边。 */}
      <div
        className={`flex gap-6 overflow-x-auto pb-2 ${
          activeTask ? "max-sm:snap-none" : "max-sm:snap-x max-sm:snap-mandatory"
        }`}
      >
        {columns.map((col) => (
          <Column
            key={col.key}
            column={col}
            tasks={optimisticTasks.filter((t) => col.matches(t))}
            projectId={projectId}
            canWrite={canWrite}
            stretch={groupBy === "status"}
            highlight={overKey === col.key}
          />
        ))}
      </div>
      {completionTask && (
        <CompletionRequestModal
          taskId={completionTask.id}
          projectId={projectId}
          taskTitle={completionTask.title}
          onClose={() => setCompletionTask(null)}
        />
      )}
      {/* 拖拽浮层：与工作台看板一致，portal 到 body，避免被任何祖先 transform 缩放；
          原位卡片留低透明幽灵（样式见 project.css 的 proj-ghost） */}
      {activeTask &&
        typeof document !== "undefined" &&
        createPortal(
          <DragOverlay dropAnimation={null}>
            <div
              className="ac-card proj-card proj-ghost w-72 p-3 text-sm"
              style={dragWidth ? { width: dragWidth } : undefined}
            >
              <p className="font-medium text-ink">{activeTask.title}</p>
              <p className="mt-1 text-xs text-ink-soft">
                {activeTask.assigneeName ?? "未分配"}
                {(activeTask.startDate || activeTask.dueDate) &&
                  ` · ${activeTask.startDate ?? "…"}→${activeTask.dueDate ?? "…"}`}
              </p>
            </div>
          </DragOverlay>,
          document.body,
        )}
    </DndContext>
  );
}
