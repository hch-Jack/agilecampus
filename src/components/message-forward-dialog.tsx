"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { findUserForGroupAction } from "@/app/(app)/messages/actions";
import type { DmPeer } from "@/lib/dm";
import type { UnifiedConversation } from "@/lib/group-chat";

export type ForwardTarget =
  | { kind: "dm"; id: string; name: string }
  | { kind: "group"; id: string; name: string };

type TargetOption = ForwardTarget & { subtitle: string };

/**
 * 转发消息弹窗：从最近会话里选择私信/群聊，也可以按用户名查找联系人。
 * 转发由服务端重新校验源消息与目标权限（含群成员身份与附件复制）。
 */
export function MessageForwardDialog({
  sourceLabel,
  sourcePreview,
  conversations,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  sourceLabel: string;
  sourcePreview: string;
  conversations: UnifiedConversation[];
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (target: ForwardTarget) => void;
}) {
  const [query, setQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupError, setLookupError] = useState("");
  const [foundUser, setFoundUser] = useState<DmPeer | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const options = useMemo<TargetOption[]>(() => {
    const list: TargetOption[] = [];
    for (const c of conversations) {
      if (c.kind === "dm") {
        list.push({ kind: "dm", id: c.peerId, name: c.peerName, subtitle: "私信" });
      } else {
        list.push({
          kind: "group",
          id: c.groupId,
          name: c.name,
          subtitle: `群聊 · ${c.memberCount} 人`,
        });
      }
    }
    const q = query.trim().toLowerCase();
    return q ? list.filter((item) => item.name.toLowerCase().includes(q)) : list;
  }, [conversations, query]);

  const foundOption = useMemo<TargetOption | null>(
    () =>
      foundUser
        ? { kind: "dm", id: foundUser.id, name: foundUser.name, subtitle: "私信 · 按用户名查找" }
        : null,
    [foundUser],
  );

  const selected: ForwardTarget | null = useMemo(() => {
    if (!selectedKey) return null;
    const hit = [...options, ...(foundOption ? [foundOption] : [])].find(
      (item) => `${item.kind}:${item.id}` === selectedKey,
    );
    return hit ? { kind: hit.kind, id: hit.id, name: hit.name } : null;
  }, [foundOption, options, selectedKey]);

  async function lookupUser() {
    const name = query.trim();
    if (!name || lookupBusy) return;
    setLookupBusy(true);
    setLookupError("");
    setFoundUser(null);
    try {
      const result = await findUserForGroupAction(name).catch(() => ({
        ok: false as const,
        error: "网络异常，请稍后再试",
      }));
      if (!result.ok) {
        setLookupError(result.error);
        return;
      }
      const peer = result.data;
      setFoundUser(peer);
      setSelectedKey(`dm:${peer.id}`);
    } finally {
      setLookupBusy(false);
    }
  }

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[85] flex items-center justify-center bg-black/60 p-4"
      onClick={() => !busy && onClose()}
      role="dialog"
      aria-modal="true"
      aria-label="转发消息"
    >
      <div
        className="flex max-h-[min(86vh,38rem)] w-full max-w-md flex-col rounded-card border border-line bg-surface shadow-pop"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="border-b border-line px-5 py-4">
          <h2 className="font-display text-base font-semibold text-ink">转发消息</h2>
          <p className="mt-1 truncate text-xs text-ink-faint" title={sourceLabel}>
            来源：{sourceLabel}
          </p>
          {sourcePreview && (
            <p className="mt-2 line-clamp-2 break-words rounded-field bg-sunken px-2.5 py-1.5 text-xs text-ink-soft">
              {sourcePreview}
            </p>
          )}
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <div className="flex gap-2">
            <input
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLookupError("");
                setFoundUser(null);
              }}
              placeholder="筛选会话，或输入用户名查找"
              aria-label="筛选转发对象"
              className="ac-field min-w-0 flex-1 px-3 py-1.5 text-sm"
              disabled={busy}
            />
            <button
              type="button"
              onClick={() => void lookupUser()}
              disabled={busy || lookupBusy || !query.trim()}
              className="ac-btn-ghost shrink-0 px-3 py-1.5 text-sm disabled:opacity-50"
            >
              {lookupBusy ? "查找中…" : "查找用户"}
            </button>
          </div>
          {lookupError && <p className="mt-1.5 text-xs text-high">{lookupError}</p>}

          {foundOption && (
            <div className="mt-3">
              <p className="mb-1 px-1 text-[11px] font-medium text-ink-faint">用户名搜索结果</p>
              <button
                type="button"
                onClick={() => setSelectedKey(`dm:${foundOption.id}`)}
                aria-pressed={selectedKey === `dm:${foundOption.id}`}
                disabled={busy}
                className={`flex w-full items-center justify-between gap-2 rounded-field border px-3 py-2 text-left text-sm transition-colors disabled:opacity-50 ${
                  selectedKey === `dm:${foundOption.id}`
                    ? "border-primary bg-primary-soft text-primary"
                    : "border-line bg-surface text-ink hover:bg-sunken"
                }`}
              >
                <span className="min-w-0 truncate font-medium">{foundOption.name}</span>
                <span className="shrink-0 text-[11px] text-ink-faint">{foundOption.subtitle}</span>
              </button>
            </div>
          )}

          <div className="mt-3">
            <p className="mb-1 px-1 text-[11px] font-medium text-ink-faint">
              {query.trim() ? "匹配的会话" : "最近会话"}
            </p>
            {options.length === 0 ? (
              <p className="px-1 py-4 text-center text-xs text-ink-faint">
                没有匹配的会话，可点「查找用户」按用户名搜索。
              </p>
            ) : (
              <ul className="space-y-1">
                {options.map((item) => {
                  const key = `${item.kind}:${item.id}`;
                  const active = selectedKey === key;
                  return (
                    <li key={key}>
                      <button
                        type="button"
                        onClick={() => setSelectedKey(key)}
                        aria-pressed={active}
                        disabled={busy}
                        className={`flex w-full items-center justify-between gap-2 rounded-field border px-3 py-2 text-left text-sm transition-colors disabled:opacity-50 ${
                          active
                            ? "border-primary bg-primary-soft text-primary"
                            : "border-line bg-surface text-ink hover:bg-sunken"
                        }`}
                      >
                        <span className="min-w-0 truncate font-medium">{item.name}</span>
                        <span className="shrink-0 text-[11px] text-ink-faint">{item.subtitle}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <p className="mt-3 text-[11px] leading-relaxed text-ink-faint">
            转发会把原文与附件原样发给所选对象，无法撤回。
          </p>
          {error && <p className="mt-2 text-sm text-high">{error}</p>}
        </div>

        <footer className="flex justify-end gap-2 border-t border-line px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="ac-btn-ghost px-3 py-1.5 text-sm disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => selected && onSubmit(selected)}
            disabled={busy || !selected}
            className="ac-btn px-3 py-1.5 text-sm disabled:opacity-50"
          >
            {busy ? "转发中…" : "确认转发"}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
