import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { normalizePptxAutofit } from "@/lib/pptx-autofit";

function slideXml(sz: number, width: number, height: number, text: string): string {
  return `<p:sld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${width}" cy="${height}"/></a:xfrm></p:spPr><p:txBody><a:bodyPr wrap="square"><a:normAutofit/></a:bodyPr><a:p><a:r><a:rPr sz="${sz}" b="0"/><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:sld>`;
}

async function deck(xml: string): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file("ppt/slides/slide1.xml", xml);
  return zip.generateAsync({ type: "arraybuffer" });
}

async function slideText(bytes: ArrayBuffer): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  return zip.file("ppt/slides/slide1.xml")!.async("string");
}

describe("normalizePptxAutofit", () => {
  it("shrinks a text box whose explicit size overflows the shape", async () => {
    const text = "很长的一段中文说明文字，".repeat(16);
    const before = await deck(slideXml(2200, 914400, 457200, text));
    const after = await normalizePptxAutofit(before);
    const xml = await slideText(after);
    const size = Number(/sz="(\d+)"/.exec(xml)?.[1]);
    expect(size).toBeGreaterThan(0);
    expect(size).toBeLessThan(2200);
    expect(size).toBeGreaterThanOrEqual(800);
  });

  it("leaves a box that already fits untouched", async () => {
    const before = await deck(slideXml(1800, 7_000_000, 3_000_000, "短文本"));
    const after = await normalizePptxAutofit(before);
    const xml = await slideText(after);
    expect(xml).toContain('sz="1800"');
  });

  it("returns the input when there is no normAutofit", async () => {
    const xml = `<p:sld><p:sp><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="2200"/><a:t>占位</a:t></a:r></a:p></p:txBody></p:sp></p:sld>`;
    const before = await deck(xml);
    const after = await normalizePptxAutofit(before);
    expect(await slideText(after)).toContain('sz="2200"');
  });
});
