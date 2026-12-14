import { and, eq, inArray, isNotNull, isNull, lte, or, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  agentFiles,
  dmAttachments,
  documentVersions,
  documents,
  libraries,
  libraryFolders,
  libraryItems,
  libraryVersions,
  projects,
  taskActivities,
  taskAttachments,
  tasks,
  teamMembers,
  teams,
  users,
} from "@/db/schema";
import { deleteBlobIfUnreferenced } from "@/lib/documents/blobs";

/** 删除所有已过期体验账号及其产生的全部数据与附件（不触碰正式账号） */
export async function cleanupExpiredGuests(limit = 50): Promise<number> {
  const expired = await db
    .select({ id: users.id })
    .from(users)
    .where(and(isNotNull(users.guestExpiresAt), lte(users.guestExpiresAt, new Date())))
    .limit(limit);

  let removed = 0;
  for (const row of expired) {
    try {
      if (await deleteGuestAccount(row.id)) removed += 1;
    } catch (e) {
      console.error("[guest-cleanup] delete failed", row.id, e);
    }
  }
  return removed;
}

/**
 * 删除单个体验账号的全部数据（按外键依赖顺序），并清理不再被任何行引用的磁盘 blob。
 * 只处理 guest_expires_at 非空的账号——正式账号永远不会被这里删掉。
 */
export async function deleteGuestAccount(userId: string): Promise<boolean> {
  const [guest] = await db
    .select({ id: users.id, guestExpiresAt: users.guestExpiresAt })
    .from(users)
    .where(eq(users.id, userId));
  if (!guest || !guest.guestExpiresAt) return false;

  // 只删除「纯体验成员」的团队；若因异常混入正式成员，绝不删除该团队
  const memberships = await db
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .where(eq(teamMembers.userId, userId));
  const candidateTeamIds = [...new Set(memberships.map((m) => m.teamId))];
  let guestTeamIds: string[] = [];
  if (candidateTeamIds.length > 0) {
    const formalMembers = await db
      .select({ teamId: teamMembers.teamId })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(and(inArray(teamMembers.teamId, candidateTeamIds), isNull(users.guestExpiresAt)));
    const formalSet = new Set(formalMembers.map((m) => m.teamId));
    guestTeamIds = candidateTeamIds.filter((id) => !formalSet.has(id));
  }

  const guestProjectIds =
    guestTeamIds.length > 0
      ? (
          await db
            .select({ id: projects.id })
            .from(projects)
            .where(inArray(projects.teamId, guestTeamIds))
        ).map((r) => r.id)
      : [];
  const guestTaskIds =
    guestProjectIds.length > 0
      ? (
          await db
            .select({ id: tasks.id })
            .from(tasks)
            .where(inArray(tasks.projectId, guestProjectIds))
        ).map((r) => r.id)
      : [];

  const libWhere: SQL = or(
    eq(libraries.ownerId, userId),
    ...(guestTeamIds.length > 0 ? [inArray(libraries.teamId, guestTeamIds)] : []),
  )!;
  const guestLibIds = (await db.select({ id: libraries.id }).from(libraries).where(libWhere)).map(
    (r) => r.id,
  );
  const guestLibItemIds =
    guestLibIds.length > 0
      ? (
          await db
            .select({ id: libraryItems.id })
            .from(libraryItems)
            .where(inArray(libraryItems.libraryId, guestLibIds))
        ).map((r) => r.id)
      : [];

  // —— 收集将随数据删除的磁盘 blob key ——
  const blobKeys = new Set<string>();
  const addKeys = (rows: { key: string | null }[]) => {
    for (const row of rows) if (row.key) blobKeys.add(row.key);
  };

  if (guestTaskIds.length > 0) {
    addKeys(
      await db
        .select({ key: taskAttachments.storageKey })
        .from(taskAttachments)
        .where(
          or(
            eq(taskAttachments.uploaderId, userId),
            inArray(taskAttachments.taskId, guestTaskIds),
          )!,
        ),
    );
  } else {
    addKeys(
      await db
        .select({ key: taskAttachments.storageKey })
        .from(taskAttachments)
        .where(eq(taskAttachments.uploaderId, userId)),
    );
  }

  // 文档：本人创建的 / 属于体验团队任务的 / 资源库条目派生的
  const docConds: SQL[] = [eq(documents.createdById, userId)];
  if (guestTaskIds.length > 0) docConds.push(inArray(documents.taskId, guestTaskIds));
  if (guestLibItemIds.length > 0) {
    docConds.push(
      and(
        eq(documents.sourceType, "library_item"),
        inArray(documents.sourceId, guestLibItemIds),
      )!,
    );
  }
  const docWhere: SQL = docConds.length === 1 ? docConds[0] : or(...docConds)!;
  const docIds = (await db.select({ id: documents.id }).from(documents).where(docWhere)).map(
    (r) => r.id,
  );
  if (docIds.length > 0) {
    addKeys(
      await db
        .select({ key: documentVersions.storageKey })
        .from(documentVersions)
        .where(inArray(documentVersions.documentId, docIds)),
    );
  }

  addKeys(
    await db
      .select({ key: dmAttachments.storageKey })
      .from(dmAttachments)
      .where(eq(dmAttachments.uploaderId, userId)),
  );
  addKeys(
    await db
      .select({ key: agentFiles.storageKey })
      .from(agentFiles)
      .where(eq(agentFiles.ownerId, userId)),
  );
  if (guestLibIds.length > 0) {
    addKeys(
      await db
        .select({ key: libraryVersions.storageKey })
        .from(libraryVersions)
        .where(inArray(libraryVersions.libraryId, guestLibIds)),
    );
    addKeys(
      await db
        .select({ key: libraryItems.currentStorageKey })
        .from(libraryItems)
        .where(inArray(libraryItems.libraryId, guestLibIds)),
    );
  }

  await db.transaction(async (tx) => {
    if (docIds.length > 0) {
      await tx.delete(documents).where(inArray(documents.id, docIds));
    }
    if (guestLibIds.length > 0) {
      // 先删条目（解除 folder 的 restrict），再自底向上删文件夹，最后删库（级联日志/链接）
      await tx.delete(libraryItems).where(inArray(libraryItems.libraryId, guestLibIds));
      const folders = await tx
        .select({ id: libraryFolders.id, parentId: libraryFolders.parentId })
        .from(libraryFolders)
        .where(inArray(libraryFolders.libraryId, guestLibIds));
      const remaining = new Map(folders.map((f) => [f.id, f.parentId]));
      while (remaining.size > 0) {
        const parentIds = new Set(
          [...remaining.values()].filter((p): p is string => p !== null),
        );
        const leaves = [...remaining.keys()].filter((id) => !parentIds.has(id));
        if (leaves.length === 0) break;
        await tx.delete(libraryFolders).where(inArray(libraryFolders.id, leaves));
        for (const id of leaves) remaining.delete(id);
      }
      await tx.delete(libraries).where(inArray(libraries.id, guestLibIds));
    }
    if (guestTeamIds.length > 0) {
      await tx.delete(teams).where(inArray(teams.id, guestTeamIds));
    }
    // 兜底清掉仍挂在正式任务上的体验账号痕迹（正常隔离下不会出现）
    await tx.delete(taskAttachments).where(eq(taskAttachments.uploaderId, userId));
    await tx.delete(taskActivities).where(eq(taskActivities.actorId, userId));
    await tx.delete(documents).where(eq(documents.createdById, userId));
    await tx
      .delete(users)
      .where(and(eq(users.id, userId), isNotNull(users.guestExpiresAt)));
  });

  for (const key of blobKeys) {
    await deleteBlobIfUnreferenced(key).catch((e) => {
      console.error("[guest-cleanup] blob delete failed", key, e);
    });
  }
  return true;
}

