"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export type ContextMenuEntry =
  | { kind: "separator" }
  | {
      kind: "action";
      label: string;
      onSelect: () => void;
      danger?: boolean;
      disabled?: boolean;
    }
  | { kind: "custom"; node: ReactNode };

/**
 * Windows 资源管理器式右键菜单（资源库、消息、AI 助手共用）。
 *
 * 用 portal 挂到 body：列表容器有 overflow-hidden，菜单若留在行内会被裁掉。
 * 打开后按视口尺寸把菜单夹回可视区域；点空白、滚动、缩放或 Esc 都关闭。
 */
export function ContextMenu({
  x,
  y,
  title,
  entries,
  onClose,
}: {
  x: number;
  y: number;
  title: string;
  entries: ContextMenuEntry[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)),
    });
  }, [x, y, entries]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const onScroll = () => onClose();

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      className="fixed z-[80] min-w-52 max-w-[18rem] overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-pop"
      style={{ left: pos.left, top: pos.top }}
      role="menu"
      aria-label={`${title}操作菜单`}
      onContextMenu={(event) => event.preventDefault()}
    >
      <p className="truncate px-3 py-1.5 text-[11px] font-medium text-ink-faint" title={title}>
        {title}
      </p>
      {entries.map((entry, index) => {
        if (entry.kind === "separator") {
          return <div key={`sep-${index}`} className="my-1 h-px bg-line" role="separator" />;
        }
        if (entry.kind === "custom") {
          return (
            <div key={`custom-${index}`} role="none">
              {entry.node}
            </div>
          );
        }
        return (
          <button
            key={`${entry.label}-${index}`}
            type="button"
            role="menuitem"
            disabled={entry.disabled}
            className={`flex w-full items-center rounded-lg px-3 py-2 text-left text-[13px] transition-colors hover:bg-sunken disabled:cursor-not-allowed disabled:opacity-40 ${
              entry.danger ? "text-high" : "text-ink"
            }`}
            onClick={() => {
              onClose();
              entry.onSelect();
            }}
          >
            {entry.label}
          </button>
        );
      })}
    </div>,
    document.body,
  );
}
