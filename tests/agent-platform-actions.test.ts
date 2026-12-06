import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createUser } from "@/lib/user";
import { createTeam, getTeamForMember, listMyTeams } from "@/lib/team";
import { createProject } from "@/lib/project";
import { createTask } from "@/lib/task";
import { createApiToken } from "@/lib/api-token";
import { listTaskComments } from "@/lib/comment";
import { listTeamLabelsWithUsage } from "@/lib/label";
import { POST as actionRoute, GET as actionsList } from "@/app/api/agent/actions/route";
import { resetDb } from "./helpers";
import { setupTempUploadDir, teardownTempUploadDir } from "./documents-helpers";

beforeAll(setupTempUploadDir);
afterAll(teardownTempUploadDir);
beforeEach(resetDb);

async function makeUser(label: string) {
  return createUser({ email: `${label}@example.com`, password: "password123", name: label });
}

function request(body: unknown, token?: string) {
  return new Request("http://test/api/agent/actions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function call(action: string, input: unknown, token?: string) {
  const res = await actionRoute(request({ action, input }, token));
  return { status: res.status, body: await res.json() };
}

async function scene() {
  const owner = await makeUser("owner");
  const team = await createTeam(owner.id, "东吴实验室");
  const { token } = await createApiToken(owner.id, "测试令牌");
  return { owner, team, token };
}

describe("GET /api/agent/actions", () => {
  beforeEach(resetDb);

  it("无 token → 401", async () => {
    const res = await actionsList(new Request("http://test/api/agent/actions"));
    expect(res.status).toBe(401);
  });

  it("有 token → 返回完整动作清单", async () => {
    const { token } = await scene();
    const res = await actionsList(
      new Request("http://test/api/agent/actions", {
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    const names = body.actions.map((item: { action: string }) => item.action);
    expect(names).toContain("team.create");
    expect(names).toContain("library.item.delete");
    expect(names).toContain("approval.decide");
  });
});

describe("POST /api/agent/actions 鉴权与分发", () => {
  beforeEach(resetDb);

  it("无 token → 401", async () => {
    const res = await actionRoute(request({ action: "team.list", input: {} }));
    expect(res.status).toBe(401);
  });

  it("未知动作 → 400", async () => {
    const { token } = await scene();
    const res = await call("team.unknown", {}, token);
    expect(res.status).toBe(400);
  });
});

describe("团队动作", () => {
  beforeEach(resetDb);

  it("team.create 创建团队并成为管理员", async () => {
    const user = await makeUser("creator");
    const { token } = await createApiToken(user.id, "令牌");
    const res = await call("team.create", { name: "888" }, token);
    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe("888");

    const teams = await listMyTeams(user.id);
    expect(teams).toHaveLength(1);
    const membership = await getTeamForMember(user.id, res.body.data.id);
    expect(membership.role).toBe("admin");
  });

  it("team.get 返回成员与计数", async () => {
    const { token, team } = await scene();
    const res = await call("team.get", { teamId: team.id }, token);
    expect(res.status).toBe(200);
    expect(res.body.data.members).toHaveLength(1);
    expect(res.body.data.counts).toBeTruthy();
  });

  it("team.label 增改删", async () => {
    const { owner, token, team } = await scene();
    const created = await call("team.label.create", { teamId: team.id, name: "重点", color: "red" }, token);
    expect(created.status).toBe(200);
    const labelId = created.body.data.id;
    expect((await listTeamLabelsWithUsage(owner.id, team.id)).labels).toHaveLength(1);

    const renamed = await call("team.label.update", { labelId, name: "加急", color: "blue" }, token);
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.name).toBe("加急");

    const removed = await call("team.label.delete", { labelId }, token);
    expect(removed.status).toBe(200);
    expect((await listTeamLabelsWithUsage(owner.id, team.id)).labels).toHaveLength(0);
  });
});

describe("资源库动作", () => {
  beforeEach(resetDb);

  it("上传 → 搜索 → 删除「离散数学」", async () => {
    const { token } = await scene();
    const content = Buffer.from("离散数学讲义", "utf8").toString("base64");

    const uploaded = await call(
      "library.upload",
      { scope: "personal", filename: "离散数学.pdf", mimeType: "application/pdf", contentBase64: content },
      token,
    );
    expect(uploaded.status).toBe(200);
    expect(uploaded.body.data.itemId).toBeTruthy();

    const found = await call("library.search", { query: "离散数学" }, token);
    expect(found.status).toBe(200);
    expect(found.body.data.items).toHaveLength(1);
    expect(found.body.data.items[0].filename).toBe("离散数学.pdf");
    const itemId = found.body.data.items[0].itemId;

    const deleted = await call("library.item.delete", { itemId }, token);
    expect(deleted.status).toBe(200);
    expect(deleted.body.data.deleted).toBe(itemId);

    const after = await call("library.search", { query: "离散数学" }, token);
    expect(after.body.data.items).toHaveLength(0);
  });

  it("文件夹新建 / 改名 / 删除", async () => {
    const { token } = await scene();
    const created = await call(
      "library.folder.create",
      { scope: "personal", parentId: null, name: "课程资料" },
      token,
    );
    expect(created.status).toBe(200);
    const folderId = created.body.data.id;

    const renamed = await call("library.folder.rename", { folderId, name: "课件" }, token);
    expect(renamed.status).toBe(200);

    const removed = await call("library.folder.delete", { folderId }, token);
    expect(removed.status).toBe(200);
    expect(removed.body.data.deletedItems).toBe(0);
  });

  it("无权删除他人资源库文件 → 403", async () => {
    const { token } = await scene();
    const content = Buffer.from("机密", "utf8").toString("base64");
    const uploaded = await call(
      "library.upload",
      { scope: "personal", filename: "机密.txt", mimeType: "text/plain", contentBase64: content },
      token,
    );
    const itemId = uploaded.body.data.itemId;

    const stranger = await makeUser("stranger");
    const { token: strangerToken } = await createApiToken(stranger.id, "外人令牌");
    const res = await call("library.item.delete", { itemId }, strangerToken);
    expect(res.status).toBe(403);
  });
});

describe("任务与项目动作", () => {
  beforeEach(resetDb);

  it("task.comment 新增 / 列出 / 删除", async () => {
    const { owner, token, team } = await scene();
    const project = await createProject(owner.id, team.id, { name: "赤壁演习" });
    const task = await createTask(owner.id, project.id, { title: "调研" });

    const created = await call("task.comment.create", { taskId: task.id, content: "已完成调研" }, token);
    expect(created.status).toBe(200);
    expect(await listTaskComments(owner.id, task.id)).toHaveLength(1);

    const listed = await call("task.comment.list", { taskId: task.id }, token);
    expect(listed.body.data).toHaveLength(1);

    const removed = await call("task.comment.delete", { commentId: created.body.data.id }, token);
    expect(removed.status).toBe(200);
    expect(await listTaskComments(owner.id, task.id)).toHaveLength(0);
  });

  it("project.milestone.create 与 project.comment", async () => {
    const { owner, token, team } = await scene();
    const project = await createProject(owner.id, team.id, { name: "赤壁演习" });

    const milestone = await call(
      "project.milestone.create",
      { projectId: project.id, title: "中期答辩", targetDate: "2026-09-01" },
      token,
    );
    expect(milestone.status).toBe(200);

    const comment = await call(
      "project.comment.create",
      { projectId: project.id, content: "本周同步" },
      token,
    );
    expect(comment.status).toBe(200);

    const list = await call("project.comment.list", { projectId: project.id }, token);
    expect(list.body.data).toHaveLength(1);
  });
});

describe("个人设置动作", () => {
  beforeEach(resetDb);

  it("me.get 与 me.context 增删", async () => {
    const user = await makeUser("me");
    const { token } = await createApiToken(user.id, "令牌");

    const me = await call("me.get", {}, token);
    expect(me.status).toBe(200);
    expect(me.body.data.name).toBe("me");

    const created = await call(
      "me.context.create",
      { entries: [{ content: "偏好简洁回复", visibility: "private" }] },
      token,
    );
    expect(created.status).toBe(200);
    expect(created.body.data.created).toBe(1);

    const list = await call("me.context.list", {}, token);
    expect(list.body.data).toHaveLength(1);

    const removed = await call("me.context.delete", { id: list.body.data[0].id }, token);
    expect(removed.status).toBe(200);
  });
});