let lastCleanupAt = 0;
let cleanupInFlight: Promise<number> | null = null;

/** 请求路径上的节流清理：正式请求顺手把过期体验账号清掉，不用等外部定时任务 */
export async function maybeCleanupExpiredGuests(minIntervalMs = 30_000): Promise<number> {
  if (cleanupInFlight) return cleanupInFlight;
  const now = Date.now();
  if (now - lastCleanupAt < minIntervalMs) return 0;
  lastCleanupAt = now;
  cleanupInFlight = cleanupExpiredGuests().finally(() => {
    cleanupInFlight = null;
  });
  return cleanupInFlight;
}

/**
 * 进程内定时清理：Next 服务启动时由 instrumentation.ts 调用。
 * 每 60 秒扫一次到期体验账号；即使没有外部 cron，倒计时结束后最多 1 分钟数据被清除。
 */
export function startGuestCleanupScheduler(intervalMs = 60_000): void {
  const g = globalThis as { __acGuestCleanupTimer?: ReturnType<typeof setInterval> };
  if (g.__acGuestCleanupTimer) return;
  const tick = () => {
    void cleanupExpiredGuests().catch((e) => console.error("[guest-cleanup] sweep failed", e));
  };
  g.__acGuestCleanupTimer = setInterval(tick, intervalMs);
  g.__acGuestCleanupTimer.unref?.();
}
