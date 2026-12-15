import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { libraries, libraryFolders, libraryItems } from "@/db/schema";
import { AppError, ForbiddenError } from "@/lib/errors";
import { assertFolderInLibrary, getLibraryAccess, libraryRefOf } from "./access";
import { createLibraryFolder, ensureLibrary } from "./folders";
import { findItemByName, putVersionByName } from "./versions";
import type { LibraryFolderRow, LibraryRef, LibraryRow } from "./types";

function cleanFilename(raw: string): string {
  const name = raw.trim().replace(/[\\/]/g, "");
  if (!name) throw new AppError("文件名不能为空");
  if (name.length > 200) throw new AppError("文件名不能超过 200 个字符");
  return name;
}

function copyName(name: string, n: number): string {
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  return `${base} - 副本${n > 1 ? ` (${n})` : ""}${ext}`;
}

function copyFolderName(name: string, n: number): string {
  return `${name} - 副本${n > 1 ? ` (${n})` : ""}`;
}

async function libraryForFolder(folderId: string): Promise<{ folder: LibraryFolderRow; library: LibraryRow }> {
  const [row] = await db
    .select({ folder: libraryFolders, library: libraries })
    .from(libraryFolders)
    .innerJoin(libraries, eq(libraryFolders.libraryId, libraries.id))
    .where(eq(libraryFolders.id, folderId));
  if (!row) throw new AppError("文件夹不存在");
  return row;
}

async function folderSiblings(libraryId: string, parentId: string | null) {
  return db
    .select({ id: libraryFolders.id, name: libraryFolders.name })
    .from(libraryFolders)
    .where(
      and(
        eq(libraryFolders.libraryId, libraryId),
        parentId ? eq(libraryFolders.parentId, parentId) : isNull(libraryFolders.parentId),
      ),
    );
}

async function uniqueFolderName(
  libraryId: string,
  parentId: string | null,
  sourceName: string,
  preferOriginal: boolean,
) {
  const existing = new Set((await folderSiblings(libraryId, parentId)).map((row) => row.name.toLowerCase()));
  if (preferOriginal && !existing.has(sourceName.toLowerCase())) return sourceName;
  for (let n = 1; n < 1000; n++) {
    const name = copyFolderName(sourceName, n);
    if (!existing.has(name.toLowerCase())) return name;
  }
  throw new AppError("无法生成文件夹副本名称");
}

async function uniqueFilename(
  libraryId: string,
  folderId: string | null,
  sourceName: string,
  preferOriginal: boolean,
) {
  if (preferOriginal && !(await findItemByName(db, libraryId, folderId, cleanFilename(sourceName)))) {
    return cleanFilename(sourceName);
  }
  for (let n = 1; n < 1000; n++) {
    const name = copyName(cleanFilename(sourceName), n);
    if (!(await findItemByName(db, libraryId, folderId, name))) return name;
  }
  throw new AppError("无法生成文件副本名称");
}

async function copyFileToFolder(
  actorId: string,
  itemId: string,
  targetRef: LibraryRef,
  targetFolderId: string | null,
): Promise<{ itemId: string; filename: string }> {
  const [row] = await db
    .select({ item: libraryItems, library: libraries })
    .from(libraryItems)
    .innerJoin(libraries, eq(libraryItems.libraryId, libraries.id))
    .where(eq(libraryItems.id, itemId));
  if (!row) throw new AppError("文件不存在");
  const sourceAccess = await getLibraryAccess(actorId, libraryRefOf(row.library));
  if (!sourceAccess) throw new ForbiddenError("你没有该文件的访问权限");

  const targetLibrary = await ensureLibrary(targetRef);
  const targetAccess = await getLibraryAccess(actorId, targetRef);
  if (!targetAccess?.canEdit) throw new ForbiddenError("你没有目标资源库的编辑权限");
  if (targetFolderId) await assertFolderInLibrary(db, targetLibrary.id, targetFolderId);

  const filename = await uniqueFilename(
    targetLibrary.id,
    targetFolderId,
    row.item.filename,
    row.library.id !== targetLibrary.id || row.item.folderId !== targetFolderId,
  );
  const result = await putVersionByName(db, {
    library: targetLibrary,
    folderId: targetFolderId,
    filename,
    mimeType: row.item.mimeType,
    storageKey: row.item.currentStorageKey,
    size: row.item.size,
    note: "manual",
    origin: "manual",
    createdById: actorId,
    operationType: "item_copied",
    operationNote: `复制自 ${row.item.filename}`,
  });
  return { itemId: result.itemId, filename };
}

