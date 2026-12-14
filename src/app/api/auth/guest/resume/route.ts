import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { auth, signIn } from "@/lib/auth";
import { getActiveGuestByToken, guestCookieName } from "@/lib/guest";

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

/**
 * 浏览器带着未过期的体验 cookie 回到登录页时，凭 cookie 免密恢复会话。
 * cookie 已过期/账号已清理/已转正式 → 清掉 cookie 回登录页。
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const store = await cookies();
  const token = store.get(guestCookieName())?.value;
  const loginUrl = (query = "") =>
    NextResponse.redirect(new URL(`/login${query}`, url.origin));

  if (!token) return loginUrl();

  const recipient = await getActiveGuestByToken(token);
  if (!recipient) {
    store.delete(guestCookieName());
    return loginUrl("?guest=expired");
  }

  const session = await auth();
  if (session?.user) {
    return NextResponse.redirect(new URL("/welcome", url.origin));
  }

  try {
    await signIn("guest", { token, redirectTo: "/welcome" });
    return loginUrl();
  } catch (e) {
    if (isRedirect(e)) throw e;
    store.delete(guestCookieName());
    console.error("[guest resume] signIn failed", e);
    return loginUrl("?guest=error");
  }
}
