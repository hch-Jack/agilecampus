"use client";

import { Modal } from "./modal";
import { TOUR_STEP_COUNTS, type TourVariant } from "./tutorial-tour";

/**
 * 新手教程欢迎页：首次登录自动弹出，也可从「设置 → 新手教程」重新打开。
 * 提供「完整版」「快速版」两种引导，也可以直接跳过交给 TutorialTour 用 driver.js 逐页高亮讲解。
 */
export function TutorialModal({
  onStart,
  onClose,
}: {
  onStart: (variant: TourVariant) => void;
  onClose: () => void;
}) {
  return (
    <Modal title="新手教程" onClose={onClose}>
      <div className="px-6 pb-6 pt-2 text-center">
        <span
          aria-hidden
          className="mx-auto grid h-14 w-14 place-items-center rounded-[1.1rem] bg-primary-soft text-primary"
        >
          <svg
            viewBox="0 0 24 24"
            className="h-7 w-7"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z" />
            <path d="M19 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z" />
          </svg>
        </span>
        <h2 className="font-display mt-4 text-xl font-semibold text-ink">
          欢迎来到 AgileCampus！
        </h2>
        <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-ink-soft">
          准备好开始探索了吗？可以选择完整版逐项了解全部功能，也可以先用快速版上手常用操作。
        </p>
        <div className="mx-auto mt-6 flex w-full max-w-[19rem] flex-col gap-2.5">
          <button
            type="button"
            onClick={() => onStart("full")}
            className="ac-btn w-full flex-col gap-0.5 px-4 py-2.5"
          >
            <span className="text-sm font-semibold">完整版教程</span>
            <span className="text-[11px] font-normal opacity-85">
              共 {TOUR_STEP_COUNTS.full} 步 · 全面了解全部功能
            </span>
          </button>
          <button
            type="button"
            onClick={() => onStart("quick")}
            className="ac-btn-ghost w-full flex-col gap-0.5 rounded-field border border-primary/35 px-4 py-2.5 text-primary hover:border-primary/60 hover:bg-primary-soft"
          >
            <span className="text-sm font-semibold">快速版教程</span>
            <span className="text-[11px] font-normal text-ink-soft">
              共 {TOUR_STEP_COUNTS.quick} 步 · 工作台、项目任务、资源库与 AI 助手
            </span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="mt-1 px-3 py-1.5 text-xs text-ink-faint transition-colors hover:text-ink"
          >
            跳过教程，直接开始使用
          </button>
        </div>
        <p className="mt-4 text-xs leading-relaxed text-ink-faint">
          你也可以之后在右上角「设置 → 新手教程」重新选择并打开本教程。
        </p>
      </div>
    </Modal>
  );
}
