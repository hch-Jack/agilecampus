/**
 * 看板列命中：按指针位置找它下面的列，而不是只信 dnd-kit 的 `over`。
 *
 * 工作台与项目看板共用。dnd-kit 的 `over` 在缩放/嵌套 transform/浮层盖住指针时
 * 可能为 undefined；`elementsFromPoint` 能从指针往上一层一层找，
 * 跳过拖拽浮层，直到命中带 `data-board-column` 的列。
 */
export function columnKeyAt(x: number, y: number): string | null {
  if (typeof document === "undefined") return null;
  for (const el of document.elementsFromPoint(x, y)) {
    const col = el.closest<HTMLElement>("[data-board-column]");
    if (col) return col.dataset.boardColumn ?? null;
  }
  return null;
}
