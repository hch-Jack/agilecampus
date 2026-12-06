import { describe, expect, it } from "vitest";
import { listPlatformActions, runPlatformAction } from "@/lib/agent/platform-actions";

describe("平台动作清单", () => {
  it("覆盖团队、项目、任务、资源库、消息、审批与个人设置", () => {
    const names = listPlatformActions().map((item) => item.action);
    expect(names.length).toBeGreaterThanOrEqual(70);
    for (const prefix of ["team.", "project.", "task.", "library.", "message.", "approval.", "me."]) {
      expect(names.some((name) => name.startsWith(prefix))).toBe(true);
    }
    expect(names).toContain("team.create");
    expect(names).toContain("library.item.delete");
    expect(names).toContain("library.folder.create");
    expect(names).toContain("approval.decide");
  });

  it("未知动作明确报错", async () => {
    await expect(runPlatformAction("00000000-0000-0000-0000-000000000000", "nope", {})).rejects.toThrow(
      "未知操作",
    );
  });

  it("动作说明均非空", () => {
    for (const item of listPlatformActions()) {
      expect(item.description.length).toBeGreaterThan(0);
    }
  });
});