"use client";

import Link from "next/link";
import { useState } from "react";
import { FilePreviewModal } from "@/components/file-preview";

export interface RecentProjectAttachment {
  id: string;
  filename: string;
  mimeType: string | null;
  size: number;
  taskId: string;
  taskTitle: string;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, "")} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
}

function getFileTypeTag(filename: string, mimeType: string | null): string {
  const mime = mimeType ?? "";
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  if (mime.includes("pdf") || ext === "pdf") return "PDF";
  if (ext === "doc" || ext === "docx") return "DOC";
  if (ext === "xls" || ext === "xlsx" || ext === "csv") return "XLS";
  if (ext === "ppt" || ext === "pptx") return "PPT";
  if (ext === "zip" || ext === "rar" || ext === "7z" || ext === "tar" || ext === "gz") return "ZIP";
  if (mime.startsWith("video/")) return "VID";
  if (mime.startsWith("audio/")) return "AUD";
  if (mime.startsWith("text/") || ext === "md" || ext === "txt") return "TXT";
  return ext ? ext.slice(0, 3).toUpperCase() : "FILE";
}

export function AttachmentCenterCard({
  projectId,
  totalCount,
  recentAttachments,
}: {
  projectId: string;
  totalCount: number;
  recentAttachments: RecentProjectAttachment[];
}) {
  const [preview, setPreview] = useState<RecentProjectAttachment | null>(null);
  const remainingCount = Math.max(0, totalCount - recentAttachments.length);

  return (
    <>
      <section className="ac-card flex flex-col gap-4 p-5" data-tutorial="project-attachments">
        {/* 头部：左上角标题与副标题，右上角轻量入口 */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-semibold text-ink">
              <svg
                viewBox="0 0 16 16"
                className="h-4 w-4 shrink-0 text-ink-soft"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M13 7.5 8.6 12a3.2 3.2 0 0 1-4.6-4.6l4.6-4.6a2.1 2.1 0 0 1 3 3L7 10.2a1.05 1.05 0 0 1-1.5-1.5l4.1-4.1" />
              </svg>
              <span>附件中心</span>
            </h2>
            <p className="mt-0.5 text-xs text-ink-faint">按任务上传与查看项目文件</p>
          </div>
          <Link
            href={`/projects/${projectId}/attachments`}
            className="inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary-soft/60"
          >
            <span>查看全部</span>
            {totalCount > 0 && (
              <span className="tabular-nums text-ink-faint">({totalCount})</span>
            )}
            <span aria-hidden="true">→</span>
          </Link>
        </div>

        {/* 主体预览区 */}
        {recentAttachments.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-line/70 px-4 py-6 text-center text-xs text-ink-faint">
            暂无项目附件，前往任务中上传或点击右上角管理
          </div>
        ) : (
          <div className="flex flex-1 flex-col justify-between gap-3">
            <ul className="space-y-2">
              {recentAttachments.map((file) => {
                const isImage = (file.mimeType ?? "").startsWith("image/");
                return (
                  <li key={file.id}>
                    <button
                      type="button"
                      onClick={() => setPreview(file)}
                      className="group flex w-full items-center gap-3 rounded-xl border border-line/60 bg-sunken/50 px-3 py-2 text-left transition-colors hover:border-primary/40 hover:bg-primary-soft/25"
                    >
                      {isImage ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={`/api/attachments/${file.id}`}
                          alt={file.filename}
                          className="h-8 w-8 shrink-0 rounded-lg border border-line/50 object-cover"
                        />
                      ) : (
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary-soft/70 text-[10px] font-semibold tracking-wider text-primary">
                          {getFileTypeTag(file.filename, file.mimeType)}
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-ink transition-colors group-hover:text-primary">
                          {file.filename}
                        </div>
                        <div className="truncate text-xs text-ink-faint">
                          {file.taskTitle}
                        </div>
                      </div>
                      <span className="shrink-0 tabular-nums text-xs text-ink-faint">
                        {formatFileSize(file.size)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>

            {remainingCount > 0 && (
              <Link
                href={`/projects/${projectId}/attachments`}
                className="block pt-1 text-center text-xs text-ink-faint transition-colors hover:text-primary"
              >
                还有 {remainingCount} 个附件，点击查看全部
              </Link>
            )}
          </div>
        )}
      </section>

      {preview && (
        <FilePreviewModal
          file={{
            url: `/api/attachments/${preview.id}`,
            filename: preview.filename,
            mimeType: preview.mimeType,
            size: preview.size,
          }}
          onClose={() => setPreview(null)}
        />
      )}
    </>
  );
}
