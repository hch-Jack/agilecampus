import JSZip from "jszip";

/**
 * 把 `<a:normAutofit/>` 的「让 PowerPoint 自己缩字号」提前算成显式字号。
 *
 * pptxgenjs 生成的长文本页只写 `normAutofit`，真正的缩字号是 PowerPoint 打开时
 * 才做的；BetterOffice 编辑器不实现 autofit，会按原始 22pt 直接排版，长页最后
 * 几条要点就会压出页面。这里在**打开前**按文本框尺寸估算行数，把超出的文本块
 * 整体缩小并写回每个 run 的 `sz`，渲染和保存都使用修正后的字号。
 *
 * 只在确实溢出时才重写；未溢出的幻灯片保留原始字节。解析失败时原样返回，
 * 绝不因为修排版把文件弄坏。
 */
export async function normalizePptxAutofit(
  data: ArrayBuffer | Uint8Array,
): Promise<ArrayBuffer> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    return toArrayBuffer(data);
  }

  let changed = false;
  const slideNames = Object.keys(zip.files).filter((name) =>
    /^ppt\/slides\/slide\d+\.xml$/.test(name),
  );
  for (const name of slideNames) {
    const file = zip.file(name);
    if (!file) continue;
    const xml = await file.async("string");
    const patched = patchSlide(xml);
    if (patched !== xml) {
      zip.file(name, patched);
      changed = true;
    }
  }
  if (!changed) return toArrayBuffer(data);

  try {
    return await zip.generateAsync({
      type: "arraybuffer",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    });
  } catch {
    return toArrayBuffer(data);
  }
}

function patchSlide(xml: string): string {
  return xml.replace(/<p:sp\b[\s\S]*?<\/p:sp>/g, (shape) => {
    if (!/<p:txBody>/.test(shape) || !/<a:normAutofit\b/.test(shape)) return shape;

    const ext = /<a:ext\s+cx="(\d+)"\s+cy="(\d+)"/.exec(shape);
    if (!ext) return shape;
    const widthPt = Number(ext[1]) / 12700;
    const heightPt = Number(ext[2]) / 12700;
    if (widthPt <= 0 || heightPt <= 0) return shape;

    const paragraphs = [...shape.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)];
    if (paragraphs.length === 0) return shape;

    let estimated = 0;
    let maxSize = 0;
    let hasText = false;
    for (const [, body] of paragraphs) {
      const text = decodeXml([...body.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)]
        .map((m) => m[1])
        .join(""));
      if (!text.trim()) continue;
      hasText = true;

      const szMatch = /<a:rPr\b[^>]*\bsz="(\d+)"/.exec(body);
      const size = szMatch ? Number(szMatch[1]) / 100 : 18;
      maxSize = Math.max(maxSize, size);
      const marL = /<a:pPr\b[^>]*\bmarL="(\d+)"/.exec(body);
      const indentPt = marL ? Number(marL[1]) / 12700 : 0;
      const lineWidth = Math.max(24, widthPt - indentPt - 6);
      const lines = Math.max(1, Math.ceil(textUnits(text) * size / lineWidth));
      // 行距约 1.2，再加上段后距；宁可估多一点，别漏掉最后一行
      estimated += lines * size * 1.38 + Math.max(3, size / 3);
    }
    if (!hasText || maxSize === 0) return shape;

    const available = heightPt - 4;
    if (estimated <= available) return shape;

    // 整体缩放；保留 8pt 下限，避免极端文本框缩成不可读
    const scale = Math.min(1, Math.max(0.45, available / estimated));
    const scaled = shape.replace(/\bsz="(\d+)"/g, (match, raw: string) => {
      const before = Number(raw);
      if (!Number.isFinite(before) || before <= 0) return match;
      const after = Math.max(800, Math.round((before * scale) / 50) * 50);
      return after === before ? match : `sz="${after}"`;
    });
    return scaled;
  });
}

/** 中文字符按 1 个字宽、拉丁字母按约 0.55 个字宽估算 */
function textUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    units += code >= 0x2e80 ? 1 : 0.55;
  }
  return units;
}

function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function toArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}