async function copyFolderContents(
  actorId: string,
  targetRef: LibraryRef,
  sourceFolderId: string,
  targetFolderId: string,
): Promise<{ files: number; folders: number }> {
  let files = 0;
  let folders = 1;
  const [childFolders, items] = await Promise.all([
    db
      .select({ id: libraryFolders.id, name: libraryFolders.name })
      .from(libraryFolders)
      .where(eq(libraryFolders.parentId, sourceFolderId)),
    db
      .select({ id: libraryItems.id })
      .from(libraryItems)
      .where(eq(libraryItems.folderId, sourceFolderId)),
  ]);

  for (const child of childFolders) {
    const created = await createLibraryFolder(actorId, targetRef, targetFolderId, child.name);
    const nested = await copyFolderContents(actorId, targetRef, child.id, created.id);
    files += nested.files;
    folders += nested.folders;
  }
  for (const item of items) {
    await copyFileToFolder(actorId, item.id, targetRef, targetFolderId);
    files += 1;
  }
  return { files, folders };
}

/**
 * 复制文件/文件夹到目标库/目标文件夹。源库只需要读权限，目标库需要写权限；
 * 同名时生成 Windows 风格的「- 副本」名称。
 */
export async function copyLibraryEntry(
  actorId: string,
  input: {
    kind: "item" | "folder";
    id: string;
    targetRef: LibraryRef;
    targetFolderId: string | null;
  },
): Promise<{ kind: "item" | "folder"; id: string; name: string; teamId: string | null }> {
  const targetLibrary = await ensureLibrary(input.targetRef);
  const targetAccess = await getLibraryAccess(actorId, input.targetRef);
  if (!targetAccess?.canEdit) throw new ForbiddenError("你没有目标资源库的编辑权限");
  if (input.targetFolderId) {
    await assertFolderInLibrary(db, targetLibrary.id, input.targetFolderId);
  }

  if (input.kind === "item") {
    const [row] = await db
      .select({ item: libraryItems, library: libraries })
      .from(libraryItems)
      .innerJoin(libraries, eq(libraryItems.libraryId, libraries.id))
      .where(eq(libraryItems.id, input.id));
    if (!row) throw new AppError("文件不存在");
    const sourceAccess = await getLibraryAccess(actorId, libraryRefOf(row.library));
    if (!sourceAccess) throw new ForbiddenError("你没有该文件的访问权限");
    const copied = await copyFileToFolder(actorId, input.id, input.targetRef, input.targetFolderId);
    return { kind: "item", id: copied.itemId, name: copied.filename, teamId: targetLibrary.teamId };
  }

  const { folder, library } = await libraryForFolder(input.id);
  const sourceAccess = await getLibraryAccess(actorId, libraryRefOf(library));
  if (!sourceAccess) throw new ForbiddenError("你没有该文件夹的访问权限");

  // 同一库内不能把文件夹粘到自己或自己的子文件夹里。
  if (library.id === targetLibrary.id && input.targetFolderId) {
    let cursor: string | null = input.targetFolderId;
    for (let depth = 0; cursor && depth < 100; depth++) {
      if (cursor === folder.id) throw new AppError("不能把文件夹粘贴到它自己或它的子文件夹里");
      const [parent] = await db
        .select({ parentId: libraryFolders.parentId })
        .from(libraryFolders)
        .where(eq(libraryFolders.id, cursor));
      cursor = parent?.parentId ?? null;
    }
  }

  const name = await uniqueFolderName(
    targetLibrary.id,
    input.targetFolderId,
    folder.name,
    library.id !== targetLibrary.id || folder.parentId !== input.targetFolderId,
  );
  const created = await createLibraryFolder(actorId, input.targetRef, input.targetFolderId, name);
  await copyFolderContents(actorId, input.targetRef, folder.id, created.id);
  return { kind: "folder", id: created.id, name, teamId: targetLibrary.teamId };
}

export type LibraryFolderStats = {
  fileCount: number;
  folderCount: number;
  totalSize: number;
};

/** 文件夹（含所有子文件夹）的文件数与文件总大小；folderId=null 表示资源库根。 */
export async function libraryFolderStats(
  actorId: string,
  ref: LibraryRef,
  folderId: string | null,
): Promise<LibraryFolderStats> {
  const library = await ensureLibrary(ref);
  const access = await getLibraryAccess(actorId, ref);
  if (!access) throw new ForbiddenError("你没有该资源库的访问权限");
  if (folderId) await assertFolderInLibrary(db, library.id, folderId);

  const [folders, items] = await Promise.all([
    db
      .select({ id: libraryFolders.id, parentId: libraryFolders.parentId })
      .from(libraryFolders)
      .where(eq(libraryFolders.libraryId, library.id)),
    db
      .select({ folderId: libraryItems.folderId, size: libraryItems.size })
      .from(libraryItems)
      .where(eq(libraryItems.libraryId, library.id)),
  ]);

  let included: Set<string> | null = null;
  if (folderId) {
    included = new Set([folderId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const folder of folders) {
        if (folder.parentId && included.has(folder.parentId) && !included.has(folder.id)) {
          included.add(folder.id);
          changed = true;
        }
      }
    }
  }

  const scopedItems = items.filter((item) => (included ? item.folderId !== null && included.has(item.folderId) : true));
  return {
    fileCount: scopedItems.length,
    folderCount: included ? included.size - 1 : folders.length,
    totalSize: scopedItems.reduce((sum, item) => sum + item.size, 0),
  };
}
