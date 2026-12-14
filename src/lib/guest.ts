import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, isNotNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { AppError, isUniqueViolation } from "@/lib/errors";
import { hashPassword } from "@/lib/password";
import { createUser } from "@/lib/user";
import { seedOnboardingSampleContent } from "@/lib/onboarding";
import { AUTH_COOKIE_PREFIX } from "@/lib/cookie-prefix";
import { deleteGuestAccount } from "@/lib/guest-cleanup";

/** 单次免注册体验时长：5 小时 */
export const GUEST_DURATION_MS = 5 * 60 * 60 * 1000;
export const GUEST_DURATION_SECONDS = GUEST_DURATION_MS / 1000;

const GUEST_EMAIL_DOMAIN = "guest.local";

export type GuestAccount = {
  id: string;
  email: string;
  name: string;
  expiresAt: Date;
  token: string;
};

export function guestCookieName(): string {
  // 与 NextAuth session cookie 共用部署前缀：同机跑标准版/hw 版时互不覆盖
  return `${AUTH_COOKIE_PREFIX}.guest-token`;
}

export function guestCookieOptions(expiresAt: Date, secure: boolean) {
  const maxAge = Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 1000));
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure,
    path: "/",
    maxAge,
  };
}

function guestTokenSecret(): string {
  return process.env.AUTH_SECRET?.trim() || "agilecampus-guest-dev-secret";
}

function signGuestPayload(payload: string): string {
  return createHmac("sha256", guestTokenSecret()).update(payload).digest("base64url");
}

/** 生成浏览器 cookie 里保存的签名凭证：userId.exp.signature（不落库、不含密码） */
export function createGuestCookieValue(userId: string, expiresAt: Date): string {
  const exp = Math.floor(expiresAt.getTime() / 1000);
  const payload = `${userId}.${exp}`;
  return `${payload}.${signGuestPayload(payload)}`;
}

/** 校验签名与过期时间（纯函数，不查库）；过期或被篡改返回 null */
export function verifyGuestCookieValue(
  raw: string | null | undefined,
): { userId: string; expiresAt: number } | null {
  if (!raw) return null;
  const parts = raw.split(".");
  if (parts.length !== 3) return null;
  const [userId, expRaw, signature] = parts;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
    return null;
  }
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp * 1000 <= Date.now()) return null;
  const expected = signGuestPayload(`${userId}.${expRaw}`);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return { userId, expiresAt: exp * 1000 };
}

/** 用 cookie 凭证取仍然有效的体验账号；过期/已转正式/不存在一律 null */
export async function getActiveGuestByToken(
  token: string | null | undefined,
): Promise<GuestAccount | null> {
  const parsed = verifyGuestCookieValue(token);
  if (!parsed) return null;
  const [row] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      guestExpiresAt: users.guestExpiresAt,
    })
    .from(users)
    .where(eq(users.id, parsed.userId));
  if (!row?.guestExpiresAt) return null;
  if (row.guestExpiresAt.getTime() <= Date.now()) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    expiresAt: row.guestExpiresAt,
    token: token!,
  };
}

/**
 * 新建体验账号：与正常注册一样落 users 行并预置示例团队/项目/任务/附件/留言，
 * 然后把 guestExpiresAt 设为 5 小时后。
 */
export async function createGuestAccount(): Promise<GuestAccount> {
  const expiresAt = new Date(Date.now() + GUEST_DURATION_MS);
  const suffix = randomUUID().replace(/-/g, "").slice(0, 10);
  const email = `guest-${suffix}@${GUEST_EMAIL_DOMAIN}`;
  const name = `体验用户-${suffix.slice(0, 6)}`;
  // 随机不可用密码：体验账号只靠签名 cookie 免密进入，不能凭邮箱密码登录
  const password = randomUUID() + randomUUID();

  let created: { id: string; email: string; name: string };
  try {
    created = await createUser({ email, password, name, identity: "student" });
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError("创建体验账号失败，请稍后重试");
  }

  await db.update(users).set({ guestExpiresAt: expiresAt }).where(eq(users.id, created.id));

  try {
    await seedOnboardingSampleContent(created.id);
  } catch (e) {
    // 示例数据没建起来则把半个体验账号收掉，避免留下空账号
    await deleteGuestAccount(created.id).catch(() => {});
    console.error("[guest] seed onboarding failed", e);
    throw new AppError("初始化示例项目失败，请稍后重试");
  }

  return {
    id: created.id,
    email: created.email,
    name: created.name,
    expiresAt,
    token: createGuestCookieValue(created.id, expiresAt),
  };
}

/**
 * 体验账号转正式账号：保留同一个 users.id（团队/项目/任务/附件等全部保留），
 * 只补全邮箱、密码、用户名/身份，并清除 guestExpiresAt 与体验 cookie。
 */
export async function convertGuestToFormal(
  userId: string,
  input: {
    email: string;
    password: string;
    name: string;
    identity: "teacher" | "student";
  },
): Promise<{ id: string; email: string; name: string; identity: "teacher" | "student" }> {
  const [guest] = await db
    .select({ guestExpiresAt: users.guestExpiresAt })
    .from(users)
    .where(eq(users.id, userId));
  if (!guest) throw new AppError("账号不存在");
  if (!guest.guestExpiresAt) throw new AppError("当前账号已经是正式账号");
  if (guest.guestExpiresAt.getTime() <= Date.now()) {
    throw new AppError("体验已到期，无法转为正式账号");
  }

  const email = input.email.trim().toLowerCase();
  if (email.endsWith(`@${GUEST_EMAIL_DOMAIN}`)) {
    throw new AppError("请填写常用邮箱");
  }
  const name = input.name.trim();
  if (!name) throw new AppError("请填写用户名");

  const [emailTaken] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(sql`lower(${users.email}) = ${email}`, ne(users.id, userId)));
  if (emailTaken) throw new AppError("该邮箱已被注册");

  const [nameTaken] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(sql`lower(${users.name}) = lower(${name})`, ne(users.id, userId)));
  if (nameTaken) throw new AppError("该用户名已被使用，请换一个");

  const passwordHash = await hashPassword(input.password);
  try {
    const [updated] = await db
      .update(users)
      .set({
        email,
        passwordHash,
        name,
        identity: input.identity,
        guestExpiresAt: null,
      })
      .where(and(eq(users.id, userId), isNotNull(users.guestExpiresAt)))
      .returning({
        id: users.id,
        email: users.email,
        name: users.name,
        identity: users.identity,
      });
    if (!updated) throw new AppError("账号状态已变化，请刷新后重试");
    return {
      id: updated.id,
      email: updated.email,
      name: updated.name,
      identity: (updated.identity ?? input.identity) as "teacher" | "student",
    };
  } catch (e) {
    if (e instanceof AppError) throw e;
    if (isUniqueViolation(e)) throw new AppError("该邮箱或用户名已被使用，请更换后重试");
    throw e;
  }
}
