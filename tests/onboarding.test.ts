import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import {
  projectComments,
  projects,
  taskAttachments,
  taskComments,
  taskDependencies,
  taskLabels,
  tasks,
  teamMembers,
  teams,
} from "@/db/schema";
import { createUser } from "@/lib/user";
import { seedOnboardingSampleContent } from "@/lib/onboarding";
import { resetDb } from "./helpers";

describe("seedOnboardingSampleContent", () => {
  beforeEach(resetDb);

  it("为新账号创建示例团队、两个示例项目、任务/子任务、附件、留言与依赖", async () => {
    const u = await createUser({
      email: "newbie@example.com",
      password: "password123",
      name: "newbie",
    });

    await seedOnboardingSampleContent(u.id);

    const teamRows = await db
      .select()
      .from(teams)
      .innerJoin(teamMembers, eq(teamMembers.teamId, teams.id))
      .where(eq(teamMembers.userId, u.id));
    expect(teamRows).toHaveLength(1);
    expect(teamRows[0].team_members.role).toBe("admin");

    const projectRows = await db
      .select()
      .from(projects)
      .where(eq(projects.teamId, teamRows[0].teams.id));
    expect(projectRows).toHaveLength(2);

    const eventProject = projectRows.find((p) => p.name.includes("校园活动策划"));
    expect(eventProject).toBeTruthy();
    const eventTasks = await db
      .select()
      .from(tasks)
      .where(eq(tasks.projectId, eventProject!.id));
    expect(eventTasks.some((t) => t.status === "doing")).toBe(true);
    expect(eventTasks.some((t) => t.status === "done" && t.completionNote)).toBe(true);
    expect(eventTasks.some((t) => t.parentTaskId !== null)).toBe(true);

    const attachmentRows = await db
      .select()
      .from(taskAttachments)
      .where(
        eq(
          taskAttachments.taskId,
          eventTasks.find((t) => t.title === "撰写活动策划书")!.id,
        ),
      );
    expect(attachmentRows.map((a) => a.filename)).toEqual(
      expect.arrayContaining(["活动策划书模板.md", "活动预算表.csv"]),
    );

    const taskCommentRows = await db
      .select()
      .from(taskComments)
      .where(
        eq(
          taskComments.taskId,
          eventTasks.find((t) => t.title === "撰写活动策划书")!.id,
        ),
      );
    expect(taskCommentRows).toHaveLength(1);
    const projectCommentRows = await db
      .select()
      .from(projectComments)
      .where(eq(projectComments.projectId, eventProject!.id));
    expect(projectCommentRows).toHaveLength(1);

    const deps = await db.select().from(taskDependencies);
    expect(deps).toHaveLength(2);
    const dependencyTaskIds = new Set(eventTasks.map((t) => t.id));
    for (const dep of deps) {
      expect(dependencyTaskIds.has(dep.predecessorId)).toBe(true);
      expect(dependencyTaskIds.has(dep.successorId)).toBe(true);
    }

    const writingTask = eventTasks.find((t) => t.title === "撰写活动策划书")!;
    const labelRows = await db
      .select()
      .from(taskLabels)
      .where(eq(taskLabels.taskId, writingTask.id));
    expect(labelRows.length).toBeGreaterThan(0);
  });

  it("重复调用保持幂等", async () => {
    const u = await createUser({
      email: "newbie2@example.com",
      password: "password123",
      name: "newbie2",
    });
    await seedOnboardingSampleContent(u.id);
    await seedOnboardingSampleContent(u.id);

    const teamRows = await db
      .select()
      .from(teamMembers)
      .where(eq(teamMembers.userId, u.id));
    expect(teamRows).toHaveLength(1);
    const projectRows = await db.select().from(projects);
    expect(projectRows).toHaveLength(2);
  });
});
