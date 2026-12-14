import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { auth } from "@/lib/auth";
import { db } from "@/db";
import { users } from "@/db/schema";
import { IdentityBadge } from "@/components/badges";
import { AssistantShell, AssistantToggle } from "@/components/assistant-shell";
import { MessagesPanelShell, MessagesToggle } from "@/components/messages-panel";
import { RightPanelPush } from "@/components/right-panel-push";
import { getAssistantPanelData } from "@/lib/agent/conversation";
import { ASSISTANT_CONVERSATION_COOKIE } from "@/lib/agent/assistant-panel-shared";
import { AUTO_TIMEZONE, DEFAULT_TIMEZONE, formatDateTime, listTimeZones } from "@/lib/time";
import { getTimeZonePref, resolveUserTimeZone } from "@/lib/time-pref";
import { userAvatarUrl } from "@/lib/user";
import { getRailCollapsed, getRailLayout } from "@/lib/dashboard-layout-store";
import { getApproverStatus, loadDashboardData } from "@/lib/dashboard-data";
import { listMyTeamNames } from "@/lib/team";
import { DashboardEditProvider } from "./dashboard/dashboard-edit-context";
import { AppRail } from "./rail/rail";
import { ProjTheme } from "./proj-theme";
import { NavLinks } from "./nav-links";
import { MobileNav } from "./mobile-nav";
import { TzSync } from "./tz-sync";
import { UserMenu } from "./user-menu";
import { GuestExperienceBar } from "./guest-experience-bar";
import { maybeCleanupExpiredGuests } from "@/lib/guest-cleanup";
import "./project.css";
import "./panels.css";

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await auth();
  if (!session?.user) redirect("/login");
  // 请求路径上的节流清理：把已到期的体验账号顺手清掉
  await maybeCleanupExpiredGuests();

  // 一次取齐顶栏需要的一切：身份徽章、「设置」菜单三个小窗的初始值
  const [row] = await db
    .select({
      name: users.name,
      email: users.email,
      identity: users.identity,
      feishuName: users.feishuName,
      feishuBoundAt: users.feishuBoundAt,
      timezone: users.timezone,
      avatarUpdatedAt: users.avatarUpdatedAt,
      tutorialSeenAt: users.tutorialSeenAt,
      showWelcome: users.showWelcome,
      guestExpiresAt: users.guestExpiresAt,
    })
    .from(users)
    .where(eq(users.id, session.user.id));
  const identity = row?.identity ?? null;
  const avatarUrl = userAvatarUrl(session.user.id, row?.avatarUpdatedAt ?? null);

  // 时区偏好为「跟随浏览器」时，才需要客户端把本机时区报到 cookie 里。
  // 助手面板的数据一次性取好（只读，不建会话）：会话列表 + 上次看的那条 + 其最近 200 条消息。
  // cookie 只是「上次看的是哪条」的提示，lib 会校验归属；面板在每个页面都常驻，别让它无限膨胀。
  const cookieStore = await cookies();
  const preferredConversationId =
    cookieStore.get(ASSISTANT_CONVERSATION_COOKIE)?.value ?? null;

  const [tz, timeZonePref, assistant, isApprover] = await Promise.all([
    resolveUserTimeZone(session.user.id),
    getTimeZonePref(session.user.id),
    getAssistantPanelData(session.user.id, preferredConversationId),
    getApproverStatus(session.user.id),
  ]);

  // 常驻栏：布局决定要加载哪些卡片的数据；审批人身份只影响「从未自定义」时的默认布局。
  // 工作台页面稍后读同样这批查询，React `cache()` 会在同一请求内去重。
  const [railLayout, railCollapsed] = await Promise.all([
    getRailLayout(session.user.id, { isApprover }),
    // 收起 / 展开按账号记住：上次退出时是展开的，这次登录也是展开的
    getRailCollapsed(session.user.id),
  ]);
  const railData = await loadDashboardData(session.user.id, {
    only: [...new Set(railLayout.items.map((item) => item.type))],
  });
  // 「资源库」导航下拉需要列出我加入的团队；只带 id/name，不把邀请码等带进客户端
  const libraryTeams = await listMyTeamNames(session.user.id);

  return (
    <ProjTheme>
      {/* 助手与消息浮窗共用一层挤压容器：互斥切换时正文宽度保持不变，不会抖 */}
      <RightPanelPush>
        <AssistantShell
          initialConversations={assistant.conversations}
          initialActiveId={assistant.activeId}
          initialMessages={assistant.messages}
        >
          {/* 消息系统的第二种形态：右侧浮窗（与助手同宽、互不共存）。
              tz 本来就为顶栏菜单算好了，浮窗里的消息沿用同一时区口径。 */}
          <MessagesPanelShell timeZone={tz}>
            <TzSync auto={timeZonePref === AUTO_TIMEZONE} />
            {/* app-topbar 只给全站顶栏的柔光玻璃样式认（project.css）；
                页面里的 <header> 是各自的标题区，别被那条规则顺带刷成白框。 */}
            <header className="app-topbar sticky top-0 z-20 flex items-center justify-between px-3 py-2 backdrop-blur sm:px-6 sm:py-3">
              <div className="flex items-center gap-2 sm:gap-6">
                {/* 手机端：四个分区放不下（会竖排折字），收进左上角菜单 */}
                <MobileNav libraryTeams={libraryTeams} />
                {/* 徽标回欢迎页（整屏的时钟页），不是工作台 */}
                <Link href="/welcome" className="ac-hit flex items-center gap-2">
                  <span
                    aria-hidden
                    className="ac-brand-mark grid h-9 w-9 place-items-center rounded-2xl bg-primary font-display text-base font-bold text-white"
                  >
                    A
                  </span>
                  <span className="ac-brand-word hidden font-display text-xl font-semibold text-ink sm:inline">AgileCampus</span>
                </Link>
                <NavLinks className="hidden sm:flex" libraryTeams={libraryTeams} />
              </div>
              <div className="flex items-center gap-1.5 sm:gap-3" data-tutorial="topbar-actions">
                <AssistantToggle />
                {/* 消息入口与 AI 助手并排：page 模式跳整页，drawer 模式开/关右侧浮窗 */}
                <MessagesToggle />
                <IdentityBadge identity={identity} className="hidden sm:inline-flex" />
                {avatarUrl ? (
                  // 有头像显图片；proj-avatar 类只在宇宙主题里有样式（描边光晕），图片沿用同一圈。
                  // 头像是 <2MB 的本地小图且按版本号寻址长缓存，next/image 优化器帮不上忙。
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={avatarUrl}
                    alt=""
                    className="proj-avatar hidden h-10 w-10 rounded-full border border-line object-cover sm:block"
                  />
                ) : (
                  <span
                    aria-hidden
                    className="proj-avatar hidden h-10 w-10 place-items-center rounded-full text-base font-bold text-white sm:grid"
                  >
                    {session.user.name?.charAt(0) || "?"}
                  </span>
                )}
                <span className="hidden text-sm text-ink-soft sm:inline">{session.user.name}</span>
                <UserMenu
                  // 教程从未看过（NULL）→ 顶栏首次加载自动弹出一次
                  tutorial={{ autoOpen: row?.tutorialSeenAt == null }}
                  isGuest={row?.guestExpiresAt != null}
                  profile={{
                    name: row?.name ?? "",
                    identity: row?.identity ?? null,
                    // 飞书自动建号的账号是随机占位密码、本人无从得知，改密码免验旧密码
                    feishuOnly: row?.email.endsWith("@feishu.local") ?? false,
                    avatarUrl,
                  }}
                  feishu={{
                    boundName: row?.feishuName ?? null,
                    boundAtLabel: row?.feishuBoundAt ? formatDateTime(tz, row.feishuBoundAt) : null,
                  }}
                  timezone={{
                    pref: row?.timezone ?? DEFAULT_TIMEZONE,
                    // 选项在服务端生成后整份传给客户端：两边各算一次会因 ICU 版本不同而不一致
                    options: listTimeZones(),
                  }}
                  showWelcome={row?.showWelcome ?? true}
                />
              </div>
            </header>
            {row?.guestExpiresAt && (
              <GuestExperienceBar
                expiresAt={row.guestExpiresAt.getTime()}
                initialName={row.name}
                initialIdentity={row.identity ?? "student"}
              />
            )}
            {/* 常驻栏与正文并排；正文居中在 75rem（设计稿 1200px 上限） */}
            <div className="app-body flex items-stretch">
              <DashboardEditProvider>
                <AppRail
                  initialLayout={railLayout}
                  initialData={railData}
                  initialCollapsed={railCollapsed}
                />
                <div className="min-w-0 flex-1">
                  <div className="app-content mx-auto w-full p-4 sm:p-6">{children}</div>
                </div>
              </DashboardEditProvider>
            </div>
          </MessagesPanelShell>
        </AssistantShell>
      </RightPanelPush>
    </ProjTheme>
  );
}
