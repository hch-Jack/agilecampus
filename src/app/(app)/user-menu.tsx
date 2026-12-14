"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { TimeZoneOption } from "@/lib/time";
import {
  deleteAccountAction,
  markTutorialSeenAction,
  setShowWelcomeAction,
  signOutAction,
} from "./actions";
import { FeishuModal } from "./user-menu/feishu-modal";
import { ProfileModal } from "./user-menu/profile-modal";
import { TimezoneModal } from "./user-menu/timezone-modal";
import { TutorialModal } from "./user-menu/tutorial-modal";
import { TutorialTour, type TourVariant } from "./user-menu/tutorial-tour";
import { ConfirmDangerDialog } from "@/components/confirm-danger-dialog";
import { useUiTheme } from "@/lib/ui-theme";

type ModalKind = "profile" | "feishu" | "timezone" | "tutorial";

const MENU_ITEMS: { kind: ModalKind; label: string }[] = [
  { kind: "profile", label: "修改信息" },
  { kind: "feishu", label: "绑定飞书" },
  { kind: "timezone", label: "时区设置" },
  { kind: "tutorial", label: "新手教程" },
];

// 「已挂载」信号：服务端 false、客户端水合后 true。教程首次自动弹出的小窗要 portal
// 到 body，而 portal 无法在服务端渲染——靠它在 SSR 与水合首帧都不渲染，之后才弹出。
const subscribeNoop = () => () => {};

