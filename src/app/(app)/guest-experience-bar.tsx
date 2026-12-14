"use client";

import { useActionState, useEffect, useState } from "react";
import { Modal } from "./user-menu/modal";
import {
  convertGuestToFormalAction,
  type GuestConvertState,
} from "./guest-actions";

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

/**
 * 体验账号顶部提示条：实时倒计时 + 到期自动返回登录页 + 「转为正式账号」弹窗。
 * 倒计时只做展示，真正的权限截止在服务端 JWT（guestExpiresAt）与定时清理。
 */
export function GuestExperienceBar({
  expiresAt,
  initialName,
  initialIdentity,
}: {
  expiresAt: number;
  initialName: string;
  initialIdentity: "teacher" | "student";
}) {
  const [now, setNow] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const [state, formAction, pending] = useActionState<GuestConvertState, FormData>(
    convertGuestToFormalAction,
    null,
  );

  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener("ac-guest-convert-open", onOpen);
    return () => window.removeEventListener("ac-guest-convert-open", onOpen);
  }, []);

  const remaining = now === null ? null : Math.max(0, expiresAt - now);
  const expired = remaining !== null && remaining <= 0;
  const urgent = remaining !== null && remaining > 0 && remaining < 10 * 60 * 1000;

  useEffect(() => {
    if (!expired) return;
    const timer = window.setTimeout(() => {
      window.location.assign("/login?guest=expired");
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [expired]);

  useEffect(() => {
    if (state && "ok" in state) {
      const timer = window.setTimeout(() => {
        window.location.assign("/dashboard");
      }, 500);
      return () => window.clearTimeout(timer);
    }
  }, [state]);

  return (
    <>
      <div className="guest-bar flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 border-b border-line bg-primary-soft/55 px-3 py-2 text-xs text-ink-soft">
        <span className="ac-badge bg-primary-soft text-primary">体验账号</span>
        {expired ? (
          <span className="font-medium text-high">体验已到期，正在退出并清理数据…</span>
        ) : (
          <>
            <span>
              本次体验剩余{" "}
              <strong className={`tabular-nums ${urgent ? "text-high" : "text-ink"}`}>
                {remaining === null ? "--:--:--" : formatRemaining(remaining)}
              </strong>
            </span>
            <span className="text-ink-faint">到期后自动清除全部体验数据</span>
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="ac-btn px-2.5 py-1 text-xs"
            >
              转为正式账号
            </button>
          </>
        )}
      </div>

      {open && (
        <Modal title="转为正式账号" onClose={() => setOpen(false)}>
          <form action={formAction} className="space-y-3 p-5">
            <p className="text-sm leading-relaxed text-ink-soft">
              转换后会保留当前体验账号里的全部团队、项目、任务、附件与留言，并改为正式账号；之后可直接用邮箱和密码登录。
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-ink-soft">用户名</span>
                <input
                  name="name"
                  defaultValue={initialName}
                  maxLength={24}
                  required
                  className="ac-field text-sm"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-ink-soft">身份</span>
                <select
                  name="identity"
                  defaultValue={initialIdentity}
                  className="ac-field text-sm"
                >
                  <option value="student">学生</option>
                  <option value="teacher">导师</option>
                </select>
              </label>
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-ink-soft">邮箱</span>
              <input
                name="email"
                type="email"
                required
                placeholder="you@campus.edu"
                autoComplete="email"
                className="ac-field text-sm"
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-ink-soft">密码</span>
                <input
                  name="password"
                  type="password"
                  required
                  minLength={8}
                  maxLength={64}
                  placeholder="至少 8 位"
                  autoComplete="new-password"
                  className="ac-field text-sm"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-ink-soft">确认密码</span>
                <input
                  name="confirmPassword"
                  type="password"
                  required
                  minLength={8}
                  maxLength={64}
                  autoComplete="new-password"
                  className="ac-field text-sm"
                />
              </label>
            </div>
            {state && "error" in state && (
              <p className="text-sm text-high">{state.error}</p>
            )}
            {state && "ok" in state && (
              <p className="text-sm text-done">转换成功，正在进入正式工作台…</p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setOpen(false)}
                disabled={pending}
                className="ac-btn-ghost px-3 py-1.5 text-sm"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={pending || (state !== null && "ok" in state)}
                className="ac-btn px-4 py-1.5 text-sm"
              >
                {pending ? "转换中…" : "确认转换"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
