"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  TEXT_PREVIEW_MAX_BYTES,
  decodeTextWithFallback,
  detectPreviewKind,
  renderMimeFor,
} from "@/lib/file-preview";
import type { SheetTable } from "@/lib/file-preview-office";
import { detectEditableFormat } from "@/lib/documents/format";
import { EditDocumentButton } from "@/components/documents/edit-document-button";
import { FileTypeIcon } from "@/components/file-type-icon";

/** 预览目标：url 是现成的下载路由（带会话鉴权），组件内按需取内容 */
export type PreviewFile = {
  url: string;
  filename: string;
  mimeType?: string | null;
  size: number;
};

export type PreviewVersionOption = {
  version: number;
  filename: string;
  mimeType: string | null;
  size: number;
  note: string;
  origin?: string;
  creatorName: string | null;
  createdAt: string;
  /** 服务端按用户时区格式化好的时间；缺省时用浏览器本地时区 */
  createdAtLabel?: string;
};

export type PreviewOperationOption = {
  id: string;
  actorName: string;
  type: string;
  newValue: string | null;
  note: string | null;
  createdAt: string;
  createdAtLabel?: string;
};

export type PreviewVersionSidebar = {
  versions: PreviewVersionOption[];
  activeVersion: number;
  currentVersion: number;
  canRestore: boolean;
  busy?: boolean;
  operations: PreviewOperationOption[];
  onSelectVersion: (version: number) => void;
  onRestore: (version: number) => void;
  onDeleteVersion?: (version: number) => void;
};

const VERSION_NOTE_LABEL: Record<string, string> = {
  initial: "初始",
  import: "首次汇总",
  sync: "来源同步",
  upload: "上传",
  manual: "手动保存",
  autosave: "自动保存",
  restore: "恢复",
  save_as: "另存为",
};

const OPERATION_LABEL: Record<string, string> = {
  item_created: "创建了文件",
  item_uploaded: "上传了文件",
  item_imported: "汇总了文件",
  item_synced: "同步了文件",
  item_renamed: "重命名了文件",
  item_moved: "移动了文件",
  item_deleted: "删除了文件",
  version_created: "保存了新版本",
  version_deleted: "删除了历史版本",
  version_restored: "恢复了历史版本",
  version_synced: "从来源同步了新版本",
  document_saved: "在线编辑保存",
  document_saved_as: "另存为资源库文件",
  document_collaboration_changed: "切换了协作模式",
  document_editor_granted: "授予了编辑权",
  document_editor_revoked: "撤销了编辑权",
  folder_created: "新建了文件夹",
  folder_renamed: "重命名了文件夹",
  folder_deleted: "删除了文件夹",
  live_follow_detached: "停止跟随来源",
};

function fmtWhen(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("zh-CN", { hour12: false });
}

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

// 文件类型角标文案（弹窗标题左侧），不认识的一律归「文件」
function kindLabel(kind: ReturnType<typeof detectPreviewKind>): string {
  switch (kind) {
    case "image":
      return "图片";
    case "pdf":
      return "PDF";
    case "video":
      return "视频";
    case "audio":
      return "音频";
    case "text":
      return "文本";
    case "word":
      return "Word 文档";
    case "doc":
      return "Word 文档（旧版）";
    case "excel":
      return "Excel 表格";
    case "ppt":
      return "PPT 幻灯片";
    default:
      return "文件";
  }
}

function extOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot === -1 ? "" : filename.slice(dot + 1).toLowerCase();
}

/**
 * 附件在线预览弹窗：图片/PDF/音视频/文本代码/Word/Excel/PPT 免下载查看。
 *
 * 取数方式：图片直接 <img src=下载路由>（浏览器带 cookie、可缓存）；
 * PDF/视频/音频 fetch 成 blob URL —— 下载路由恒为 attachment 响应，
 * iframe/媒体元素必须 blob + 正确 Content-Type 才能内置渲染，且不给
 * 任何 HTML/SVG 开内联口子；文本 fetch 后按 UTF-8/GBK 探测解码为纯文本展示；
 * Office 文件按格式走 docx-preview / SheetJS / pptx-preview（都是动态 import）。
 *
 * 统一版式：所有类型共用一个接近全屏的弹窗（96vw × 92vh），内容区撑满，
 * 不再为 PPT/文档留一个只够显示一条的窄条。
 */
