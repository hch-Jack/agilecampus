import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";

export type AccountPool = "guest" | "formal";

export function accountPoolOf(guestExpiresAt: Date | null | undefined): AccountPool {
  return guestExpiresAt ? "guest" : "formal";
}

/** 体验账号已过到期时刻（数据可能尚未被定时清理，但已不能再访问/交互） */
export function isExpiredGuest(
  guestExpiresAt: Date | null | undefined,
  now = Date.now(),
): boolean {
  return guestExpiresAt != null && guestExpiresAt.getTime() <= now;
}

/** 取账号所属池；账号不存在返回 null */
export async function getAccountPool(userId: string): Promise<AccountPool | null> {
  const [row] = await db
    .select({ guestExpiresAt: users.guestExpiresAt })
    .from(users)
    .where(eq(users.id, userId));
  if (!row) return null;
  return accountPoolOf(row.guestExpiresAt);
}