// 顶栏右上角「设置」菜单：齿轮按钮展开一列，外点或 Escape 收起；
// 前三个功能点开小窗口完成，「退出」直接登出。展开动画见 project.css 的 .ac-pop-in。
export function UserMenu({
  profile,
  feishu,
  timezone,
  tutorial,
  showWelcome: initialShowWelcome,
  isGuest = false,
}: {
  profile: {
    name: string;
    identity: "teacher" | "student" | null;
    feishuOnly: boolean;
    avatarUrl: string | null;
  };
  feishu: { boundName: string | null; boundAtLabel: string | null };
  timezone: { pref: string; options: TimeZoneOption[] };
  tutorial: { autoOpen: boolean };
  showWelcome: boolean;
  /** 免注册体验账号：显示倒计时条与「转为正式账号」入口 */
  isGuest?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [showWelcome, setShowWelcome] = useState(initialShowWelcome);
  const { theme, setTheme } = useUiTheme();
  const [menuPos, setMenuPos] = useState<{ top: number; right: number } | null>(null);
  // 教程自动弹出走 useState 初值而非 effect：初值来自服务端给的 props，effect 里同步
  // setState 会造成级联渲染（react-hooks/set-state-in-effect）。
  const [modal, setModal] = useState<ModalKind | null>(tutorial.autoOpen ? "tutorial" : null);
  const [tourOpen, setTourOpen] = useState(false);
  const [tourVariant, setTourVariant] = useState<TourVariant>("full");
  // 注销账号确认弹窗：密码二次确认 + 提交中态。open 由菜单「注销账号」按钮触发。
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  // 体验账号「结束体验并释放资源」确认弹窗：确认后才清理数据并登出
  const [endGuestOpen, setEndGuestOpen] = useState(false);
  const [endGuestPending, setEndGuestPending] = useState(false);
  const mounted = useSyncExternalStore(subscribeNoop, () => true, () => false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // 首次登录弹出即标记已看过（幂等，见 actions）；中途关掉浏览器也不会下次再弹——
  // 回看走「设置 → 新手教程」。
  useEffect(() => {
    if (tutorial.autoOpen) markTutorialSeenAction().catch(() => {});
  }, [tutorial.autoOpen]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onViewportChange = () => setOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("resize", onViewportChange);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
    };
  }, [open]);

  async function toggleShowWelcome() {
    const next = !showWelcome;
    setShowWelcome(next);
    const res = await setShowWelcomeAction(next).catch(() => ({
      error: "保存失败，请稍后重试",
    }));
    if ("error" in res) setShowWelcome(!next);
  }

  const openModal = (kind: ModalKind) => {
    setOpen(false);
    setModal(kind);
  };

  function closeDeleteDialog() {
    setDeleteOpen(false);
    setDeletePassword("");
    setDeleteError(null);
  }

  async function handleConfirmEndGuest() {
    if (endGuestPending) return;
    setEndGuestPending(true);
    try {
      await signOutAction();
    } catch {
      setEndGuestPending(false);
    }
  }

  // 注销账号：密码校验由 server action 做；成功后账号已匿名化，调 signOutAction 登出回 /login。
  // 提交中禁关弹窗（onCancel 守门），避免取消时动作仍在飞、稍后仍被登出。
  async function handleConfirmDelete() {
    if (!deletePassword || deletePending) return;
    setDeletePending(true);
    setDeleteError(null);
    try {
      const res = await deleteAccountAction(deletePassword);
      if ("error" in res) {
        setDeletePending(false);
        setDeleteError(res.error);
        return;
      }
      // 账号已匿名化 → 登出回 /login（signOutAction 内部 redirect）
      await signOutAction();
    } catch {
      setDeletePending(false);
      setDeleteError("注销失败，请稍后再试");
    }
  }

  return (
    <>
      <div ref={rootRef} className="relative">
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label="设置"
          title="设置"
          data-tutorial="settings-button"
          onClick={() => {
            if (open) {
              setOpen(false);
              return;
            }
            const rect = rootRef.current?.getBoundingClientRect();
            if (rect) {
              setMenuPos({
                top: rect.bottom + 8,
                right: Math.max(8, window.innerWidth - rect.right),
              });
            }
            setOpen(true);
          }}
          className="ac-btn-ghost grid h-10 w-10 place-items-center rounded-full p-0"
        >
          <svg
            viewBox="0 0 24 24"
            className="h-5 w-5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
        {/* 菜单 portal 到 body：顶栏自身有 backdrop-blur，嵌在里面的下拉采样不到
            页面内容；挂出去才能和资源库下拉一样有真正的毛玻璃背景 */}
        {open &&
          menuPos &&
          createPortal(
            <div
              ref={menuRef}
              role="menu"
              style={{
                top: menuPos.top,
                right: menuPos.right,
                transformOrigin: "top right",
              }}
              className="ac-pop-in fixed z-50 w-52 overflow-hidden rounded-field border border-line bg-surface/85 p-1 shadow-pop backdrop-blur"
            >
              {MENU_ITEMS.map((item) => (
                <button
                  key={item.kind}
                  type="button"
                  role="menuitem"
                  onClick={() => openModal(item.kind)}
                  className="block w-full rounded px-3 py-2 text-left text-sm text-ink transition-colors hover:bg-sunken hover:text-primary"
                >
                  {item.label}
                </button>
              ))}
              {isGuest && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    window.dispatchEvent(new Event("ac-guest-convert-open"));
                  }}
                  className="block w-full rounded px-3 py-2 text-left text-sm font-medium text-primary transition-colors hover:bg-sunken"
                >
                  转为正式账号
                </button>
              )}
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={showWelcome}
                onClick={() => void toggleShowWelcome()}
                className="flex w-full items-center justify-between gap-3 rounded px-3 py-2 text-left text-sm text-ink transition-colors hover:bg-sunken hover:text-primary"
              >
                <span>登录后显示欢迎页</span>
                <span
                  aria-hidden
                  className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${
                    showWelcome ? "bg-primary" : "bg-line"
                  }`}
                >
                  <span
                    className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-[left] ${
                      showWelcome ? "left-3.5" : "left-0.5"
                    }`}
                  />
                </span>
              </button>
              <div className="flex w-full items-center justify-between gap-3 rounded px-3 py-2 text-sm text-ink">
                <span>界面风格</span>
                <div
                  role="radiogroup"
                  aria-label="界面风格"
                  className="inline-flex shrink-0 items-center rounded-full border border-line bg-sunken p-0.5 text-xs"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={theme === "soft"}
                    onClick={() => setTheme("soft")}
                    className={`rounded-full px-2 py-0.5 font-medium transition-colors ${
                      theme === "soft"
                        ? "bg-primary text-white"
                        : "text-ink-soft hover:text-ink"
                    }`}
                  >
                    亮
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={theme === "glass"}
                    onClick={() => setTheme("glass")}
                    className={`rounded-full px-2 py-0.5 font-medium transition-colors ${
                      theme === "glass"
                        ? "bg-primary text-white"
                        : "text-ink-soft hover:text-ink"
                    }`}
                  >
                    暗
                  </button>
                </div>
              </div>
              <div className="my-1 h-px bg-line" />
              {isGuest ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    setEndGuestOpen(true);
                  }}
                  className="block w-full rounded px-3 py-2 text-left text-sm text-high transition-colors hover:bg-sunken"
                >
                  结束体验并释放资源
                </button>
              ) : (
                <form action={signOutAction} onSubmit={() => setOpen(false)}>
                  <button
                    type="submit"
                    role="menuitem"
                    className="block w-full rounded px-3 py-2 text-left text-sm text-high transition-colors hover:bg-sunken"
                  >
                    退出登录
                  </button>
                </form>
              )}
              {!isGuest && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    setDeletePassword("");
                    setDeleteError(null);
                    setDeleteOpen(true);
                  }}
                  className="block w-full rounded px-3 py-2 text-left text-sm text-high transition-colors hover:bg-sunken"
                >
                  注销账号
                </button>
              )}
            </div>,
            document.body,
          )}
      </div>

      {/* 小窗 portal 到 body：顶栏的 backdrop-filter 会把 fixed 后代限定在顶栏盒内 */}
      {modal === "profile" &&
        createPortal(
          <ProfileModal
            initialName={profile.name}
            initialIdentity={profile.identity}
            feishuOnly={profile.feishuOnly}
            initialAvatarUrl={profile.avatarUrl}
            isGuest={isGuest}
            onClose={() => setModal(null)}
          />,
          document.body,
        )}
      {modal === "feishu" &&
        createPortal(
          <FeishuModal
            boundName={feishu.boundName}
            boundAtLabel={feishu.boundAtLabel}
            onClose={() => setModal(null)}
          />,
          document.body,
        )}
      {modal === "timezone" &&
        createPortal(
          <TimezoneModal
            pref={timezone.pref}
            options={timezone.options}
            onClose={() => setModal(null)}
          />,
          document.body,
        )}
      {modal === "tutorial" && mounted &&
        createPortal(
          <TutorialModal
            onStart={(variant) => {
              setModal(null);
              setTourVariant(variant);
              setTourOpen(true);
            }}
            onClose={() => setModal(null)}
          />,
          document.body,
        )}
      <TutorialTour
        open={tourOpen}
        variant={tourVariant}
        onFinish={() => setTourOpen(false)}
      />

      {endGuestOpen &&
        createPortal(
          <ConfirmDangerDialog
            open={endGuestOpen}
            title="结束体验并释放资源"
            confirmLabel={endGuestPending ? "正在结束…" : "确认结束体验并释放资源"}
            confirmDisabled={endGuestPending}
            onConfirm={() => void handleConfirmEndGuest()}
            onCancel={() => {
              if (!endGuestPending) setEndGuestOpen(false);
            }}
          >
            <p>
              结束体验后，本次体验账号产生的全部数据（团队、项目、任务、附件、留言、资源库等）都会被清除，且无法恢复。
            </p>
            <p className="mt-2">
              如果还想退出后回来继续体验，直接关闭网页即可，5小时内回来继续点击免注册体验可以恢复体验进程（由cookie保存凭证，体验期间请勿清除cookie）
            </p>
          </ConfirmDangerDialog>,
          document.body,
        )}

      {/* 注销账号确认：portal 到 body——顶栏 backdrop-filter 会把 fixed 后代裁进顶栏盒内 */}
      {deleteOpen &&
        createPortal(
          <ConfirmDangerDialog
            open={deleteOpen}
            title="注销账号"
            confirmLabel={deletePending ? "注销中…" : "确认注销"}
            confirmDisabled={!deletePassword || deletePending}
            onConfirm={handleConfirmDelete}
            onCancel={() => {
              if (!deletePending) closeDeleteDialog();
            }}
          >
            <p>注销后账号将无法登录，邮箱、用户名、飞书绑定与头像会被清除。</p>
            <p className="mt-2">
              你参与过的他人项目里的任务、附件与动态会保留，显示为「已注销用户」。此操作不可撤销。
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleConfirmDelete();
              }}
              className="mt-3 space-y-1"
            >
              <label className="block space-y-1">
                <span className="text-xs font-medium text-ink-soft">输入当前密码以确认</span>
                <input
                  type="password"
                  value={deletePassword}
                  onChange={(e) => setDeletePassword(e.target.value)}
                  className="ac-field text-sm"
                  placeholder="密码"
                  autoComplete="current-password"
                  autoFocus
                />
              </label>
            </form>
            {deleteError && <p className="mt-2 text-sm text-high">{deleteError}</p>}
          </ConfirmDangerDialog>,
          document.body,
        )}
    </>
  );
}
