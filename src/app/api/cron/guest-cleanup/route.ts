import { NextResponse } from "next/server";
import { cleanupExpiredGuests } from "@/lib/guest-cleanup";

// 体验账号过期清理端点：外部调度可定时打；CRON_SECRET 为唯一护栏。
// 服务进程内的 instrumentation 定时器也会每 60 秒自动清理一次。
export async function POST(req: Request) {
  const secret = process.env.CRON_SECRET;
  const header = req.headers.get("authorization");
  const provided = header ? /^Bearer\s+(.+)$/i.exec(header.trim())?.[1]?.trim() : null;
  if (!secret || provided !== secret) {
    return NextResponse.json({ error: "未授权" }, { status: 401 });
  }

  try {
    const removed = await cleanupExpiredGuests();
    return NextResponse.json({ removed });
  } catch (e) {
    console.error("[/api/cron/guest-cleanup]", e);
    return NextResponse.json({ error: "服务器错误" }, { status: 500 });
  }
}
