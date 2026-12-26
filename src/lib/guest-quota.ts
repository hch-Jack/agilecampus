import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { AppError } from "@/lib/errors";

/** 单个体验账号最多可向 AI 助手发送的消息数（不论长短） */
export const GUEST_AI_MESSAGE_LIMIT = 6;
export const GUEST_AI_QUOTA_EXHAUSTED_MESSAGE = "当前体验用户额度已耗尽";

// 同一进程内的并发预占：数据库侧消息在模型返回后才落库，两个并发请求若只查已落库消息会同时通过。
const inFlight = new Map<string, number>();

/** 统计体验用户已发送给 AI 助手的用户消息总数（消息落库后才计入） */
export async function countGuestAiUserMessages(userId: string): Promise<number> {
  const rows = (await db.execute(sql`
    select count(*)::int as count
    from messages m
    inner join conversations c on c.id = m.conversation_id
    where m.role = 'user'
      and (
        (c.kind = 'personal' and c.owner_id = ${userId}::uuid)
        or (
          c.kind = 'project'
          and c.project_id in (
            select p.id from projects p
            inner join team_members tm on tm.team_id = p.team_id
            where tm.user_id = ${userId}::uuid
          )
        )
      )
  `)) as unknown as { count?: number | string }[];
  return Number(rows[0]?.count ?? 0);
}

/**
 * 为一次 AI 助手对话预占额度；正式账号直接放行（返回空释放函数）。
 * 体验账号达到 6 次后抛出「当前体验用户额度已耗尽」；释放函数应在回合结束（无论成败）调用。
 */
export async function reserveGuestAiMessageSlot(userId: string): Promise<() => void> {
  const [row] = await db
    .select({ guestExpiresAt: users.guestExpiresAt })
    .from(users)
    .where(eq(users.id, userId));
  if (!row?.guestExpiresAt) return () => {};

  const persisted = await countGuestAiUserMessages(userId);
  const used = persisted + (inFlight.get(userId) ?? 0);
  if (used >= GUEST_AI_MESSAGE_LIMIT) {
    throw new AppError(GUEST_AI_QUOTA_EXHAUSTED_MESSAGE);
  }

  inFlight.set(userId, (inFlight.get(userId) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (inFlight.get(userId) ?? 1) - 1;
    if (next > 0) inFlight.set(userId, next);
    else inFlight.delete(userId);
  };
}
