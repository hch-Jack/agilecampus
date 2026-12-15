"use client";

import {
  startTransition,
  useCallback,
  useEffect,
  useRef,
  useState,
  useTransition,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import Link from "next/link";
import { IdentityBadge } from "@/components/badges";
import { MessageForwardDialog, type ForwardTarget } from "@/components/message-forward-dialog";
import { ContextMenu, type ContextMenuEntry } from "@/components/context-menu";
import { FilePreviewModal } from "@/components/file-preview";
import { FileTypeIcon } from "@/components/file-type-icon";
import { AttachmentSourceButton } from "@/components/attachment-source-button";
import { LibraryPicker, type LibraryPickItem } from "@/components/library-picker";
import { RejectReasonDialog } from "@/components/reject-reason-dialog";
import { useMessagesPanel } from "@/components/messages-panel-context";
import { copyTextToClipboard } from "@/lib/clipboard";
import { detectPreviewKind } from "@/lib/file-preview";
import { MAX_FILE_SIZE, MAX_FILE_SIZE_LABEL } from "@/lib/file-limits";
import { uploadFileRaw } from "@/lib/upload-client";
import { approvalDetailHref, approvalSubject } from "@/lib/approval-view";
import {
  readMessagesHandoff,
  writeMessagesHandoff,
  type MessagesModeHandoff,
} from "@/lib/messages-handoff";
// 类型从 lib 走 `import type`（编译期擦除），不经 "use server" 的 actions 文件中转
import type { DmConversation, DmMessageView, DmPeer } from "@/lib/dm";
import type {
  GroupConversation,
  GroupInfo,
  GroupInviteView,
  GroupMessageView,
  UnifiedConversation,
} from "@/lib/group-chat";
import {
  dateIn,
  formatClockTime,
  formatDateShort,
  formatShortDateTime,
  todayIn,
} from "@/lib/time";
import {
  createGroupAction,
  deleteMessageAction,
  dissolveGroupAction,
  findUserForGroupAction,
  forwardMessageAction,
  getConversationsAction,
  inviteToGroupAction,
  kickMemberAction,
  leaveGroupAction,
  listMyGroupInvitesAction,
  listSystemMessagesAction,
  markSystemMessagesReadAction,
  openConversationAction,
  openGroupConversationAction,
  respondToGroupInviteAction,
  searchAddUserAction,
  sendGroupMessageAction,
  sendMessageAction,
} from "./actions";
import { decideApprovalAction } from "@/app/(app)/dashboard/actions";
import {
  listGroupFilesAction,
  listLibraryDestinationsAction,
  syncGroupFileAction,
} from "@/app/(app)/library/actions";
import type { LibraryDestination } from "@/app/(app)/library/actions";
import type { GroupFileView } from "@/lib/group-files";
import type { SystemMessageRow } from "@/lib/approval";
import { SystemApprovalModal } from "./system-approval-modal";

// 单文件上限与 lib/dm.ts 的 DM_ATTACHMENT_MAX_SIZE 一致，客户端先拦一道省一次往返。
// 真正的上传走 /api/dm/attachments/upload（流式落盘），server action 只带附件 id。
const POLL_MS = 4000;

// 时间按**用户设置的时区**显示，不看浏览器本地时区 —— 选了中国时间的人身在国外时，
// 浏览器本地的「今天」与站内其他页面的「今天」会对不上（全站口径见 lib/time.ts）。
function fmtTime(tz: string, iso: string): string {
  const d = new Date(iso);
  if (dateIn(tz, d) === todayIn(tz)) return formatClockTime(tz, d);
  return formatShortDateTime(tz, d);
}

/**
 * 会话列表右上角的时间：今天只显示时刻，昨天/前天用相对词，再往前只保留月日。
 * 列表很窄，完整「M/D HH:mm」会把名字挤掉。
 */
function fmtListTime(tz: string, iso: string): string {
  const d = new Date(iso);
  const day = dateIn(tz, d);
  if (day === todayIn(tz)) return formatClockTime(tz, d);

  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === todayIn(tz, yesterday)) return "昨天";

  const beforeYesterday = new Date(now);
  beforeYesterday.setDate(beforeYesterday.getDate() - 2);
  if (day === todayIn(tz, beforeYesterday)) return "前天";

  return formatDateShort(tz, d);
}

type ChatMessage = DmMessageView | GroupMessageView;

/** 4s 轮询大部分时候内容没变：逐条比较后复用旧数组，避免整页消息无谓重渲染 */
function sameMessages(a: ChatMessage[], b: ChatMessage[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.content !== y.content ||
      x.createdAt !== y.createdAt ||
      x.attachment?.id !== y.attachment?.id
    ) {
      return false;
    }
    if ((x as DmMessageView).readAt !== (y as DmMessageView).readAt) return false;
  }
  return true;
}