export function FilePreviewModal({
  file,
  onClose,
  edit,
  versionSidebar,
}: {
  file: PreviewFile;
  onClose: () => void;
  /** 任务附件/项目附件中心传入来源；私信、助手文件保持只读 */
  edit?: { sourceType: string; sourceId: string } | null;
  /** 资源库文件：右侧历史版本 + 操作日志 */
  versionSidebar?: PreviewVersionSidebar | null;
}) {
  const kind = detectPreviewKind(file.filename, file.mimeType);
  const editInfo = edit ? detectEditableFormat(file.filename, file.mimeType, file.size) : null;
  const renderMime = renderMimeFor(file.filename, file.mimeType);

  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [wordHtml, setWordHtml] = useState<string | null>(null);
  const [wordReady, setWordReady] = useState(false);
  const [sheets, setSheets] = useState<SheetTable[] | null>(null);
  const [activeSheet, setActiveSheet] = useState(0);
  const [pptBuf, setPptBuf] = useState<ArrayBuffer | null>(null);
  const [pptWidth, setPptWidth] = useState(0);
  const [pptReady, setPptReady] = useState(false);
  const [error, setError] = useState("");
  const [sideTab, setSideTab] = useState<"versions" | "operations">("versions");
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Word：docx-preview 直接往 body 容器建 DOM，样式写进 style 容器（卸载即清空）
  const wordBodyRef = useRef<HTMLDivElement>(null);
  const wordStyleRef = useRef<HTMLDivElement>(null);
  // PPT：pptx-preview 往容器里铺幻灯片；其 destroy() 不清 DOM，重建前自行清空
  const pptHostRef = useRef<HTMLDivElement>(null);
  const pptPreviewerRef = useRef<{ destroy: () => void } | null>(null);

  const isLoading =
    !error &&
    kind !== "image" &&
    kind !== "unsupported" &&
    (kind === "word"
      ? !wordReady && wordHtml === null
      : kind === "excel"
        ? sheets === null
        : kind === "ppt"
          ? !pptReady
          : text === null && blobUrl === null);

  // Esc 关闭；打开期间锁背景滚动
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  // 文本 / 代码 / PDF / 音视频 / Word / Excel 取内容；image 直出，PPT 走下方独立流程
  useEffect(() => {
    if (kind === "image" || kind === "ppt" || kind === "unsupported") return;
    let cancelled = false;
    let objectUrl: string | null = null;
    (async () => {
      try {
        const res = await fetch(file.url);
        if (!res.ok) throw new Error(String(res.status));
        const buf = await res.arrayBuffer();
        if (cancelled) return;
        if (kind === "text" || kind === "doc") {
          const capped = buf.byteLength > TEXT_PREVIEW_MAX_BYTES;
          if (kind === "doc") {
            // 旧版 .doc 二进制：CFB 抽正文（排版/图片无法还原）
            const office = await import("@/lib/file-preview-office");
            if (cancelled) return;
            setText(office.legacyDocToText(buf));
          } else {
            setText(decodeTextWithFallback(capped ? buf.slice(0, TEXT_PREVIEW_MAX_BYTES) : buf));
          }
          setTruncated(capped);
        } else if (kind === "word") {
          // docx-preview 保真渲染；解析失败再退回 mammoth 的语义 HTML
          const office = await import("@/lib/file-preview-office");
          if (cancelled) return;
          const bodyEl = wordBodyRef.current;
          const styleEl = wordStyleRef.current;
          try {
            if (!bodyEl || !styleEl) throw new Error("container missing");
            await office.renderDocx(buf, bodyEl, styleEl);
            if (!cancelled) setWordReady(true);
          } catch {
            const html = await office.docxToHtml(buf);
            if (!cancelled) setWordHtml(html);
          }
        } else if (kind === "excel") {
          const office = await import("@/lib/file-preview-office");
          if (cancelled) return;
          setSheets(await office.excelToSheets(buf));
        } else {
          // 用补正后的 Content-Type 重建 blob，浏览器才会启用 PDF/媒体内置渲染
          objectUrl = URL.createObjectURL(new Blob([buf], { type: renderMime ?? "application/octet-stream" }));
          setBlobUrl(objectUrl);
        }
      } catch (e) {
        if (!cancelled) {
          setError(
            e instanceof Error && e.message === "404"
              ? "文件内容不存在或已被删除，无法预览"
              : kind === "doc"
                ? "文档解析失败，可下载后查看"
                : "内容加载失败，可下载后查看",
          );
        }
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file.url, kind, renderMime]);

  // PPT：先取字节，再按容器宽度渲染。宽度用 ResizeObserver 跟（防抖带迟滞，
  // 滚动条出现引起的十几像素变化不触发重排）。
  useEffect(() => {
    if (kind !== "ppt") return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(file.url);
        if (!res.ok) throw new Error(String(res.status));
        const buf = await res.arrayBuffer();
        // pptxgenjs 生成的旧文件可能带着悬空的 slideMaster 声明，解析器会整份放弃；
        // 先修掉再交给 pptx-preview（无悬空声明时原样返回，不做重打包）
        const { stripDanglingPptxOverrides } = await import("@/lib/pptx-sanitize");
        const fixed = await stripDanglingPptxOverrides(buf);
        if (!cancelled) setPptBuf(fixed);
      } catch (e) {
        if (!cancelled) {
          setError(
            e instanceof Error && e.message === "404"
              ? "文件内容不存在或已被删除，无法预览"
              : "文档解析失败，可下载后查看",
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [file.url, kind]);

  useEffect(() => {
    if (kind !== "ppt") return;
    const el = pptHostRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const width = Math.floor(entries[0].contentRect.width);
      if (width <= 0) return;
      setPptWidth((prev) => (prev === 0 || Math.abs(prev - width) > 40 ? width : prev));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [kind]);

  useEffect(() => {
    if (kind !== "ppt" || !pptBuf || pptWidth <= 0) return;
    const el = pptHostRef.current;
    if (!el) return;
    let cancelled = false;
    (async () => {
      try {
        const { init } = await import("pptx-preview");
        if (cancelled) return;
        el.replaceChildren();
        // list 模式：每页按容器宽度等比缩放、纵向连排；宽度决定幻灯片大小
        const previewer = init(el, {
          width: pptWidth,
          height: Math.round((pptWidth * 9) / 16),
          mode: "list",
        });
        pptPreviewerRef.current = previewer;
        await previewer.preview(pptBuf);
        // 解析器对残缺文件（如 Content_Types 声明了不存在的部件）会静默返回 0 页，
        // 不抛错——不拦就会留一个黑框，所以按「没解出幻灯片」算失败，引导下载。
        if (previewer.slideCount === 0) throw new Error("empty presentation");
        // list 模式下库把 wrapper 固定成初始化时的高度并自己滚，外层容器再滚会出现
        // 双滚动条、底部还会被裁掉几像素；改成自适应高度，滚动统一交给外层。
        previewer.wrapper.style.height = "auto";
        previewer.wrapper.style.overflowY = "visible";
        if (!cancelled) setPptReady(true);
      } catch {
        if (!cancelled) setError("文档解析失败，可下载后查看");
      }
    })();
    return () => {
      cancelled = true;
      pptPreviewerRef.current?.destroy();
      pptPreviewerRef.current = null;
    };
  }, [kind, pptBuf, pptWidth]);

  const downloadBtn = (
    <a href={file.url} download={file.filename} className="ac-btn-ghost shrink-0 px-2.5 py-1 text-xs">
      下载
    </a>
  );

  const unsupportedHint =
    extOf(file.filename) === "ppt"
      ? "旧版 .ppt 暂不支持在线预览，请下载后用 PowerPoint / WPS 打开"
      : "该格式暂不支持在线预览";

  const modal = (
    <div
      className="ac-backdrop-in fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 sm:p-5"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`预览 ${file.filename}`}
    >
      {/* 宇宙主题的 --color-surface 只有 45% 不透明度，弹窗会透出星空与页面文字；
          project.css 给 .ac-file-preview 单独压厚（浅色主题仍是纯白 surface） */}
      <div
        className="ac-file-preview ac-modal-in relative flex h-[92vh] max-h-[1000px] w-[min(96vw,1440px)] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2 sm:px-4 sm:py-2.5">
          <FileTypeIcon
            filename={file.filename}
            mimeType={file.mimeType}
            className="h-5 w-5 shrink-0"
            title={kindLabel(kind)}
          />
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink" title={file.filename}>
            {file.filename}
          </span>
          <span className="hidden shrink-0 text-xs text-ink-faint sm:inline">{fmtSize(file.size)}</span>
          {edit && editInfo?.editable && (
            <EditDocumentButton sourceType={edit.sourceType} sourceId={edit.sourceId} />
          )}
          {edit && editInfo && !editInfo.editable && (
            <span
              className="hidden shrink-0 text-[11px] text-ink-faint sm:inline"
              title={editInfo.reason}
            >
              不支持在线编辑
            </span>
          )}
          {versionSidebar && (
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="ac-btn-ghost shrink-0 px-2 py-1 text-xs lg:hidden"
            >
              版本
            </button>
          )}
          {downloadBtn}
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 px-1.5 text-lg leading-none text-ink-faint hover:text-ink"
            aria-label="关闭预览"
          >
            ×
          </button>
        </header>

        <div className="flex min-h-0 flex-1">
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-sunken">
          {kind === "image" && (
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={file.url}
                alt={file.filename}
                onError={() => setError("图片加载失败，可下载后查看")}
                className="max-h-full max-w-full rounded-field object-contain"
              />
            </div>
          )}

          {kind === "pdf" && blobUrl && (
            // blob URL 由本站 fetch 的字节构建，且强制 application/pdf，无内联脚本风险
            <iframe src={blobUrl} title={file.filename} className="h-full w-full border-0 bg-white" />
          )}

          {(kind === "video" || kind === "audio") && blobUrl && (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto p-4">
              {kind === "video" ? (
                <video
                  src={blobUrl}
                  controls
                  autoPlay
                  onError={() => setError("该视频编码浏览器不支持播放，可下载后查看")}
                  className="max-h-full max-w-full rounded-field bg-black"
                />
              ) : (
                <audio
                  src={blobUrl}
                  controls
                  autoPlay
                  onError={() => setError("该音频浏览器不支持播放，可下载后查看")}
                  className="w-full max-w-xl"
                />
              )}
              <p className="text-xs text-ink-faint">打不开？下载后用本地播放器查看</p>
            </div>
          )}

          {(kind === "text" || kind === "doc") && text !== null && (
            <div className="flex min-h-0 flex-1 flex-col">
              {kind === "doc" && (
                <p className="shrink-0 border-b border-line bg-surface px-4 py-1.5 text-xs text-ink-faint">
                  旧版 .doc 只能提取正文文本，排版、图片与表格样式无法还原；需要完整版式请下载后查看
                </p>
              )}
              {truncated && (
                <p className="shrink-0 border-b border-line bg-surface px-4 py-1.5 text-xs text-ink-faint">
                  内容过长，仅显示前 {fmtSize(TEXT_PREVIEW_MAX_BYTES)}，下载可查看全文
                </p>
              )}
              <div className="min-h-0 flex-1 overflow-auto p-3">
                <pre className="min-h-full whitespace-pre-wrap break-words rounded-field border border-line bg-surface p-4 font-mono text-[13px] leading-relaxed text-ink [tab-size:4]">
                  {text}
                </pre>
              </div>
            </div>
          )}

          {kind === "word" && (
            <div className="min-h-0 flex-1 overflow-auto bg-neutral-100 p-3 sm:p-4">
              <div ref={wordStyleRef} />
              <div
                ref={wordBodyRef}
                className="mx-auto [&_.docx-wrapper]:bg-transparent [&_.docx-wrapper]:p-0 [&_section.docx]:mx-auto [&_section.docx]:mb-4 [&_section.docx]:shadow-md"
              />
              {wordHtml !== null && (
                // mammoth 兜底：内容已过 sanitize（见 file-preview-office.ts）
                <div
                  className="mx-auto w-full max-w-4xl rounded-field border border-line bg-white p-6 text-sm leading-relaxed text-neutral-900 [&_a]:text-primary [&_a]:underline [&_h1]:mb-2 [&_h1]:text-xl [&_h1]:font-bold [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-bold [&_h3]:mb-1.5 [&_h3]:text-base [&_h3]:font-semibold [&_h4]:mb-1.5 [&_h4]:font-semibold [&_img]:max-w-full [&_li]:ml-5 [&_ol]:my-2 [&_ol]:list-decimal [&_p]:my-2 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-line [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-line [&_th]:bg-sunken [&_th]:px-2 [&_th]:py-1 [&_ul]:my-2 [&_ul]:list-disc"
                  dangerouslySetInnerHTML={{ __html: wordHtml }}
                />
              )}
            </div>
          )}

          {kind === "excel" && sheets !== null && (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-line bg-surface px-2 py-1.5">
                {sheets.length > 1 &&
                  sheets.map((s, i) => (
                    <button
                      key={s.name}
                      type="button"
                      onClick={() => setActiveSheet(i)}
                      className={`rounded-field px-2.5 py-1 text-xs ${
                        i === activeSheet
                          ? "bg-primary text-white"
                          : "border border-line bg-surface text-ink-soft hover:border-primary hover:text-primary"
                      }`}
                    >
                      {s.name}
                    </button>
                  ))}
                {(sheets[activeSheet]?.truncated || sheets[activeSheet]?.colsTruncated) && (
                  <span className="ml-auto px-1 text-xs text-ink-faint">
                    {sheets[activeSheet]?.truncated ? "仅显示前 2000 行" : "列较多，仅显示前 120 列"}
                    ，下载可查看全部数据
                  </span>
                )}
              </div>
              <div
                // 列宽/字号/内边距由 file-preview-office 生成的表格内联样式精确还原，
                // 这里只补 Excel 网格线（单元格自定义边框会以内联样式覆盖）
                className="min-h-0 flex-1 overflow-auto bg-white p-2 text-neutral-900 sm:p-3 [&_td]:border [&_td]:border-neutral-200"
                dangerouslySetInnerHTML={{ __html: sheets[activeSheet]?.html ?? "" }}
              />
            </div>
          )}

          {kind === "ppt" && (
            <div className="min-h-0 flex-1 p-2 sm:p-3">
              <div
                ref={pptHostRef}
                className="h-full w-full overflow-y-auto rounded-field border border-line bg-white/60"
              />
            </div>
          )}

          {kind === "unsupported" && (
            <div className="grid min-h-0 flex-1 place-items-center p-6">
              <div className="text-center">
                <FileTypeIcon
                  filename={file.filename}
                  mimeType={file.mimeType}
                  className="mx-auto h-14 w-14"
                />
                <p className="mt-2 text-sm text-ink-soft">{unsupportedHint}</p>
                <div className="mt-3">{downloadBtn}</div>
              </div>
            </div>
          )}

          {isLoading && (
            <div className="absolute inset-0 grid place-items-center bg-sunken/85 text-sm text-ink-faint">
              加载中…
            </div>
          )}

          {error && (
            <div className="absolute inset-0 grid place-items-center bg-sunken p-6">
              <div className="text-center">
                <p className="text-sm text-high">{error}</p>
                <div className="mt-3">{downloadBtn}</div>
              </div>
            </div>
          )}
          </div>

          {versionSidebar && (
            <aside className="hidden w-72 shrink-0 overflow-y-auto border-l border-line bg-surface p-3 lg:block">
              <VersionSidebarPanel
                sidebar={versionSidebar}
                tab={sideTab}
                onTab={setSideTab}
              />
            </aside>
          )}
        </div>

        {versionSidebar && drawerOpen && (
          <div className="absolute inset-0 z-20 overflow-y-auto bg-surface p-4 lg:hidden">
            <div className="mb-2 flex justify-end">
              <button
                type="button"
                className="ac-btn-ghost px-2.5 py-1 text-xs"
                onClick={() => setDrawerOpen(false)}
              >
                关闭
              </button>
            </div>
            <VersionSidebarPanel
              sidebar={versionSidebar}
              tab={sideTab}
              onTab={setSideTab}
            />
          </div>
        )}
      </div>
    </div>
  );
  // 预览必须挂到 body：消息/助手抽屉带 transform，fixed 后代会被困在抽屉里居中
  return typeof document === "undefined" ? null : createPortal(modal, document.body);
}

function VersionSidebarPanel({
  sidebar,
  tab,
  onTab,
}: {
  sidebar: PreviewVersionSidebar;
  tab: "versions" | "operations";
  onTab: (tab: "versions" | "operations") => void;
}) {
  return (
    <div>
      <div className="flex gap-1">
        <button
          type="button"
          onClick={() => onTab("versions")}
          className={`flex-1 rounded-field px-2 py-1 text-xs ${
            tab === "versions"
              ? "bg-primary text-white"
              : "border border-line bg-surface text-ink-soft hover:border-primary"
          }`}
        >
          历史版本
        </button>
        <button
          type="button"
          onClick={() => onTab("operations")}
          className={`flex-1 rounded-field px-2 py-1 text-xs ${
            tab === "operations"
              ? "bg-primary text-white"
              : "border border-line bg-surface text-ink-soft hover:border-primary"
          }`}
        >
          操作日志
        </button>
      </div>

      {tab === "versions" ? (
        <ul className="mt-3 space-y-2">
          {sidebar.versions.map((v) => {
            const active = v.version === sidebar.activeVersion;
            const latest = v.version === sidebar.currentVersion;
            return (
              <li
                key={v.version}
                className={`rounded-field border p-2 text-xs ${
                  active ? "border-primary bg-primary-soft/40" : "border-line"
                }`}
              >
                <button
                  type="button"
                  onClick={() => sidebar.onSelectVersion(v.version)}
                  className="block w-full text-left"
                >
                  <span className="flex items-center gap-1.5">
                    <span className="font-medium text-ink">v{v.version}</span>
                    {latest && (
                      <span className="ac-badge bg-done/10 text-done">最新</span>
                    )}
                    <span className="text-ink-faint">
                      {VERSION_NOTE_LABEL[v.note] ?? v.note}
                    </span>
                  </span>
                  <span className="mt-1 block truncate text-ink-faint">
                    {v.creatorName ?? "未知用户"} · {fmtSize(v.size)} ·{" "}
                    {v.createdAtLabel ?? fmtWhen(v.createdAt)}
                  </span>
                </button>
                {!latest && sidebar.canRestore && (
                  <div className="mt-1.5 flex gap-2">
                    <button
                      type="button"
                      disabled={sidebar.busy}
                      onClick={() => sidebar.onRestore(v.version)}
                      className="text-primary underline disabled:opacity-50"
                    >
                      恢复此版本
                    </button>
                    {sidebar.onDeleteVersion && (
                      <button
                        type="button"
                        disabled={sidebar.busy}
                        onClick={() => sidebar.onDeleteVersion!(v.version)}
                        className="text-high underline disabled:opacity-50"
                      >
                        删除
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
          {sidebar.versions.length === 0 && (
            <p className="text-xs text-ink-faint">还没有历史版本。</p>
          )}
        </ul>
      ) : (
        <ul className="mt-3 space-y-2">
          {sidebar.operations.map((op) => (
            <li key={op.id} className="rounded-field border border-line p-2 text-xs">
              <p className="text-ink">
                <span className="font-medium">{op.actorName}</span>{" "}
                {OPERATION_LABEL[op.type] ?? op.type}
                {op.newValue ? `「${op.newValue}」` : ""}
              </p>
              <p className="mt-0.5 text-ink-faint">
                {op.note ? `${op.note} · ` : ""}
                {op.createdAtLabel ?? fmtWhen(op.createdAt)}
              </p>
            </li>
          ))}
          {sidebar.operations.length === 0 && (
            <p className="text-xs text-ink-faint">暂无操作记录。</p>
          )}
        </ul>
      )}
    </div>
  );
}
