import { Suspense } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AuthGateway } from "../auth-gateway";
import { auth } from "@/lib/auth";
import { guestCookieName, verifyGuestCookieValue } from "@/lib/guest";
import { maybeCleanupExpiredGuests } from "@/lib/guest-cleanup";

// 登录页需读取 cookie、校验体验会话并顺手清理过期体验账号：按请求动态渲染，不在构建期查库
export const dynamic = "force-dynamic";

export default async function LoginPage() {
  await maybeCleanupExpiredGuests();

  const session = await auth();
  if (!session?.user) {
    const store = await cookies();
    const token = store.get(guestCookieName())?.value;
    // 浏览器里还留着未过期的体验 cookie → 免密恢复体验会话
    if (token && verifyGuestCookieValue(token)) redirect("/api/auth/guest/resume");
  }

  return (
    <Suspense>
      <AuthGateway initialTab="login" />
    </Suspense>
  );
}
