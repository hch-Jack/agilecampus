import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import {
  libraries,
  libraryFolders,
  libraryItems,
  projects,
  taskAttachments,
  tasks,
  teamMembers,
  teams,
  users,
} from "@/db/schema";
import { createUser } from "@/lib/user";
import {
  createGuestAccount,
  convertGuestToFormal,
  createGuestCookieValue,
  verifyGuestCookieValue,
  guestCookieName,
  GUEST_DURATION_MS,
} from "@/lib/guest";
import { cleanupExpiredGuests, deleteGuestAccount } from "@/lib/guest-cleanup";
import { createTeam } from "@/lib/team";
import { createProject } from "@/lib/project";
import { findUserByUsername, getDmPeer } from "@/lib/dm";
import { createGroup } from "@/lib/group-chat";
import { joinTeam } from "@/lib/team";
import { verifyPassword } from "@/lib/password";
import { syncPersonalLibrary } from "@/lib/library/sync";
import { createLibraryFolder, ensureLibrary } from "@/lib/library/folders";
import { blobPath } from "@/lib/blob-store";
import { resetDb } from "./helpers";

describe("免注册体验账号", () => {
  beforeEach(resetDb);

  it("一键创建体验账号：5 小时有效期 + 示例项目/任务/附件 + 未看过教程", async () => {
    const before = Date.now();
    const guest = await createGuestAccount();

    const [row] = await db.select().from(users).where(eq(users.id, guest.id));
    expect(row.email).toMatch(/^guest-.*@guest\.local$/);
    expect(row.name).toMatch(/^体验用户-/);
    expect(row.tutorialSeenAt).toBeNull();
    expect(row.guestExpiresAt).not.toBeNull();
    const remaining = row.guestExpiresAt!.getTime() - before;
    expect(remaining).toBeGreaterThan(GUEST_DURATION_MS - 5000);
    expect(remaining).toBeLessThanOrEqual(GUEST_DURATION_MS + 1000);

    const teamsRows = await db
      .select({ id: teams.id })
      .from(teams)
      .innerJoin(teamMembers, eq(teamMembers.teamId, teams.id))
      .where(eq(teamMembers.userId, guest.id));
    expect(teamsRows).toHaveLength(1);
    const projectRows = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.teamId, teamsRows[0].id));
    expect(projectRows).toHaveLength(2);
    const tasksRows = await db
      .select({ id: tasks.id })
      .from(tasks)
      .where(eq(tasks.projectId, projectRows[0].id));
    expect(tasksRows.length).toBeGreaterThan(0);
    const attachments = await db.select({ id: taskAttachments.id }).from(taskAttachments);
    expect(attachments.length).toBeGreaterThan(0);

    expect(guest.token).toBeTruthy();
    expect(guestCookieName()).toContain("guest-token");
  });

  it("签名 cookie 凭证可防篡改并校验过期", async () => {
    const expiresAt = new Date(Date.now() + 60_000);
    const token = createGuestCookieValue("00000000-0000-4000-8000-000000000001", expiresAt);
    expect(verifyGuestCookieValue(token)?.userId).toBe("00000000-0000-4000-8000-000000000001");
    expect(verifyGuestCookieValue(`${token}x`)).toBeNull();
    expect(verifyGuestCookieValue(token.replace(/\.[^.]+$/, ".tampered"))).toBeNull();
    const past = createGuestCookieValue(
      "00000000-0000-4000-8000-000000000001",
      new Date(Date.now() - 1000),
    );
    expect(verifyGuestCookieValue(past)).toBeNull();
  });

  it("体验账号转正式账号：保留全部数据、补全邮箱密码并可直接登录", async () => {
    const guest = await createGuestAccount();
    const teamsBefore = await db
      .select({ id: teams.id })
      .from(teams)
      .innerJoin(teamMembers, eq(teamMembers.teamId, teams.id))
      .where(eq(teamMembers.userId, guest.id));
    const projectsBefore = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.teamId, teamsBefore[0].id));

    const updated = await convertGuestToFormal(guest.id, {
      email: "Converted@Example.com",
      password: "newpassword123",
      name: "转正用户",
      identity: "teacher",
    });
    expect(updated.email).toBe("converted@example.com");

    const [row] = await db.select().from(users).where(eq(users.id, guest.id));
    expect(row.guestExpiresAt).toBeNull();
    expect(row.email).toBe("converted@example.com");
    expect(row.name).toBe("转正用户");
    expect(row.identity).toBe("teacher");
    expect(await verifyPassword("newpassword123", row.passwordHash)).toBe(true);

    const projectsAfter = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.teamId, teamsBefore[0].id));
    expect(projectsAfter.map((p) => p.id).sort()).toEqual(projectsBefore.map((p) => p.id).sort());

    // 转正后不能再作为体验账号删除
    expect(await deleteGuestAccount(guest.id)).toBe(false);
  });

  it("转正式账号校验邮箱/用户名唯一性", async () => {
    const existing = await createUser({
      email: "taken@example.com",
      password: "password123",
      name: "taken_name",
    });
    expect(existing.id).toBeTruthy();
    const guest = await createGuestAccount();
    await expect(
      convertGuestToFormal(guest.id, {
        email: "taken@example.com",
        password: "newpassword123",
        name: "newname",
        identity: "student",
      }),
    ).rejects.toThrow("该邮箱已被注册");
    await expect(
      convertGuestToFormal(guest.id, {
        email: "free@example.com",
        password: "newpassword123",
        name: "taken_name",
        identity: "student",
      }),
    ).rejects.toThrow("该用户名已被使用");
  });

  it("到期清理只删除体验账号数据，正式账号不受影响", async () => {
    const formal = await createUser({
      email: "formal@example.com",
      password: "password123",
      name: "formal_user",
    });
    const formalTeam = await createTeam(formal.id, "正式团队");
    const formalProject = await createProject(formal.id, formalTeam.id, { name: "正式项目" });

    const guest = await createGuestAccount();
    const guestTeams = await db
      .select({ id: teams.id })
      .from(teams)
      .innerJoin(teamMembers, eq(teamMembers.teamId, teams.id))
      .where(eq(teamMembers.userId, guest.id));
    const guestTeamId = guestTeams[0].id;

    await db
      .update(users)
      .set({ guestExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(users.id, guest.id));

    const removed = await cleanupExpiredGuests();
    expect(removed).toBe(1);

    expect(await db.select().from(users).where(eq(users.id, guest.id))).toHaveLength(0);
    expect(await db.select().from(teams).where(eq(teams.id, guestTeamId))).toHaveLength(0);
    expect(
      await db.select().from(projects).where(eq(projects.teamId, guestTeamId)),
    ).toHaveLength(0);

    expect(await db.select().from(users).where(eq(users.id, formal.id))).toHaveLength(1);
    expect(await db.select().from(teams).where(eq(teams.id, formalTeam.id))).toHaveLength(1);
    expect(
      await db.select().from(projects).where(eq(projects.id, formalProject.id)),
    ).toHaveLength(1);
  });

  it("到期清理会删除体验账号的资源库（含嵌套文件夹）与磁盘附件", async () => {
    const guest = await createGuestAccount();
    const lib = await ensureLibrary({ kind: "personal", userId: guest.id });
    await syncPersonalLibrary(guest.id);
    const parent = await createLibraryFolder(
      guest.id,
      { kind: "personal", userId: guest.id },
      null,
      "外层",
    );
    await createLibraryFolder(
      guest.id,
      { kind: "personal", userId: guest.id },
      parent.id,
      "内层",
    );
    const items = await db
      .select()
      .from(libraryItems)
      .where(eq(libraryItems.libraryId, lib.id));
    expect(items.length).toBeGreaterThan(0);
    const key = items[0].currentStorageKey;
    expect(fs.existsSync(blobPath(key))).toBe(true);
    const foldersBefore = await db
      .select()
      .from(libraryFolders)
      .where(eq(libraryFolders.libraryId, lib.id));
    expect(foldersBefore.length).toBeGreaterThan(0);

    await db
      .update(users)
      .set({ guestExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(users.id, guest.id));
    expect(await cleanupExpiredGuests()).toBe(1);
    expect(await db.select().from(libraries).where(eq(libraries.id, lib.id))).toHaveLength(0);
    expect(
      await db.select().from(libraryItems).where(eq(libraryItems.libraryId, lib.id)),
    ).toHaveLength(0);
    expect(
      await db.select().from(libraryFolders).where(eq(libraryFolders.libraryId, lib.id)),
    ).toHaveLength(0);
    expect(fs.existsSync(blobPath(key))).toBe(false);
  });

  it("体验账号与正式账号在私信/群聊/团队层面互相隔离", async () => {
    const formal = await createUser({
      email: "formal2@example.com",
      password: "password123",
      name: "formal2",
    });
    const formalTeam = await createTeam(formal.id, "正式团队2");
    const guest = await createGuestAccount();
    const [guestRow] = await db.select().from(users).where(eq(users.id, guest.id));
    const [guestTeam] = await db
      .select({ id: teams.id, inviteCode: teams.inviteCode })
      .from(teams)
      .innerJoin(teamMembers, eq(teamMembers.teamId, teams.id))
      .where(eq(teamMembers.userId, guest.id));

    await expect(findUserByUsername(formal.id, guestRow.name)).rejects.toThrow("用户不存在");
    await expect(findUserByUsername(guest.id, "formal2")).rejects.toThrow("用户不存在");
    await expect(getDmPeer(formal.id, guest.id)).rejects.toThrow("用户不存在");
    await expect(createGroup(formal.id, "跨池群", [guest.id])).rejects.toThrow("成员不存在");
    await expect(joinTeam(formal.id, guestTeam.inviteCode)).rejects.toThrow("邀请码无效");
    const [formalTeamRow] = await db
      .select({ inviteCode: teams.inviteCode })
      .from(teams)
      .where(eq(teams.id, formalTeam.id));
    await expect(joinTeam(guest.id, formalTeamRow.inviteCode)).rejects.toThrow("体验账号");
  });
});
