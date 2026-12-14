"use server";

import { cookies, headers } from "next/headers";
import { AppError } from "@/lib/errors";
import { signIn } from "@/lib/auth";
import {
  createGuestAccount,
  getActiveGuestByToken,
  guestCookieName,
  guestCookieOptions,
} from "@/lib/guest";
import { deleteGuestAccount, maybeCleanupExpiredGuests } from "@/lib/guest-cleanup";

export type GuestEntryState = { error: string } | null;

// signIn 成功时抛出 NEXT_REDIRECT——须原样上抛，不可当错误吞掉。
function isRedirect(e: unknown): boolean {
  return (
    typeof e === "object" &&
    e !== null &&
    "digest" in e &&
    typeof (e as { digest?: unknown }).digest === "string" &&
    (e as { digest: string }).digest.startsWith("NEXT_REDIRECT")
  );
}

async function isSecureRequest(): Promise<boolean> {
  try {
    const h = await headers();
    if ((h.get("x-forwarded-proto") ?? "").toLowerCase().startsWith("https")) return true;
  } catch {
    // 非请求上下文（极少见）按环境变量判断
  }
  return (
    (process.env.AGILECAMPUS_URL ?? "").startsWith("https://") ||
    (process.env.AUTH_URL ?? "").startsWith("https://")
  );
}

/**
 * 一键免注册体验：按浏览器 cookie 免密进入。
 * - 已有未过期体验 cookie：直接恢复同一个体验账号，不重复创建；
 * - 没有或已过期：创建新体验账号（含示例项目）+ 设置签名 cookie + 登录态。
 */
export async function startGuestExperienceAction(
  prev: GuestEntryState,
  formData: FormData,
): Promise<GuestEntryState> {
  void prev;
  void formData;
  await maybeCleanupExpiredGuests();
  const store = await cookies();
  const secure = await isSecureRequest();

  const existing = store.get(guestCookieName())?.value;
  if (existing) {
    const guest = await getActiveGuestByToken(existing);
    if (guest) {
      try {
        await signIn("guest", { token: existing, redirectTo: "/welcome" });
        return null;
      } catch (e) {
        if (isRedirect(e)) throw e;
        store.delete(guestCookieName());
      }
    } else {
      store.delete(guestCookieName());
    }
  }

  let created;
  try {
    created = await createGuestAccount();
  } catch (e) {
    if (e instanceof AppError) return { error: e.message };
    console.error("[guest] create account failed", e);
    return { error: "创建体验账号失败，请稍后重试" };
  }

  store.set(guestCookieName(), created.token, guestCookieOptions(created.expiresAt, secure));

  try {
    await signIn("guest", { token: created.token, redirectTo: "/welcome" });
    return null;
  } catch (e) {
    if (isRedirect(e)) throw e;
    store.delete(guestCookieName());
    await deleteGuestAccount(created.id).catch(() => {});
    console.error("[guest] signIn failed", e);
    return { error: "进入体验失败，请稍后重试" };
  }
}
