// Next.js 服务实例启动时调用一次：启动进程内的体验账号过期清理定时器。
// 浏览器请求路径（登录页 / AppLayout）还会做节流兜底清理；外部调度也可打
// POST /api/cron/guest-cleanup。
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    const { startGuestCleanupScheduler } = await import("./lib/guest-cleanup");
    startGuestCleanupScheduler();
  } catch (e) {
    console.error("[instrumentation] start guest cleanup scheduler failed", e);
  }
}