/** 邀请 / 系统消息这类小列表：字段不多，直接按序列化结果复用旧数组 */
function sameSmallList(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 会话行签名：轮询内容没变时复用它，避免整列会话跟着重渲染 */
function conversationSignature(c: UnifiedConversation): string {
  if (c.kind === "dm") {
    return [
      "dm",
      c.peerId,
      c.peerName,
      c.preview ?? "",
      c.lastAt ?? "",
      c.unread,
      c.lastMine ? "1" : "0",
      c.identity ?? "",
      c.peerAvatarUrl ?? "",
    ].join("|");
  }
  return [
    "group",
    c.groupId,
    c.name,
    c.preview ?? "",
    c.lastAt ?? "",
    c.unread,
    c.memberCount,
    c.lastMine ? "1" : "0",
    c.lastSenderName ?? "",
  ].join("|");
}

function sameConversations(a: UnifiedConversation[], b: UnifiedConversation[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (conversationSignature(a[i]) !== conversationSignature(b[i])) return false;
  }
  return true;
}

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function Avatar({
  name,
  url,
  className = "",
}: {
  name: string;
  url?: string | null;
  className?: string;
}) {
  // 对方传过头像就显图片（换头像后 URL 的 ?v= 版本号会变，4s 轮询自动带出新的）。
  // 头像是 <2MB 的本地小图且按版本号寻址长缓存，next/image 优化器帮不上忙。
  if (url) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={url}
        alt=""
        className={`shrink-0 rounded-full border border-line object-cover ${className}`}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center rounded-full bg-primary text-sm font-bold text-white ${className}`}
    >
      {name.charAt(0) || "?"}
    </span>
  );
}

// 未读红点（会话行 / 邀请区共用）：bg-danger 微信红，99+ 封顶
function UnreadBadge({ count }: { count: number }) {
  return (
    <span className="grid h-5 min-w-5 place-items-center rounded-full bg-danger px-1.5 text-[11px] font-bold text-white">
      {count > 99 ? "99+" : count}
    </span>
  );
}

// 附件条：点击文件名/缩略图在线预览（弹窗内可预览图片/PDF/音视频/文本），⬇ 单独下载
function AttachmentLink({
  att,
  mine,
}: {
  att: { id: string; filename: string; mimeType?: string | null; size: number };
  mine: boolean;
}) {
  const [previewing, setPreviewing] = useState(false);
  const url = `/api/dm/attachments/${att.id}`;
  const kind = detectPreviewKind(att.filename, att.mimeType);

  return (
    <div className="mt-1">
      {kind === "image" && (
        <button
          type="button"
          onClick={() => setPreviewing(true)}
          className="block max-w-full overflow-hidden rounded-field"
          title="点击预览大图"
        >
          {/* 缩略图直接走下载路由（浏览器带会话 cookie、按 URL 缓存），lazy 避免整页会话的图一次性全拉 */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={url}
            alt={att.filename}
            loading="lazy"
            className="max-h-60 max-w-full object-cover"
          />
        </button>
      )}
      <div
        className={`flex min-w-0 max-w-full items-center gap-1.5 rounded-field px-2 py-1.5 text-xs ${
          kind === "image" ? "mt-1" : ""
        } ${mine ? "bg-primary-hover text-white" : "bg-surface text-primary"}`}
      >
        <button
          type="button"
          onClick={() => setPreviewing(true)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:underline"
          title="在线预览"
        >
          <FileTypeIcon
            filename={att.filename}
            mimeType={att.mimeType}
            className="h-4 w-4 shrink-0"
          />
          <span className="min-w-0 truncate">{att.filename}</span>
        </button>
        <span className={mine ? "text-white/70" : "text-ink-faint"}>{fmtSize(att.size)}</span>
        <a
          href={url}
          download={att.filename}
          className={`ml-auto shrink-0 px-1 hover:underline ${mine ? "text-white/70" : "text-ink-faint"}`}
          aria-label={`下载 ${att.filename}`}
          title="下载"
        >
          ⬇
        </a>
      </div>
      {previewing && (
        <FilePreviewModal
          file={{ url, filename: att.filename, mimeType: att.mimeType ?? null, size: att.size }}
          onClose={() => setPreviewing(false)}
        />
      )}
    </div>
  );
}

// 系统消息单条：审批人可直接 通过/拒绝 或点开详情；结果回执纯展示
function SystemMessageItem({
  m,
  timeZone,
  onOpenDetail,
  onDecided,
  onContextMenu,
}: {
  m: SystemMessageRow;
  timeZone: string;
  onOpenDetail: (m: SystemMessageRow) => void;
  onDecided: () => void;
  onContextMenu?: (e: ReactMouseEvent<HTMLLIElement>) => void;
}) {
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const subject = approvalSubject({
    type: m.approvalType,
    taskTitle: m.taskTitle,
    resourceName: m.resourceName,
    projectName: m.projectName,
  });
  const jumpHref = approvalDetailHref({
    type: m.approvalType,
    taskId: m.taskId,
    projectId: m.projectId,
    teamId: m.teamId,
  });
  // 跳转目标随类型而变：任务→任务页，资源→团队资源页，结题→项目页
  const jumpText =
    m.approvalType === "task_done" ? "跳转到任务" : m.approvalType === "project_acceptance" ? "跳转到项目" : "跳转到资源";

  function decide(decision: "approved" | "rejected", note?: string) {
    startTransition(async () => {
      setError("");
      const r = await decideApprovalAction({ requestId: m.approvalId, decision, note });
      if ("error" in r) {
        setError(r.error);
        return;
      }
      setRejecting(false);
      onDecided();
    });
  }

  return (
    <li
      className={`px-4 py-3 ${m.readAt ? "" : "bg-primary-soft/40"}`}
      onContextMenu={onContextMenu}
    >
      <p className="text-xs leading-relaxed text-ink-soft">{m.content}</p>
      <div className="mt-1 flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] text-ink-faint">{fmtTime(timeZone, m.createdAt.toISOString())}</span>
        {m.approvalStatus === "approved" && (
          <span className="ac-badge bg-done/10 text-done">已通过</span>
        )}
        {m.approvalStatus === "rejected" && (
          <span className="ac-badge bg-high-soft text-high">已驳回</span>
        )}
        <button
          type="button"
          onClick={() => onOpenDetail(m)}
          className="text-[11px] text-primary underline underline-offset-2"
        >
          {m.approvalType === "task_done" ? "查看完成情况" : "查看申请详情"}
        </button>
        {jumpHref && (
          <Link
            href={jumpHref}
            className="text-[11px] text-primary underline underline-offset-2"
            title={subject}
          >
            {jumpText}
          </Link>
        )}
        {m.canDecide && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => decide("approved")}
              className="ac-btn px-2 py-0.5 text-[11px] disabled:opacity-50"
            >
              通过
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setError("");
                setRejecting(true);
              }}
              className="ac-btn-ghost px-2 py-0.5 text-[11px] disabled:opacity-50"
            >
              拒绝
            </button>
          </>
        )}
      </div>
      {error && !rejecting && <p className="mt-1 text-[11px] text-high">{error}</p>}
      {rejecting && (
        <RejectReasonDialog
          subject={subject}
          busy={busy}
          error={error}
          onCancel={() => setRejecting(false)}
          onConfirm={(note) => decide("rejected", note)}
        />
      )}
    </li>
  );
}

// 群聊气泡：他人消息气泡上方标发送人名；群聊无已读回执，时间行不带 已读/未读
function GroupBubble({
  m,
  tz,
  highlighted,
  onContextMenu,
}: {
  m: GroupMessageView;
  tz: string;
  highlighted: boolean;
  onContextMenu?: (e: ReactMouseEvent<HTMLDivElement>) => void;
}) {
  return (
    <div
      data-message-id={m.id}
      className={`flex min-w-0 scroll-mt-4 ${m.mine ? "justify-end" : "justify-start"}`}
      onContextMenu={onContextMenu}
    >
      <div className={`min-w-0 max-w-[75%] ${m.mine ? "items-end" : "items-start"} flex flex-col gap-0.5`}>
        {!m.mine && <span className="px-1 text-[11px] text-ink-faint">{m.senderName}</span>}
        <div
          className={`message-bubble min-w-0 max-w-full break-words rounded-2xl px-3.5 py-2 text-sm transition-shadow ${
            m.mine
              ? "message-bubble-mine rounded-br-sm bg-primary text-white"
              : "message-bubble-other rounded-bl-sm border border-line bg-sunken text-ink"
          } ${highlighted ? "ring-2 ring-primary ring-offset-2 ring-offset-surface" : ""}`}
        >
          {m.content && <p className="whitespace-pre-wrap">{m.content}</p>}
          {m.attachment && <AttachmentLink att={m.attachment} mine={m.mine} />}
        </div>
        <span className="px-1 text-[11px] text-ink-faint">{fmtTime(tz, m.createdAt)}</span>
      </div>
    </div>
  );
}

// 系统消息也是「一个会话」：和私信/群聊并排一条，点开在右栏聊天区展示
type Selection = { kind: "dm" | "group"; id: string } | { kind: "system" } | null;

/**
 * 助手深链（`/messages?dm=…&msg=…`）在服务端解析好的目标：
 * 私信带对端资料（首屏头部就能显示名字），群聊只带 id，群资料交给打开会话的 action。
 */
export type MessageJumpTarget =
  | { kind: "dm"; id: string; messageId: string; peer: DmPeer }
  | { kind: "group"; id: string; messageId: string };

// 网络异常兜底文案：action 抛的非 AppError（网络断、序列化失败等）统一落到这里
const NET_FAIL = (): { ok: false; error: string } => ({ ok: false, error: "网络异常，请稍后再试" });

// 距底部多少像素内算「贴着底」：轮询整表替换后只有贴底的人才继续跟到底
const STICK_BOTTOM_PX = 48;

// —— 模式切换/深链的会话接力（整页 ⇄ 右侧浮窗） ——
// 两种模式各是一份 MessagesClient 实例，切换时旧实例卸载、新实例挂载：
// 切换前把「正在看的会话」写进 sessionStorage，新实例挂载后恢复，用户感知是同一个消息系统换了个壳。
// key/读写都在 lib/messages-handoff.ts（浮窗侧的深链转移也要写同一份接力）。

/** 把内部 Selection 状态写成接力载荷；没开会话就清掉，对面落在会话列表 */
function writeHandoffFromSelection(selection: Selection) {
  writeMessagesHandoff(
    !selection
      ? null
      : selection.kind === "system"
        ? { kind: "system" }
        : { kind: selection.kind, id: selection.id },
  );
}

export function MessagesClient({
  timeZone,
  initialTarget = null,
  initialSystem = false,
  variant = "page",
  active = true,
}: {
  timeZone: string;
  /** 助手「跳到某条消息」的深链目标；为空则按普通打开处理 */
  initialTarget?: MessageJumpTarget | null;
  /** 工作台「系统消息」瓦片的深链：首屏直接打开系统消息会话 */
  initialSystem?: boolean;
  /** page=整页消息（默认）；panel=右侧浮窗里的同一套界面（高度撑满抽屉、左栏收窄） */
  variant?: "page" | "panel";
  /** 浮窗收起时停止轮询；重新打开会立即刷新一次 */
  active?: boolean;
}) {
  // 统一会话列表（私信 + 群聊混排）与群邀请
  const [convs, setConvs] = useState<UnifiedConversation[]>([]);
  const [invites, setInvites] = useState<GroupInviteView[]>([]);
  const [invitesOpen, setInvitesOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  // 系统消息（审批通知）：申请提醒给审批人、结果回执给申请人
  const [systemMsgs, setSystemMsgs] = useState<SystemMessageRow[]>([]);
  const [detailRow, setDetailRow] = useState<SystemMessageRow | null>(null);

  // 当前打开的会话；peer 是私信头部，group 是群头部（每次轮询整包替换，成员条自动纠偏）
  const [selection, setSelection] = useState<Selection>(null);
  const [peer, setPeer] = useState<DmPeer | null>(null);
  const [group, setGroup] = useState<GroupInfo | null>(null);
  const [msgs, setMsgs] = useState<(DmMessageView | GroupMessageView)[]>([]);
  // 左栏宽度只在松手时提交；拖动中直接写 CSS 变量，避免整页消息重渲染
  const splitMin = variant === "panel" ? 160 : 200;
  const splitMax = variant === "panel" ? 320 : 440;
  const [listWidth, setListWidth] = useState(variant === "panel" ? 220 : 280);
  // 一次性提示横幅（被移出群聊、群已解散、邀请处理异常等）
  const [notice, setNotice] = useState("");
  // 右键菜单（会话列表 / 消息气泡 / 系统消息共用一份）
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    title: string;
    entries: ContextMenuEntry[];
  } | null>(null);
  const [forwardMessage, setForwardMessage] = useState<{
    sourceType: "dm" | "group";
    sourceId: string;
    messageId: string;
    sourceLabel: string;
    sourcePreview: string;
  } | null>(null);
  const [forwardBusy, setForwardBusy] = useState(false);
  const [forwardError, setForwardError] = useState("");
  const [deletingMessageId, setDeletingMessageId] = useState<string | null>(null);

  // 私信：搜索用户名（错则留在输入框提示重输，对则加入消息列表）
  const [query, setQuery] = useState("");
  const [searchError, setSearchError] = useState("");
  const [searching, setSearching] = useState(false);

  // 建群面板：群名 + 候选成员（用户名搜索添加 + 从私信会话勾选）
  const [newName, setNewName] = useState("");
  const [picked, setPicked] = useState<DmPeer[]>([]);
  const [pickQuery, setPickQuery] = useState("");
  const [pickError, setPickError] = useState("");
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState(false);

  // 群成员条：邀请输入 + 踢人/退群/解散
  const [membersOpen, setMembersOpen] = useState(false);
  const [inviteName, setInviteName] = useState("");
  const [inviteError, setInviteError] = useState("");
  const [inviteHint, setInviteHint] = useState("");
  const [inviting, setInviting] = useState(false);
  const [groupOpBusy, setGroupOpBusy] = useState(false);
  const [groupOpError, setGroupOpError] = useState("");
  const [responding, setResponding] = useState(false); // 正在处理某条邀请

  // 群文件：列表 + 存入资源库弹层
  const [groupFilesOpen, setGroupFilesOpen] = useState(false);
  const [groupFiles, setGroupFiles] = useState<GroupFileView[]>([]);
  const [groupFilesFor, setGroupFilesFor] = useState<string | null>(null);
  const [groupFilesLoading, setGroupFilesLoading] = useState(false);
  const [destinationsLoading, setDestinationsLoading] = useState(false);
  const [groupFilePreview, setGroupFilePreview] = useState<GroupFileView | null>(null);
  const [syncFile, setSyncFile] = useState<GroupFileView | null>(null);
  const [destinations, setDestinations] = useState<LibraryDestination[]>([]);
  const [syncDestKey, setSyncDestKey] = useState("personal");
  const [syncFolderId, setSyncFolderId] = useState("");
  const [syncMode, setSyncMode] = useState<"live" | "snapshot">("snapshot");
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMsg, setSyncMsg] = useState("");

  const [draft, setDraft] = useState("");
  const [file, setFile] = useState<File | null>(null);
  /** 从资源库选取后预上传的附件（已有 dm_attachments 行，发送时直接认领） */
  const [staged, setStaged] = useState<{
    id: string;
    filename: string;
    mimeType: string | null;
    size: number;
  } | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [sendError, setSendError] = useState("");
  const [sending, setSending] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const paneGridRef = useRef<HTMLDivElement>(null);
  // 轮询取「当前打开的会话」：ref 由 effect 与选中动作同步，回调据此丢弃陈旧响应
  const activeRef = useRef<Selection>(null);
  // 滚动跟随：只有本来就在底部（或刚换会话 / 刚发送）时才自动贴底，
  // 否则 4s 轮询一换数组就把正在翻历史的人拽回最下面
  const atBottomRef = useRef(true);
  const forceBottomRef = useRef(false);
  // 深链定位：消息还没加载出来时先记住，等 msgs 到位再滚动 + 高亮
  const pendingJumpRef = useRef<string | null>(initialTarget?.messageId ?? null);
  const [highlightId, setHighlightId] = useState<string | null>(null);

  useEffect(() => {
    activeRef.current = selection;
  }, [selection]);

  const applyMessages = useCallback((next: ChatMessage[]) => {
    setMsgs((prev) => (sameMessages(prev, next) ? prev : next));
  }, []);

  const clampSplit = useCallback(
    (px: number) => Math.min(splitMax, Math.max(splitMin, Math.round(px))),
    [splitMin, splitMax],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const saved = Number(window.localStorage.getItem("ac:messages-list-width"));
        if (Number.isFinite(saved) && saved > 0) setListWidth(clampSplit(saved));
      } catch {
        // localStorage 不可用时保持默认
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [clampSplit]);

  function commitListWidth(px: number) {
    const next = clampSplit(px);
    setListWidth(next);
    try {
      window.localStorage.setItem("ac:messages-list-width", String(next));
    } catch {
      // 忽略
    }
  }

  function onSplitterPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    const grid = paneGridRef.current;
    if (!grid) return;
    const rect = grid.getBoundingClientRect();
    let latest = listWidth;
    let raf = 0;
    let done = false;
    const previousSelect = document.body.style.userSelect;
    const previousCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";

    const finish = () => {
      if (done) return;
      done = true;
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      document.body.style.userSelect = previousSelect;
      document.body.style.cursor = previousCursor;
      commitListWidth(latest);
    };

    const onMove = (ev: PointerEvent) => {
      const x = ev.clientX;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        latest = clampSplit(x - rect.left);
        grid.style.setProperty("--msg-list-width", `${latest}px`);
      });
    };

    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  }

  function onSplitterKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home") return;
    e.preventDefault();
    if (e.key === "Home") {
      commitListWidth(variant === "panel" ? 220 : 280);
      return;
    }
    commitListWidth(listWidth + (e.key === "ArrowRight" ? 24 : -24));
  }

  const refreshConvs = useCallback(async () => {
    try {
      const r = await getConversationsAction();
      if (r.ok) {
        startTransition(() => {
          setConvs((prev) => (sameConversations(prev, r.data) ? prev : r.data));
        });
      }
    } catch {
      // 轮询失败静默，下一轮再试
    }
  }, []);

  const refreshInvites = useCallback(async () => {
    try {
      const r = await listMyGroupInvitesAction();
      if (r.ok) setInvites((prev) => (sameSmallList(prev, r.data) ? prev : r.data));
    } catch {
      // 同上
    }
  }, []);

  const refreshSystemMsgs = useCallback(async () => {
    try {
      const r = await listSystemMessagesAction();
      if (!r.ok) return;
      // 正停在系统消息会话里：新到的一条也算已读（与私信打开即置读一致）
      if (activeRef.current?.kind === "system" && r.data.some((m) => !m.readAt)) {
        const now = new Date();
        setSystemMsgs((prev) =>
          sameSmallList(prev, r.data)
            ? prev
            : r.data.map((m) => (m.readAt ? m : { ...m, readAt: now })),
        );
        void markSystemMessagesReadAction();
        return;
      }
      setSystemMsgs((prev) => (sameSmallList(prev, r.data) ? prev : r.data));
    } catch {
      // 轮询失败静默，下一轮再试
    }
  }, []);

  // 全量拉私信（顺带把未读置为已读）。换人时先清空，避免闪现上一个人的消息。
  const refreshDmMsgs = useCallback(async (id: string) => {
    try {
      const r = await openConversationAction(id);
      const a = activeRef.current;
      if (r.ok && a?.kind === "dm" && a.id === id) {
        startTransition(() => applyMessages(r.data.messages));
      }
    } catch {
      // 同上
    }
  }, [applyMessages]);

  // 全量拉群消息（顺带把未读基线推到当前）。!ok 视为被移出/群解散：
  // 关掉面板并提示一次 —— 主动退群/解散会先清 selection，走不到这个分支，不会误报。
  const refreshGroupMsgs = useCallback(
    async (id: string) => {
      try {
        const r = await openGroupConversationAction(id);
        const a = activeRef.current;
        if (a?.kind !== "group" || a.id !== id) return; // 已切走，丢弃陈旧响应
        if (r.ok) {
          setGroup(r.data.group);
          startTransition(() => applyMessages(r.data.messages));
        } else {
          setSelection(null);
          activeRef.current = null;
          setPeer(null);
          setGroup(null);
          setMsgs([]);
          setMembersOpen(false);
          setNotice(r.error);
          refreshConvs();
        }
      } catch {
        // 轮询失败静默，下一轮再试
      }
    },
    [refreshConvs, applyMessages],
  );

  // 轮询：统一列表、邀请、当前会话每 4s 刷新，双方/群内消息互通无需手动刷新页面。
  // 一次 tick 要串行跑 4 个 action：网络慢时若上一轮没跑完，下一轮照常触发就会叠起来，
  // 越积越多、每次回来都重渲染一遍列表（表现为偶发卡顿）。用 inFlight 做单飞，
  // 后台标签页也直接跳过——浏览器本来就会把定时器节流，这里省掉无意义的请求。
  useEffect(() => {
    if (!active) return;
    let inFlight = false;
    const tick = async () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      try {
        await refreshConvs();
        await refreshInvites();
        await refreshSystemMsgs();
        const a = activeRef.current;
        if (a?.kind === "dm") await refreshDmMsgs(a.id);
        else if (a?.kind === "group") await refreshGroupMsgs(a.id);
      } finally {
        inFlight = false;
      }
    };
    tick();
    const timer = setInterval(tick, POLL_MS);
    return () => clearInterval(timer);
  }, [
    active,
    refreshConvs,
    refreshInvites,
    refreshSystemMsgs,
    refreshDmMsgs,
    refreshGroupMsgs,
  ]);

  // 助手深链：打开目标会话，并等消息到位后滚到那条消息。
  // 已经停在消息页时再让助手跳一条，路由只会换 query、组件不卸载，
  // 所以按目标签名消费，同一个目标不重复触发。
  const consumedTargetRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialTarget) {
      // 离开深链 URL 后重置，下次再跳同一目标还能生效
      consumedTargetRef.current = null;
      return;
    }
    const signature = `${initialTarget.kind}:${initialTarget.id}:${initialTarget.messageId}`;
    if (consumedTargetRef.current === signature) return;
    consumedTargetRef.current = signature;

    if (initialTarget.kind === "dm") {
      openDm(initialTarget.id, initialTarget.peer, initialTarget.messageId);
    } else {
      openGroup(initialTarget.id, initialTarget.messageId);
    }
    // 依赖只认目标签名：openDm/openGroup 每次渲染都会重建，不能进依赖数组
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTarget?.kind, initialTarget?.id, initialTarget?.messageId]);

  // 工作台「系统消息」瓦片：首屏直接落到系统消息会话（带消息深链时让位给消息定位）
  useEffect(() => {
    if (initialSystem) openSystem();
    // 只在 URL 开关变化时触发一次
  }, [initialSystem]);

  // —— 模式切换接力：从另一半（整页/浮窗）接回「刚才打开的会话」 ——
  // 挂载读一次即删；深链在场时让位给深链。system 无需等数据，dm/group 等会话列表首到再落点。
  const handoffRef = useRef<MessagesModeHandoff | null>(null);
  useEffect(() => {
    if (initialTarget || initialSystem) return;
    const h = readMessagesHandoff();
    if (!h) return;
    handoffRef.current = h;
    if (h.kind === "system") {
      openSystem();
      handoffRef.current = null;
    }
    // 挂载只跑一次；openSystem 声明提升，本组件内可用
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const h = handoffRef.current;
    if (!h || h.kind === "system" || convs.length === 0 || selection) return;
    // 找不到也放弃：会话可能已被对方删了，别在每轮轮询里反复找
    handoffRef.current = null;
    if (h.kind === "dm") {
      const hit = convs.find((c) => c.kind === "dm" && c.peerId === h.id);
      if (hit && hit.kind === "dm") selectDm(hit, h.messageId);
    } else {
      const hit = convs.find((c) => c.kind === "group" && c.groupId === h.id);
      if (hit && hit.kind === "group") selectGroup(hit, h.messageId);
    }
    // selectDm/selectGroup 每轮渲染重建，不能进依赖数组
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convs, selection]);

  // 消息变化 / 换会话：深链目标优先定位；否则只有贴底的人继续跟到底
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;

    const jumpId = pendingJumpRef.current;
    if (jumpId) {
      const node = el.querySelector<HTMLElement>(`[data-message-id="${jumpId}"]`);
      if (node) {
        pendingJumpRef.current = null;
        // 只滚消息容器，不用 scrollIntoView —— 后者会连带滚动整页，
        // 消息页在窄屏上刚好容不下 72vh 时会被顶出几像素
        const nodeRect = node.getBoundingClientRect();
        const listRect = el.getBoundingClientRect();
        el.scrollTop +=
          nodeRect.top - listRect.top - el.clientHeight / 2 + nodeRect.height / 2;
        setHighlightId(jumpId);
        // 不用 effect 清理来收尾：轮询 4s 会重跑本效果，清理会把计时器提前掐掉，
        // 高亮就一直留在那条消息上
        setTimeout(() => {
          setHighlightId((cur) => (cur === jumpId ? null : cur));
        }, 2600);
      }
      // 首轮消息还没回来：等下一次 msgs 变化再试，别先贴到底
      if (msgs.length === 0) return;
      // 已加载却找不到：群聊窗口只取最近 200 条，更早的消息可能不在其中
      pendingJumpRef.current = null;
      setNotice("没在当前会话里找到这条消息（可能已被删除或早于最近记录），已为你打开该会话");
      return;
    }

    if (forceBottomRef.current || atBottomRef.current) {
      forceBottomRef.current = false;
      el.scrollTop = el.scrollHeight;
    }
  }, [msgs, selection]);

  // 记录用户是否贴着底；手动往上翻后就不再被轮询拽回去
  function handleListScroll() {
    const el = listRef.current;
    if (!el) return;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_BOTTOM_PX;
    if (!atBottomRef.current) forceBottomRef.current = false;
  }

  function openDm(id: string, p: DmPeer, jumpTo?: string) {
    setCreateOpen(false);
    setSelection({ kind: "dm", id });
    activeRef.current = { kind: "dm", id };
    setPeer(p);
    setGroup(null);
    setMembersOpen(false);
    setGroupFilesOpen(false);
    setGroupFiles([]);
    setGroupFilesFor(null);
    setSyncFile(null);
    setMsgs([]);
    setSendError("");
    // 换会话：没给深链目标就照旧贴底
    pendingJumpRef.current = jumpTo ?? null;
    atBottomRef.current = !jumpTo;
    forceBottomRef.current = !jumpTo;
    setHighlightId(null);
    refreshDmMsgs(id);
  }

  function openGroup(id: string, jumpTo?: string) {
    setCreateOpen(false);
    setSelection({ kind: "group", id });
    activeRef.current = { kind: "group", id };
    setPeer(null);
    setGroup(null);
    setMembersOpen(false);
    setGroupFilesOpen(false);
    setGroupFiles([]);
    setGroupFilesFor(null);
    setSyncFile(null);
    setMsgs([]);
    setSendError("");
    pendingJumpRef.current = jumpTo ?? null;
    atBottomRef.current = !jumpTo;
    forceBottomRef.current = !jumpTo;
    setHighlightId(null);
    refreshGroupMsgs(id);
  }

  function closePane() {
    setSelection(null);
    activeRef.current = null;
    setPeer(null);
    setGroup(null);
    setMsgs([]);
    setMembersOpen(false);
  }

  function selectDm(c: DmConversation, jumpTo?: string) {
    openDm(c.peerId, {
      id: c.peerId,
      name: c.peerName,
      identity: c.identity,
      avatarUrl: c.peerAvatarUrl,
    }, jumpTo);
    // 打开即清掉本地角标；服务端已由 refreshDmMsgs 的置读兜底
    setConvs((prev) =>
      prev.map((v) => (v.kind === "dm" && v.peerId === c.peerId ? { ...v, unread: 0 } : v)),
    );
    refreshConvs();
  }

  function selectGroup(c: GroupConversation, jumpTo?: string) {
    openGroup(c.groupId, jumpTo);
    setConvs((prev) =>
      prev.map((v) => (v.kind === "group" && v.groupId === c.groupId ? { ...v, unread: 0 } : v)),
    );
    refreshConvs();
  }

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (searching) return;
    setSearching(true);
    const r = await searchAddUserAction(query).catch(NET_FAIL);
    setSearching(false);
    if (!r.ok) {
      // 未命中：保留输入，提示重新输入
      setSearchError(r.error);
      return;
    }
    setSearchError("");
    setQuery("");
    openDm(r.data.id, r.data);
    refreshConvs();
  }

  // —— 建群面板 ——

  async function addPick() {
    if (picking || !pickQuery.trim()) return;
    setPicking(true);
    const r = await findUserForGroupAction(pickQuery).catch(NET_FAIL);
    setPicking(false);
    if (!r.ok) {
      setPickError(r.error);
      return;
    }
    if (picked.some((p) => p.id === r.data.id)) {
      setPickError("TA 已在候选列表");
      return;
    }
    setPickError("");
    setPickQuery("");
    setPicked((prev) => [...prev, r.data]);
  }

  function togglePick(p: DmPeer) {
    setPicked((prev) =>
      prev.some((x) => x.id === p.id) ? prev.filter((x) => x.id !== p.id) : [...prev, p],
    );
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    const r = await createGroupAction(newName.trim(), picked.map((p) => p.id)).catch(NET_FAIL);
    setCreating(false);
    if (!r.ok) {
      setPickError(r.error);
      return;
    }
    setNewName("");
    setPicked([]);
    setPickQuery("");
    setPickError("");
    openGroup(r.data.id);
    setGroup(r.data); // createGroupAction 已回全量 GroupInfo，先铺上再等轮询补消息
    refreshConvs();
  }

  // —— 群邀请 ——

  async function respondInvite(v: GroupInviteView, accept: boolean) {
    if (responding) return;
    setResponding(true);
    const r = await respondToGroupInviteAction(v.inviteId, accept).catch(NET_FAIL);
    setResponding(false);
    if (!r.ok) {
      setNotice(r.error);
      refreshInvites();
      return;
    }
    setInvites((prev) => prev.filter((x) => x.inviteId !== v.inviteId));
    if (accept) {
      // 接受即进群并打开（refreshGroupMsgs 会拉全量并置已读）
      openGroup(r.data.groupId);
    }
    refreshConvs();
  }

  // —— 群成员条 ——

  async function handleInviteSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!group || inviting) return;
    setInviting(true);
    const r = await inviteToGroupAction(group.id, inviteName).catch(NET_FAIL);
    setInviting(false);
    if (!r.ok) {
      setInviteError(r.error);
      return;
    }
    setInviteError("");
    setInviteName("");
    setInviteHint(`已邀请 ${r.data.inviteeName}，待对方处理`);
  }

  async function handleKick(userId: string, name: string) {
    if (!group || groupOpBusy) return;
    if (!confirm(`确认将 ${name} 移出群聊？`)) return;
    setGroupOpBusy(true);
    setGroupOpError("");
    const r = await kickMemberAction(group.id, userId).catch(NET_FAIL);
    setGroupOpBusy(false);
    if (!r.ok) {
      setGroupOpError(r.error);
      return;
    }
    refreshGroupMsgs(group.id); // 整包替换 GroupInfo，成员条随之更新
    refreshConvs();
  }

  async function handleLeave() {
    if (!group || groupOpBusy) return;
    if (!confirm("退出后需重新被邀请才能进群，确认退群？")) return;
    setGroupOpBusy(true);
    const r = await leaveGroupAction(group.id).catch(NET_FAIL);
    setGroupOpBusy(false);
    if (!r.ok) {
      setGroupOpError(r.error);
      return;
    }
    closePane(); // 先清 selection，轮询不再打这个群，不会触发「已不在群聊」横幅
    refreshConvs();
  }

  async function handleDissolve() {
    if (!group || groupOpBusy) return;
    if (!confirm("解散后消息对所有成员消失，确认解散？")) return;
    setGroupOpBusy(true);
    const r = await dissolveGroupAction(group.id).catch(NET_FAIL);
    setGroupOpBusy(false);
    if (!r.ok) {
      setGroupOpError(r.error);
      return;
    }
    closePane();
    refreshConvs();
  }

  // —— 群文件 ——

  function defaultSyncFolder(dest: LibraryDestination): string {
    const preferred = dest.scope === "personal" ? "群聊" : "群文件";
    return (
      dest.folders.find((f) => f.name === preferred)?.id ??
      dest.folders[0]?.id ??
      ""
    );
  }

  function chooseSyncDest(key: string) {
    setSyncDestKey(key);
    const dest = destinations.find((d) => d.key === key);
    if (dest) setSyncFolderId(defaultSyncFolder(dest));
  }

  /** 只拉群文件列表；打开面板时不再顺带跑「目标资源库」那组重查询 */
  async function loadGroupFiles(groupId: string, silent = false) {
    if (!silent) setGroupFilesLoading(true);
    try {
      const filesRes = await listGroupFilesAction(groupId);
      if (filesRes.ok) {
        setGroupFiles(filesRes.data);
        setGroupFilesFor(groupId);
      } else {
        setSyncMsg(filesRes.error);
      }
    } finally {
      if (!silent) setGroupFilesLoading(false);
    }
  }

  /** 目标资源库/文件夹按需加载：点「存入资源库」时才查，避免打开面板卡一下 */
  async function loadDestinations() {
    if (destinationsLoading) return;
    setDestinationsLoading(true);
    try {
      const destRes = await listLibraryDestinationsAction();
      if (!destRes.ok) {
        setSyncMsg(destRes.error);
        return;
      }
      setDestinations(destRes.data);
      const dest =
        destRes.data.find((d) => d.key === syncDestKey) ?? destRes.data[0];
      if (dest) {
        setSyncDestKey(dest.key);
        setSyncFolderId(defaultSyncFolder(dest));
      }
    } finally {
      setDestinationsLoading(false);
    }
  }

  async function toggleGroupFiles() {
    if (!group) return;
    if (groupFilesOpen) {
      setGroupFilesOpen(false);
      setSyncFile(null);
      return;
    }
    setGroupFilesOpen(true);
    setSyncFile(null);
    setSyncMsg("");
    if (groupFilesFor === group.id) {
      // 有缓存先立即展开，再后台静默刷新，避免每次开面板都等一次往返
      void loadGroupFiles(group.id, true);
    } else {
      await loadGroupFiles(group.id);
    }
  }

  function startSyncFile(f: GroupFileView) {
    setSyncFile(f);
    setSyncMode("snapshot");
    setSyncMsg("");
    if (destinations.length === 0) {
      void loadDestinations();
      return;
    }
    const dest = destinations.find((d) => d.key === syncDestKey) ?? destinations[0];
    if (dest) {
      setSyncDestKey(dest.key);
      setSyncFolderId(defaultSyncFolder(dest));
    }
  }

  async function submitSyncFile() {
    if (!group || !syncFile || syncBusy) return;
    if (destinationsLoading) {
      setSyncMsg("正在加载目标资源库，请稍候…");
      return;
    }
    const dest = destinations.find((d) => d.key === syncDestKey);
    if (!dest) {
      setSyncMsg("请选择目标资源库");
      return;
    }
    setSyncBusy(true);
    setSyncMsg("");
    try {
      const r = await syncGroupFileAction({
        groupId: group.id,
        attachmentId: syncFile.attachmentId,
        scope: dest.scope,
        teamId: dest.teamId,
        folderId: syncFolderId || null,
        mode: syncMode,
      });
      if (!r.ok) {
        setSyncMsg(r.error);
        return;
      }
      setSyncMsg(`已存入 ${dest.label}（v${r.data.version}）`);
      setSyncFile(null);
    } finally {
      setSyncBusy(false);
    }
  }

  // —— 系统消息（审批通知） ——

  /** 打开系统消息会话：和私信/群聊一样占右栏，打开即全部置读 */
  function openSystem() {
    setCreateOpen(false);
    setSelection({ kind: "system" });
    activeRef.current = { kind: "system" };
    setPeer(null);
    setGroup(null);
    setMembersOpen(false);
    setMsgs([]);
    setSendError("");
    setSystemMsgs((prev) => prev.map((m) => (m.readAt ? m : { ...m, readAt: new Date() })));
    void markSystemMessagesReadAction();
  }

  // —— 发送（私信/群聊共用一套表单） ——

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    const a = activeRef.current;
    // 系统消息会话没有输入框；这里兜底，也帮 TS 收窄出带 id 的会话
    if (sending || !a || a.kind === "system") return;
    const content = draft.trim();
    if (!content && !file && !staged) return;
    if (file && file.size > MAX_FILE_SIZE) {
      setSendError(`文件不能超过 ${MAX_FILE_SIZE_LABEL}`);
      return;
    }
    setSending(true);
    setSendError("");
    let attachmentId: string | null = staged?.id ?? null;
    if (!attachmentId && file) {
      // 先把文件流式传到服务端（不经过 server action 的 body 上限），再只带 id 发消息
      const up = await uploadFileRaw<{ id: string }>("/api/dm/attachments/upload", file);
      if (!up.ok) {
        setSending(false);
        setSendError(up.error);
        return;
      }
      attachmentId = up.data.id;
    }
    const fd = new FormData();
    fd.set("content", content);
    if (attachmentId) fd.set("attachmentId", attachmentId);
    const r = await (a.kind === "dm"
      ? sendMessageAction(a.id, fd)
      : sendGroupMessageAction(a.id, fd)
    ).catch(NET_FAIL);
    setSending(false);
    if (!r.ok) {
      setSendError(r.error);
      return;
    }
    setDraft("");
    setFile(null);
    setStaged(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
    // 自己刚发的消息必须可见：即便刚才在翻历史，也跳回底部
    pendingJumpRef.current = null;
    atBottomRef.current = true;
    forceBottomRef.current = true;
    // 两个 action 成功时都回全量；内容没变时复用旧数组，避免无谓重渲染
    applyMessages(r.data.messages);
    if (a.kind === "group" && "group" in r.data) {
      const cur = activeRef.current;
      if (cur?.kind === "group" && cur.id === a.id) setGroup(r.data.group);
    }
    refreshConvs();
  }

  function pickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0] ?? null;
    setSendError(f && f.size > MAX_FILE_SIZE ? `文件不能超过 ${MAX_FILE_SIZE_LABEL}` : "");
    setFile(f);
    if (f) setStaged(null);
  }

  /** 资源库文件 → 预上传的私信附件：发送时再挂到消息上 */
  async function pickFromLibrary(item: LibraryPickItem): Promise<string | null> {
    const res = await fetch("/api/dm/attachments/from-library", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId: item.itemId }),
    });
    const data = (await res.json().catch(() => null)) as
      | {
          id?: string;
          filename?: string;
          mimeType?: string | null;
          size?: number;
          error?: string;
        }
      | null;
    if (!res.ok || !data?.id) return data?.error ?? "添加失败，请重试";
    setFile(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
    setStaged({
      id: data.id,
      filename: data.filename ?? item.filename,
      mimeType: data.mimeType ?? item.mimeType,
      size: data.size ?? item.size,
    });
    setSendError("");
    return null;
  }

  // —— 渲染 ——

  // 模式切换按钮（消息界面右上角；两种模式里按钮位置相同）：
  // 整页点它 → 固定为浮窗模式并弹回上一页；浮窗点它 → 固定为整页模式回到整页。
  // 模式是持久的，切换后所有入口（顶栏按钮/导航/网址）都按新模式走。
  const panel = useMessagesPanel();
  const modeToggle = panel ? (
    <button
      type="button"
      onClick={() => {
        writeHandoffFromSelection(selection);
        panel.switchMode();
      }}
      className="ac-btn-ghost inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs"
      title={
        variant === "page"
          ? "收进右侧浮窗并固定为浮窗模式，回到进消息前的页面"
          : "展开为整页消息并固定为整页模式"
      }
    >
      {variant === "page" ? (
        <svg
          viewBox="0 0 24 24"
          className="h-3.5 w-3.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M15 4v16" />
        </svg>
      ) : (
        <svg
          viewBox="0 0 24 24"
          className="h-3.5 w-3.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M8 3H5a2 2 0 0 0-2 2v3" />
          <path d="M16 3h3a2 2 0 0 1 2 2v3" />
          <path d="M8 21H5a2 2 0 0 1-2-2v-3" />
          <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
        </svg>
      )}
      {variant === "page" ? "切换为浮窗" : "切换为整页"}
    </button>
  ) : null;

  const dmRows = convs.filter((c): c is DmConversation & { kind: "dm" } => c.kind === "dm");
  const dmPeers: DmPeer[] = dmRows.map((c) => ({
    id: c.peerId,
    name: c.peerName,
    identity: c.identity,
    avatarUrl: c.peerAvatarUrl,
  }));
  // 建群候选 = 已搜索添加的人（置顶）+ 私信会话里还没勾的人
  const pickCandidates: DmPeer[] = [
    ...picked,
    ...dmPeers.filter((p) => !picked.some((x) => x.id === p.id)),
  ];

  function rowCls(active: boolean) {
    return `message-row flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors ${
      active ? "is-active bg-primary-soft" : "hover:bg-sunken"
    }`;
  }

  function openContextMenu(
    event: { preventDefault: () => void; clientX: number; clientY: number },
    title: string,
    entries: ContextMenuEntry[],
  ) {
    event.preventDefault();
    setContextMenu({ x: event.clientX, y: event.clientY, title, entries });
  }

  async function copyWithNotice(text: string, label: string) {
    const ok = await copyTextToClipboard(text);
    setNotice(ok ? `${label}已复制到剪贴板` : "复制失败，请手动选择文本复制");
  }

  function downloadMessageAttachment(att: { id: string; filename: string }) {
    const link = document.createElement("a");
    link.href = `/api/dm/attachments/${att.id}`;
    link.download = att.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function messageMenuEntries(
    message: ChatMessage,
    source: { kind: "dm" | "group"; id: string; label: string },
  ): ContextMenuEntry[] {
    const entries: ContextMenuEntry[] = [];
    const content = message.content;
    const attachment = message.attachment;
    if (content) {
      entries.push({
        kind: "action",
        label: "复制消息内容",
        onSelect: () => void copyWithNotice(content, "消息内容"),
      });
    }
    entries.push({
      kind: "action",
      label: "转发…",
      disabled: (!content && !attachment) || forwardBusy,
      onSelect: () => {
        setForwardError("");
        setForwardMessage({
          sourceType: source.kind,
          sourceId: source.id,
          messageId: message.id,
          sourceLabel: source.label,
          sourcePreview: content || (attachment ? `[文件] ${attachment.filename}` : ""),
        });
      },
    });
    if (message.mine) {
      entries.push({
        kind: "action",
        label: "删除消息",
        danger: true,
        disabled: deletingMessageId !== null,
        onSelect: () => void deleteMessage(source.kind, source.id, message.id),
      });
    }
    if (attachment) {
      if (entries.length > 0) entries.push({ kind: "separator" });
      entries.push({
        kind: "action",
        label: "复制附件链接",
        onSelect: () =>
          void copyWithNotice(
            `${window.location.origin}/api/dm/attachments/${attachment.id}`,
            "附件链接",
          ),
      });
      entries.push({
        kind: "action",
        label: "下载附件",
        onSelect: () => downloadMessageAttachment(attachment),
      });
    }
    return entries;
  }

  async function submitForward(target: ForwardTarget) {
    if (!forwardMessage || forwardBusy) return;
    const source = forwardMessage;
    setForwardBusy(true);
    setForwardError("");
    const r = await forwardMessageAction({
      sourceType: source.sourceType,
      sourceId: source.sourceId,
      messageId: source.messageId,
      targetKind: target.kind,
      targetId: target.id,
    }).catch(NET_FAIL);
    setForwardBusy(false);
    if (!r.ok) {
      setForwardError(r.error);
      return;
    }
    setForwardMessage(null);
    setNotice(`已转发给 ${r.data.targetName}`);
    const active = activeRef.current;
    if (active) {
      if (target.kind === "dm" && active.kind === "dm" && active.id === target.id) {
        void refreshDmMsgs(target.id);
      } else if (target.kind === "group" && active.kind === "group" && active.id === target.id) {
        void refreshGroupMsgs(target.id);
      }
    }
    refreshConvs();
  }

  async function deleteMessage(
    kind: "dm" | "group",
    conversationId: string,
    messageId: string,
  ) {
    if (deletingMessageId) return;
    if (!window.confirm("删除这条消息？删除后其他参与者也将无法看到，且不可恢复。")) return;
    setDeletingMessageId(messageId);
    setNotice("");
    const r = await deleteMessageAction({ kind, conversationId, messageId }).catch(NET_FAIL);
    setDeletingMessageId(null);
    if (!r.ok) {
      setNotice(r.error);
      return;
    }
    setMsgs((prev) => prev.filter((m) => m.id !== messageId));
    setNotice("消息已删除");
    refreshConvs();
  }

  function systemConversationMenuEntries(): ContextMenuEntry[] {
    const entries: ContextMenuEntry[] = [
      { kind: "action", label: "打开系统消息", onSelect: openSystem },
    ];
    const latest = systemMsgs[0];
    if (latest) {
      entries.push({ kind: "separator" });
      entries.push({
        kind: "action",
        label: "复制最近一条消息",
        onSelect: () => void copyWithNotice(latest.content, "系统消息"),
      });
    }
    return entries;
  }

  function dmConversationMenuEntries(c: DmConversation): ContextMenuEntry[] {
    const entries: ContextMenuEntry[] = [
      { kind: "action", label: "打开对话", onSelect: () => selectDm(c) },
      { kind: "action", label: "复制对方名称", onSelect: () => void copyWithNotice(c.peerName, "名称") },
    ];
    if (c.preview) {
      entries.push({
        kind: "action",
        label: "复制最近一条消息",
        onSelect: () => void copyWithNotice(c.preview ?? "", "最近消息"),
      });
    }
    return entries;
  }

  function groupConversationMenuEntries(c: GroupConversation): ContextMenuEntry[] {
    const entries: ContextMenuEntry[] = [
      { kind: "action", label: "打开群聊", onSelect: () => selectGroup(c) },
      { kind: "action", label: "复制群名称", onSelect: () => void copyWithNotice(c.name, "群名称") },
      {
        kind: "action",
        label: "打开群管理",
        onSelect: () => {
          selectGroup(c);
          setMembersOpen(true);
        },
      },
      {
        kind: "action",
        label: "打开群文件",
        onSelect: () => {
          selectGroup(c);
          setGroupFilesOpen(true);
          setSyncFile(null);
          setSyncMsg("");
          void loadGroupFiles(c.groupId);
        },
      },
    ];
    if (c.preview) {
      entries.push({ kind: "separator" });
      entries.push({
        kind: "action",
        label: "复制最近一条消息",
        onSelect: () => void copyWithNotice(c.preview ?? "", "最近消息"),
      });
    }
    return entries;
  }

  const sendForm = (
    <form onSubmit={handleSend} className="message-composer shrink-0 border-t border-line p-3" data-tutorial="messages-composer">
      {(file || staged) && (
        <p className="mb-2 flex items-center gap-2 rounded-field bg-sunken px-2.5 py-1.5 text-xs text-ink-soft">
          <FileTypeIcon
            filename={staged?.filename ?? file!.name}
            mimeType={staged?.mimeType ?? file!.type}
            className="h-4 w-4 shrink-0"
          />
          <span className="min-w-0 flex-1 truncate">
            {staged?.filename ?? file!.name}
          </span>
          <button
            type="button"
            onClick={() => {
              setFile(null);
              setStaged(null);
              if (fileInputRef.current) fileInputRef.current.value = "";
            }}
            className="text-ink-faint hover:text-high"
            aria-label="移除附件"
          >
            ×
          </button>
        </p>
      )}
      {sendError && <p className="mb-2 text-xs text-high">{sendError}</p>}
      <div className="flex items-end gap-2">
        <input
          ref={fileInputRef}
          type="file"
          className="hidden"
          onChange={pickFile}
          aria-label="选择文件"
        />
        <AttachmentSourceButton
          onLocal={() => fileInputRef.current?.click()}
          onLibrary={() => setLibraryOpen(true)}
          disabled={sending}
          title={`添加附件（≤${MAX_FILE_SIZE_LABEL}）`}
          className="ac-btn-ghost px-2.5 py-2 text-sm"
        />
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // Enter 发送，Shift+Enter 换行——QQ 同款习惯
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
          rows={1}
          className="max-h-32 min-h-9 flex-1 resize-none rounded-field border border-line-strong bg-surface px-3 py-2 text-sm outline-none focus:border-primary"
          aria-label="消息内容"
        />
        <button
          type="submit"
          disabled={sending || (!draft.trim() && !file && !staged)}
          className="ac-btn px-4 py-2 text-sm"
        >
          {sending ? "发送中…" : "发送"}
        </button>
      </div>
      {libraryOpen && (
        <LibraryPicker
          open
          onClose={() => setLibraryOpen(false)}
          onSelect={pickFromLibrary}
          title="从资源库添加附件"
          hint="选中后会预上传为这条私信/群消息的附件，点发送才真正发出去。"
        />
      )}
    </form>
  );

  return (
    <div
      className={
        variant === "panel" ? "flex min-h-0 flex-1 flex-col" : "proj-page-enter messages-page"
      }
      data-tutorial="messages-page"
    >
      {detailRow && (
        <SystemApprovalModal
          approvalId={detailRow.approvalId}
          canDecide={detailRow.canDecide}
          timeZone={timeZone}
          onClose={() => setDetailRow(null)}
          onDecided={() => {
            setDetailRow(null);
            refreshSystemMsgs();
          }}
        />
      )}
      {variant === "panel" ? (
        // 浮窗自己的头部条：左「消息」，右侧模式切换与关闭。
        // 以前这里只有一枚靠右的「切换为整页」，独占一行、左边全空，
        // 抽屉顶部于是空出两条留白；现在头部条贴住抽屉上沿，两栏内容顶到边。
        <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
          <span
            aria-hidden
            className="grid h-7 w-7 place-items-center rounded-full bg-primary-soft text-sm"
          >
            💬
          </span>
          <span className="text-sm font-semibold text-ink">消息</span>
          {modeToggle && <div className="ml-auto flex items-center gap-1">{modeToggle}</div>}
          {panel && (
            <button
              type="button"
              onClick={() => panel.toggleDrawer()}
              aria-label="关闭消息浮窗"
              title="关闭"
              className="grid h-8 w-8 place-items-center rounded-field text-ink-faint transition-colors hover:bg-sunken hover:text-ink"
            >
              <svg
                viewBox="0 0 24 24"
                className="h-4 w-4"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden
              >
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          )}
        </header>
      ) : (
        modeToggle && <div className="message-mode-toggle mb-2 flex justify-end">{modeToggle}</div>
      )}
      {notice && (
        <div
          className={`message-notice flex items-center justify-between px-3 py-1.5 text-xs text-ink-soft ${
            variant === "panel" ? "mx-3 mt-2" : "mb-2"
          }`}
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice("")}
            className="text-ink-faint hover:text-ink"
            aria-label="关闭提示"
          >
            ×
          </button>
        </div>
      )}
      <div
        ref={paneGridRef}
        data-selection={selection ? "1" : "0"}
        style={{ "--msg-list-width": `${listWidth}px` } as CSSProperties}
        className={`messages-shell ${variant === "panel" ? "messages-shell-panel" : "messages-shell-page"} relative grid grid-cols-1 overflow-hidden sm:grid-cols-[var(--msg-list-width,280px)_minmax(0,1fr)] ${
          variant === "panel"
            ? // 浮窗里撑满抽屉、不要外框（抽屉自带边框与底色），左栏收窄给聊天区腾地方
              "min-h-0 flex-1 sm:grid-cols-[var(--msg-list-width,220px)_minmax(0,1fr)]"
            : "min-h-[480px]"
        }`}
      >
        {/* 左栏与聊天区之间的可拖动分界（桌面端） */}
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="拖动调整消息列表宽度"
          aria-valuemin={splitMin}
          aria-valuemax={splitMax}
          aria-valuenow={listWidth}
          onPointerDown={onSplitterPointerDown}
          onKeyDown={onSplitterKeyDown}
          title="拖动调整宽度（←/→，Home 复位）"
          className="group absolute inset-y-0 z-20 hidden w-1.5 -translate-x-1/2 cursor-col-resize touch-none outline-none sm:block"
          style={{ left: "var(--msg-list-width)" }}
        >
          <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-line transition-colors group-hover:bg-primary/60 group-focus-visible:bg-primary" />
          <span className="absolute left-1/2 top-1/2 h-10 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-line opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
        </div>
        {/* 左栏：搜索 + 建群 + 邀请 + 统一消息列表 */}
        <aside
          data-tutorial="messages-sidebar"
          className={`message-sidebar min-w-0 flex-col ${selection ? "hidden sm:flex" : "flex"}`}
        >
          <form onSubmit={handleSearch} className="message-sidebar-search p-3">
            <div className="flex gap-2">
              <input
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSearchError("");
                }}
                placeholder="搜用户名，找人开聊"
                className="min-w-0 flex-1 rounded-field border border-line-strong bg-surface px-3 py-1.5 text-sm outline-none focus:border-primary"
                aria-label="搜索用户名"
              />
              <button type="submit" disabled={searching || !query.trim()} className="ac-btn px-3 py-1.5 text-sm">
                {searching ? "…" : "搜索"}
              </button>
            </div>
            {searchError && <p className="mt-2 text-xs text-high">{searchError}</p>}
            <button
              type="button"
              onClick={() => setCreateOpen((v) => !v)}
              className={`ac-btn-ghost mt-2 w-full justify-center py-1.5 text-sm ${createOpen ? "border-primary text-primary" : ""}`}
            >
              ＋ 发起群聊
            </button>
          </form>

          {createOpen && (
            <form
              onSubmit={handleCreate}
              className="message-sidebar-create p-3"
            >
              <input
                value={newName}
                onChange={(e) => {
                  setNewName(e.target.value);
                  setPickError("");
                }}
                maxLength={30}
                placeholder="群聊名称"
                className="w-full rounded-field border border-line-strong bg-surface px-3 py-1.5 text-sm outline-none focus:border-primary"
                aria-label="群聊名称"
              />
              <div className="mt-2 flex gap-2">
                <input
                  value={pickQuery}
                  onChange={(e) => {
                    setPickQuery(e.target.value);
                    setPickError("");
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      addPick();
                    }
                  }}
                  placeholder="用户名搜索并添加成员"
                  className="min-w-0 flex-1 rounded-field border border-line-strong bg-surface px-3 py-1.5 text-sm outline-none focus:border-primary"
                  aria-label="搜索要加入群聊的用户名"
                />
                <button
                  type="button"
                  onClick={addPick}
                  disabled={picking || !pickQuery.trim()}
                  className="ac-btn-ghost px-3 py-1.5 text-sm"
                >
                  {picking ? "…" : "添加"}
                </button>
              </div>
              {pickError && <p className="mt-2 text-xs text-high">{pickError}</p>}
              {pickCandidates.length > 0 && (
                <ul className="mt-2 max-h-40 overflow-y-auto">
                  {pickCandidates.map((p) => {
                    const checked = picked.some((x) => x.id === p.id);
                    return (
                      <li key={p.id}>
                        <label className="flex cursor-pointer items-center gap-2 rounded-field px-2 py-1.5 hover:bg-sunken">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => togglePick(p)}
                            className="accent-primary"
                          />
                          <Avatar name={p.name} url={p.avatarUrl} className="h-6 w-6 text-xs" />
                          <span className="min-w-0 flex-1 truncate text-sm text-ink">{p.name}</span>
                          <IdentityBadge identity={p.identity} className="scale-90" />
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="mt-1 text-xs text-ink-faint">已选 {picked.length} 人（上限 49）</p>
              <button
                type="submit"
                disabled={creating || !newName.trim()}
                className="ac-btn mt-2 w-full justify-center py-1.5 text-sm"
              >
                {creating ? "创建中…" : "创建群聊"}
              </button>
            </form>
          )}

          {invites.length > 0 && (
            <div className="message-invites">
              <button
                type="button"
                onClick={() => setInvitesOpen((v) => !v)}
                className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-sunken"
              >
                <span
                  aria-hidden
                  className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary-soft text-base"
                >
                  👥
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-ink">群聊邀请</span>
                  <span className="block truncate text-xs text-ink-faint">
                    「{invites[0].groupName}」{invites[0].inviterName} 邀请你进群
                    {invites.length > 1 ? ` 等 ${invites.length} 条` : ""}
                  </span>
                </span>
                {!invitesOpen && <UnreadBadge count={invites.length} />}
              </button>
              {invitesOpen && (
                <ul className="pb-2">
                  {invites.map((v) => (
                    <li key={v.inviteId} className="flex items-center gap-2 py-1.5 pl-14 pr-3">
                      <span className="min-w-0 flex-1 truncate text-xs text-ink-soft">
                        「{v.groupName}」{v.inviterName} 邀请你进群
                      </span>
                      <button
                        type="button"
                        disabled={responding}
                        onClick={() => respondInvite(v, true)}
                        className="ac-btn px-2.5 py-1 text-xs"
                      >
                        进群
                      </button>
                      <button
                        type="button"
                        disabled={responding}
                        onClick={() => respondInvite(v, false)}
                        className="ac-btn-ghost px-2.5 py-1 text-xs"
                      >
                        拒绝
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="message-conv-list min-h-0 flex-1 overflow-y-auto" data-tutorial="messages-conv-list">
            <ul>
              {/* 系统消息与私信/群聊同列一条会话：点开在右栏展示，审批动作与跳转都在里面 */}
              <li>
                <button
                  type="button"
                  onClick={openSystem}
                  onContextMenu={(e) =>
                    openContextMenu(e, "系统消息", systemConversationMenuEntries())
                  }
                  className={rowCls(selection?.kind === "system")}
                >
                  <span
                    aria-hidden
                    className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary-soft text-base"
                  >
                    🔔
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-ink">系统消息</span>
                    <span className="block truncate text-xs text-ink-faint">
                      {systemMsgs[0]
                        ? systemMsgs[0].content
                        : "审批申请与结果都会出现在这里"}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    {systemMsgs[0] && (
                      <span className="text-[11px] text-ink-faint">
                        {fmtListTime(timeZone, systemMsgs[0].createdAt.toISOString())}
                      </span>
                    )}
                    {systemMsgs.some((m) => !m.readAt) && (
                      <UnreadBadge count={systemMsgs.filter((m) => !m.readAt).length} />
                    )}
                  </span>
                </button>
              </li>
              {convs.map((c) =>
                c.kind === "dm" ? (
                    <li key={`dm-${c.peerId}`}>
                      <button
                        type="button"
                        onClick={() => selectDm(c)}
                        onContextMenu={(e) =>
                          openContextMenu(e, `私信 · ${c.peerName}`, dmConversationMenuEntries(c))
                        }
                        className={rowCls(selection?.kind === "dm" && selection.id === c.peerId)}
                      >
                        <Avatar name={c.peerName} url={c.peerAvatarUrl} className="h-10 w-10 text-base" />
                        <span className="min-w-0 flex-1">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">
                              {c.peerName}
                            </span>
                            <IdentityBadge identity={c.identity} className="shrink-0 scale-90" />
                          </span>
                          <span className="block truncate text-xs text-ink-faint">
                            {c.preview ? `${c.lastMine ? "我：" : ""}${c.preview}` : "打个招呼吧"}
                          </span>
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          {c.lastAt && (
                            <span className="whitespace-nowrap text-[11px] text-ink-faint">
                              {fmtListTime(timeZone, c.lastAt)}
                            </span>
                          )}
                          {c.unread > 0 && <UnreadBadge count={c.unread} />}
                        </span>
                      </button>
                    </li>
                  ) : (
                    <li key={`group-${c.groupId}`}>
                      <button
                        type="button"
                        onClick={() => selectGroup(c)}
                        onContextMenu={(e) =>
                          openContextMenu(e, `群聊 · ${c.name}`, groupConversationMenuEntries(c))
                        }
                        className={rowCls(selection?.kind === "group" && selection.id === c.groupId)}
                      >
                        <Avatar name={c.name} className="h-10 w-10 text-base" />
                        <span className="min-w-0 flex-1">
                          <span className="block min-w-0 truncate text-sm font-medium text-ink">
                            {c.name}
                          </span>
                          <span className="block truncate text-xs text-ink-faint">
                            {c.preview
                              ? `${c.lastMine ? "我：" : c.lastSenderName ? `${c.lastSenderName}：` : ""}${c.preview}`
                              : `${c.memberCount} 人，说点什么吧`}
                          </span>
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          {c.lastAt && (
                            <span className="whitespace-nowrap text-[11px] text-ink-faint">
                              {fmtListTime(timeZone, c.lastAt)}
                            </span>
                          )}
                          {c.unread > 0 && <UnreadBadge count={c.unread} />}
                        </span>
                      </button>
                    </li>
                  ),
              )}
            </ul>
            {convs.length === 0 && (
              <p className="px-4 py-3 text-xs text-ink-faint">
                还没有私信或群聊。上方搜索对方 用户名 开聊，或发起群聊。
              </p>
            )}
          </div>
        </aside>

        {/* 右栏：聊天窗口（私信 / 群聊 / 系统消息） */}
        <section
          className={`message-pane min-h-0 min-w-0 flex-col overflow-hidden ${selection ? "flex" : "hidden sm:flex"}`}
        >
          {selection?.kind === "dm" && peer ? (
            <>
              <header className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-3">
                <button
                  type="button"
                  onClick={closePane}
                  className="chat-back back-circle shrink-0 text-sm text-ink-soft hover:text-primary sm:hidden"
                  aria-label="返回消息列表"
                >
                  ←
                </button>
                <Avatar name={peer.name} url={peer.avatarUrl} className="h-8 w-8 shrink-0" />
                <span
                  className="min-w-0 max-w-full truncate text-sm font-semibold text-ink"
                  title={peer.name}
                >
                  {peer.name}
                </span>
                <IdentityBadge identity={peer.identity} className="ml-auto shrink-0" />
              </header>


              <div
                ref={listRef}
                onScroll={handleListScroll}
                data-tutorial="messages-thread"
                className="message-thread min-h-0 flex-1 space-y-3 overflow-y-auto p-4"
              >
                {msgs.length === 0 && (
                  <p className="pt-8 text-center text-xs text-ink-faint">
                    还没有消息，发送第一条吧（支持传文件，单个 ≤ 1GB）
                  </p>
                )}
                {msgs.map((m) => {
                  const dm = m as DmMessageView;
                  return (
                    <div
                      key={dm.id}
                      data-message-id={dm.id}
                      className={`flex min-w-0 scroll-mt-4 ${dm.mine ? "justify-end" : "justify-start"}`}
                      onContextMenu={(e) =>
                        openContextMenu(
                          e,
                          "消息操作",
                          messageMenuEntries(dm, {
                            kind: "dm",
                            id: selection.id,
                            label: `与 ${peer.name} 的私信`,
                          }),
                        )
                      }
                    >
                      <div className={`max-w-[75%] ${dm.mine ? "items-end" : "items-start"} flex flex-col gap-0.5`}>
                        <div
                          className={`message-bubble min-w-0 max-w-full break-words rounded-2xl px-3.5 py-2 text-sm transition-shadow ${
                            dm.mine
                              ? "message-bubble-mine rounded-br-sm bg-primary text-white"
                              : "message-bubble-other rounded-bl-sm border border-line bg-sunken text-ink"
                          } ${highlightId === dm.id ? "ring-2 ring-primary ring-offset-2 ring-offset-surface" : ""}`}
                        >
                          {dm.content && <p className="whitespace-pre-wrap">{dm.content}</p>}
                          {dm.attachment && <AttachmentLink att={dm.attachment} mine={dm.mine} />}
                        </div>
                        <span className="px-1 text-[11px] text-ink-faint">
                          {fmtTime(timeZone, dm.createdAt)}
                          {dm.mine && (dm.readAt ? " · 已读" : " · 未读")}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {sendForm}
            </>
          ) : selection?.kind === "group" ? (
            <>
              <header className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-3">
                <button
                  type="button"
                  onClick={closePane}
                  className="chat-back back-circle shrink-0 text-sm text-ink-soft hover:text-primary sm:hidden"
                  aria-label="返回消息列表"
                >
                  ←
                </button>
                <Avatar name={group?.name ?? "?"} className="h-8 w-8 shrink-0" />
                <span
                  className="min-w-0 max-w-full truncate text-sm font-semibold text-ink"
                  title={group?.name}
                >
                  {group?.name ?? "…"}
                </span>
                {group && (
                  <>
                    <span className="message-member-count shrink-0 text-xs text-ink-faint">
                      {group.memberCount} 人
                    </span>
                    {/* 群管理（邀请/踢人/退群/解散）入口：给个明确的按键，别让人靠猜「N 人」找入口 */}
                    <div className="message-head-actions ml-auto flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setMembersOpen((v) => !v)}
                        className={`ac-btn-ghost shrink-0 whitespace-nowrap px-2.5 py-1 text-xs ${membersOpen ? "is-active" : ""}`}
                        title="成员与群管理"
                      >
                        群管理
                      </button>
                      <button
                        type="button"
                        onClick={() => void toggleGroupFiles()}
                        className={`ac-btn-ghost shrink-0 whitespace-nowrap px-2.5 py-1 text-xs ${groupFilesOpen ? "is-active" : ""}`}
                        title="查看并同步群文件到资源库"
                      >
                        群文件
                      </button>
                    </div>
                  </>
                )}
              </header>

              {membersOpen && group && (
                <div className="message-subpanel ac-step-in max-h-[46vh] min-w-0 shrink-0 overflow-y-auto overflow-x-hidden p-3">
                  <form onSubmit={handleInviteSubmit} className="flex gap-2">
                    <input
                      value={inviteName}
                      onChange={(e) => {
                        setInviteName(e.target.value);
                        setInviteError("");
                      }}
                      placeholder="输入用户名邀请进群"
                      className="min-w-0 flex-1 rounded-field border border-line-strong bg-surface px-3 py-1.5 text-sm outline-none focus:border-primary"
                      aria-label="邀请用户名"
                    />
                    <button
                      type="submit"
                      disabled={inviting || !inviteName.trim()}
                      className="ac-btn px-3 py-1.5 text-sm"
                    >
                      {inviting ? "…" : "邀请"}
                    </button>
                  </form>
                  {inviteError && <p className="mt-1.5 text-xs text-high">{inviteError}</p>}
                  {inviteHint && <p className="mt-1.5 text-xs text-done">{inviteHint}</p>}
                  <ul className="mt-2 flex flex-wrap gap-1.5">
                    {group.members.map((m) => (
                      <li
                        key={m.userId}
                        className="flex items-center gap-1 rounded-full border border-line bg-sunken py-0.5 pl-1 pr-2"
                      >
                        <Avatar name={m.name} className="h-5 w-5 text-[10px]" />
                        <span className="text-xs text-ink">{m.name}</span>
                        {m.userId === group.ownerId ? (
                          <span className="ac-badge bg-primary-soft text-primary">群主</span>
                        ) : (
                          <IdentityBadge identity={m.identity} className="scale-90" />
                        )}
                        {group.amOwner && m.userId !== group.ownerId && (
                          <button
                            type="button"
                            disabled={groupOpBusy}
                            onClick={() => handleKick(m.userId, m.name)}
                            className="text-ink-faint hover:text-high"
                            aria-label={`移除 ${m.name}`}
                          >
                            ×
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                  {groupOpError && <p className="mt-1.5 text-xs text-high">{groupOpError}</p>}
                  <div className="mt-2 flex justify-end">
                    {group.amOwner ? (
                      <button
                        type="button"
                        disabled={groupOpBusy}
                        onClick={handleDissolve}
                        className="ac-btn-ghost px-2.5 py-1 text-xs hover:border-high hover:text-high"
                      >
                        解散群聊
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={groupOpBusy}
                        onClick={handleLeave}
                        className="ac-btn-ghost px-2.5 py-1 text-xs"
                      >
                        退群
                      </button>
                    )}
                  </div>
                </div>
              )}

              {groupFilesOpen && group && (
                <div className="message-subpanel ac-step-in max-h-[46vh] min-w-0 shrink-0 overflow-y-auto overflow-x-hidden p-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="text-xs font-medium text-ink-soft">群文件</span>
                    <span className="text-xs text-ink-faint">{groupFiles.length} 个</span>
                    <button
                      type="button"
                      className="ml-auto shrink-0 text-xs text-primary underline"
                      onClick={() => void loadGroupFiles(group.id)}
                    >
                      {groupFilesLoading ? "刷新中…" : "刷新"}
                    </button>
                  </div>
                  {groupFilesLoading && groupFiles.length === 0 ? (
                    <div className="mt-2 space-y-1.5" aria-label="正在加载群文件">
                      {[0, 1, 2].map((i) => (
                        <div
                          key={i}
                          className="h-9 animate-pulse rounded-field bg-sunken"
                          style={{ animationDelay: `${i * 80}ms` }}
                        />
                      ))}
                    </div>
                  ) : groupFiles.length === 0 ? (
                    <p className="mt-2 text-xs text-ink-faint">
                      群里还没有文件，发一条带文件的消息吧。
                    </p>
                  ) : (
                    <ul className="mt-2 space-y-1 overflow-x-hidden">
                      {groupFiles.map((f, index) => (
                        <li
                          key={f.attachmentId}
                          className="ac-step-in flex min-w-0 flex-wrap items-center gap-2 rounded px-1 py-1 hover:bg-sunken"
                          style={{ animationDelay: `${Math.min(index, 8) * 24}ms` }}
                        >
                          <FileTypeIcon
                            filename={f.filename}
                            mimeType={f.mimeType}
                            className="h-4 w-4 shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <span className="block truncate text-sm text-ink" title={f.filename}>
                              {f.filename}
                            </span>
                            <span className="block truncate text-xs text-ink-faint">
                              {fmtSize(f.size)} · {f.senderName} ·{" "}
                              {fmtTime(timeZone, f.createdAt)}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="shrink-0 whitespace-nowrap text-xs text-primary underline"
                            onClick={() => setGroupFilePreview(f)}
                          >
                            预览
                          </button>
                          <a
                            href={`/api/dm/attachments/${f.attachmentId}`}
                            download={f.filename}
                            className="shrink-0 whitespace-nowrap text-xs text-primary underline"
                          >
                            下载
                          </a>
                          <button
                            type="button"
                            className="shrink-0 whitespace-nowrap text-xs text-ink-soft underline"
                            onClick={() => startSyncFile(f)}
                          >
                            存入资源库
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}

                  {syncFile && (
                    <div className="ac-pop-in mt-2 min-w-0 rounded-field border border-line bg-surface p-2.5">
                      <p className="min-w-0 truncate text-xs font-medium text-ink">
                        存入资源库：{syncFile.filename}
                      </p>
                      {destinationsLoading && destinations.length === 0 ? (
                        <p className="mt-2 animate-pulse text-xs text-ink-faint">
                          正在加载目标资源库…
                        </p>
                      ) : (
                      <div className="mt-2 flex min-w-0 flex-wrap gap-2">
                        <select
                          value={syncDestKey}
                          onChange={(e) => chooseSyncDest(e.target.value)}
                          className="ac-field min-w-0 max-w-full flex-1 truncate text-xs"
                          aria-label="目标资源库"
                        >
                          {destinations.map((d) => (
                            <option key={d.key} value={d.key}>
                              {d.label}
                            </option>
                          ))}
                        </select>
                        <select
                          value={syncFolderId}
                          onChange={(e) => setSyncFolderId(e.target.value)}
                          className="ac-field min-w-0 max-w-full flex-1 truncate text-xs"
                          aria-label="目标文件夹"
                        >
                          {(destinations.find((d) => d.key === syncDestKey)?.folders ?? []).map(
                            (folder) => (
                              <option key={folder.id} value={folder.id}>
                                {" ".repeat(folder.depth * 2)}
                                {folder.name}
                              </option>
                            ),
                          )}
                        </select>
                      </div>
                      )}
                      <div className="mt-2 space-y-1 text-xs text-ink-soft">
                        <label className="flex items-start gap-1.5">
                          <input
                            type="radio"
                            className="mt-0.5"
                            checked={syncMode === "live"}
                            onChange={() => setSyncMode("live")}
                          />
                          <span>实时跟进：同群同名新文件自动接续成新版本</span>
                        </label>
                        <label className="flex items-start gap-1.5">
                          <input
                            type="radio"
                            className="mt-0.5"
                            checked={syncMode === "snapshot"}
                            onChange={() => setSyncMode("snapshot")}
                          />
                          <span>仅同步当前版本</span>
                        </label>
                      </div>
                      <div className="mt-2 flex gap-2">
                        <button
                          type="button"
                          className="ac-btn px-2.5 py-1 text-xs"
                          disabled={syncBusy || destinationsLoading || destinations.length === 0}
                          onClick={() => void submitSyncFile()}
                        >
                          {syncBusy ? "存入中…" : "确认存入"}
                        </button>
                        <button
                          type="button"
                          className="ac-btn-ghost px-2.5 py-1 text-xs"
                          onClick={() => setSyncFile(null)}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}
                  {syncMsg && <p className="mt-2 text-xs text-ink-soft">{syncMsg}</p>}
                </div>
              )}
              <div
                ref={listRef}
                onScroll={handleListScroll}
                data-tutorial="messages-thread"
                className="message-thread min-h-0 flex-1 space-y-3 overflow-y-auto p-4"
              >
                {msgs.length === 0 && (
                  <p className="pt-8 text-center text-xs text-ink-faint">
                    还没有消息，发第一条吧（支持传文件，单个 ≤ 1GB）
                  </p>
                )}
                {msgs.map((m) => (
                  <GroupBubble
                    key={m.id}
                    m={m as GroupMessageView}
                    tz={timeZone}
                    highlighted={highlightId === m.id}
                    onContextMenu={(e) =>
                      openContextMenu(
                        e,
                        "消息操作",
                        messageMenuEntries(m as GroupMessageView, {
                          kind: "group",
                          id: selection.id,
                          label: `群聊「${group?.name ?? "群聊"}」`,
                        }),
                      )
                    }
                  />
                ))}
              </div>

              {sendForm}
            </>
          ) : selection?.kind === "system" ? (
            <>
              <header className="flex items-center gap-2 border-b border-line px-4 py-3">
                <button
                  type="button"
                  onClick={closePane}
                  className="chat-back back-circle text-sm text-ink-soft hover:text-primary sm:hidden"
                  aria-label="返回消息列表"
                >
                  ←
                </button>
                <span
                  aria-hidden
                  className="grid h-8 w-8 place-items-center rounded-full bg-primary-soft text-base"
                >
                  🔔
                </span>
                <span className="min-w-0 truncate text-sm font-semibold text-ink">系统消息</span>
                <span className="chat-head-hint ml-auto text-xs text-ink-faint">
                  审批申请与结果
                </span>
              </header>

              {/* 系统消息只是通知流：没有输入框，审批人可直接通过/拒绝并填写拒绝原因 */}
              <div className="message-thread message-thread-system min-h-0 flex-1 overflow-y-auto">
                {systemMsgs.length === 0 ? (
                  <p className="pt-8 text-center text-xs text-ink-faint">暂无系统消息</p>
                ) : (
                  <ul className="system-msg-list divide-y divide-line">
                    {systemMsgs.map((m) => (
                      <SystemMessageItem
                        key={m.id}
                        m={m}
                        timeZone={timeZone}
                        onOpenDetail={setDetailRow}
                        onDecided={refreshSystemMsgs}
                        onContextMenu={(e) =>
                          openContextMenu(e, "系统消息操作", [
                            {
                              kind: "action",
                              label: "复制消息内容",
                              onSelect: () => void copyWithNotice(m.content, "系统消息"),
                            },
                            {
                              kind: "action",
                              label:
                                m.approvalType === "task_done"
                                  ? "查看完成情况"
                                  : "查看申请详情",
                              onSelect: () => setDetailRow(m),
                            },
                          ])
                        }
                      />
                    ))}
                  </ul>
                )}
              </div>
            </>
          ) : (
            <div className="message-empty grid flex-1 place-items-center text-sm text-ink-faint">
              <div className="message-empty-card">
                <span className="message-empty-icon" aria-hidden>
                  💬
                </span>
                <p className="message-empty-title">选择一段对话</p>
                <p className="message-empty-sub">或搜索用户名，开始新的聊天</p>
              </div>
            </div>
          )}
        </section>
      </div>

      {forwardMessage && (
        <MessageForwardDialog
          sourceLabel={forwardMessage.sourceLabel}
          sourcePreview={forwardMessage.sourcePreview}
          conversations={convs}
          busy={forwardBusy}
          error={forwardError}
          onClose={() => {
            if (forwardBusy) return;
            setForwardMessage(null);
            setForwardError("");
          }}
          onSubmit={(target) => void submitForward(target)}
        />
      )}

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          title={contextMenu.title}
          entries={contextMenu.entries}
          onClose={() => setContextMenu(null)}
        />
      )}

      {groupFilePreview && (
        <FilePreviewModal
          file={{
            url: `/api/dm/attachments/${groupFilePreview.attachmentId}`,
            filename: groupFilePreview.filename,
            mimeType: groupFilePreview.mimeType,
            size: groupFilePreview.size,
          }}
          onClose={() => setGroupFilePreview(null)}
        />
      )}
    </div>
  );
}
