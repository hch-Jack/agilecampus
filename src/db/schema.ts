import {
  pgTable,
  pgEnum,
  uuid,
  text,
  uniqueIndex,
  primaryKey,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  boolean,
  check,
  customType,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
// 相对路径而非 `@/lib/time`：schema 由 drizzle-kit 独立加载，那边没有配路径别名
import { dbWallClockToInstant, instantToDbWallClock, isValidTimeZone } from "../lib/time";

// 二进制大对象：附件文件内容直存 PostgreSQL（团队自建/NAS 部署，随库备份免运维）
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

// ------------------------------------------------------------------ 时间列

/**
 * 本连接的 PG 会话时区（`SHOW timezone`）。由 `src/db/index.ts` 连上库后探明注入。
 *
 * 初值 `UTC` 是兜底：一来那是 drizzle 内置的假设，二来探不到时区时（库还没起来）
 * 至少与改动前的行为一致，且后续任何查询本来都会失败。
 */
let dbTimeZone = "UTC";

/** 探明会话时区后调用；非法值一律忽略，保留原值 */
export function setDbTimeZone(tz: unknown): void {
  if (isValidTimeZone(tz)) dbTimeZone = tz;
}

export function getDbTimeZone(): string {
  return dbTimeZone;
}

/**
 * **无时区 `timestamp` 列**（站内所有时间列都是它，即钟面读数，本身不带偏移）。
 *
 * 为什么不用 drizzle 自带的 `timestamp()`：它对这类列一律 `new Date(值 + "+0000")`，
 * 也就是**假定钟面是 UTC**；而 PG 自己写时间时（`now()` / `defaultNow()`）落的是
 * **会话时区**的钟面。两边口径不一致，凡是数据库写的时间就整整差一个偏移 ——
 * 库会话在 +08 时，页面上每个「创建于/更新于/活动日志」都慢 8 小时，
 * 而库会话在 UTC 时又恰好对的（`docker-compose.prod.yml` 那套就是）。
 *
 * 这里两个方向都按会话时区显式换算：写的时候自己先把钟面算好（不带偏移，PG 便不会再动它），
 * 读的时候再按同一个时区还原。于是**库会话时区配成什么都不会错**，
 * 「PG 时区必须等于 Node 时区」这个暗礁也就不存在了。
 *
 * 类型仍是 `timestamp`，物理 schema 不变，`db:push` 不会产生任何 ALTER。
 */
const dbWallClock = customType<{ data: Date; driverData: string }>({
  dataType: () => "timestamp",
  toDriver: (value) => instantToDbWallClock(dbTimeZone, value as Date),
  fromDriver: (value) =>
    (value as unknown) instanceof Date
      ? (value as unknown as Date)
      : dbWallClockToInstant(dbTimeZone, String(value)),
});

/** 无默认值的时间列（如 `start_time`、`feishu_bound_at`） */
export const dbTimestamp = (name: string) => dbWallClock(name);

/** 默认取 DB 时钟的时间列；`default(sql`now()`)` 与原来的 `.defaultNow()` 生成同一条 DDL */
export const dbTimestampNow = (name: string) => dbWallClock(name).default(sql`now()`);

export const teamRoleEnum = pgEnum("team_role", ["admin", "teacher", "student"]);
export type TeamRole = (typeof teamRoleEnum.enumValues)[number];

// 注册时自填的身份，存在用户上、跨团队复用，可空（存量用户与飞书自动建号用户为 NULL）。
// 刻意不含 admin：admin 是团队内权限，只能由建团或团队管理员授予，
// 枚举里没有这个值，注册路径就无法自助提权。
export const userIdentityEnum = pgEnum("user_identity", ["teacher", "student"]);
export type UserIdentity = (typeof userIdentityEnum.enumValues)[number];

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    // 用户名（站内昵称）：全局唯一——私信按用户名精准定位到人，注册查重 + 此索引兜底
    name: text("name").notNull(),
    identity: userIdentityEnum("identity"),
    // 飞书绑定（一对一，可空=未绑定）：open_id 为应用内用户唯一标识，发私信用之
    feishuOpenId: text("feishu_open_id").unique(),
    feishuName: text("feishu_name"),
    feishuBoundAt: dbTimestamp("feishu_bound_at"),
    // 时区偏好：IANA 名（如 Asia/Shanghai），或 "auto" = 跟随浏览器（见 lib/time.ts）。
    // 默认中国时间 —— 部署容器跑在 UTC，不给默认值的话用户看到的时间会慢 8 小时。
    // 这里写字面量而非常量：schema 由 drizzle-kit 独立加载，不引应用侧的模块。
    // 两份值必须一致，有 tests/time.test.ts 盯着。
    timezone: text("timezone").notNull().default("Asia/Shanghai"),
    // 助手「记得多少上文」：每轮把会话里最近 N 条聊天记录一并喂给模型（0 = 完全不看历史）。
    // 一个数供两个 scope 共用 —— 工作台助手与项目页助手读的是同一条偏好。
    // 默认 10（约五轮问答）；上下限与钳制在 lib/agent/memory.ts 收口，别在别处写死数字。
    aiHistoryLimit: integer("ai_history_limit").notNull().default(10),
    // 新手教程：首次登录自动弹出时即打点；NULL = 尚未看过（新注册与存量未弹过的都算）。
    // 存库而非 localStorage：换浏览器/清缓存不会重复弹；将来想给全站重放教程，批量清这列即可。
    tutorialSeenAt: dbTimestamp("tutorial_seen_at"),
    // 工作台自定义布局：版本信封 `{ v: 1, items: [...] }`（见 lib/dashboard-layout.ts）。
    // NULL = 从未自定义（用默认布局）；`items: []` = 用户主动把卡片删光 —— 两者语义不同。
    // 刻意不标类型：布局结构属于应用层，schema 由 drizzle-kit 独立加载，读写在 store 里收口。
    dashboardLayout: jsonb("dashboard_layout"),
    // 全域常驻栏布局：结构同 dashboardLayout（同一套网格引擎与缩放）。
    // NULL = 用默认常驻栏；`items: []` = 用户主动清空。
    railLayout: jsonb("rail_layout"),
    // 常驻栏收起状态：记住用户上次的选择（按账号跨设备）；NULL = 默认收起。
    railCollapsed: boolean("rail_collapsed"),
    // 登录成功后是否落到欢迎页（false = 直接进工作台）
    showWelcome: boolean("show_welcome").notNull().default(true),
    // 免注册体验账号：非空 = 体验账号及其到期时刻（创建起 5 小时）。
    // 到期后数据由 lib/guest-cleanup 清除；转为正式账号时置回 NULL。
    guestExpiresAt: dbTimestamp("guest_expires_at"),
    // 头像：PNG/JPEG/WebP 直存库内（与私信附件同构），经 /api/avatars/[userId] 流出。
    // avatarUpdatedAt 兼作缓存破坏版本号（URL 带 ?v=），换头像即覆盖旧图。
    avatarData: bytea("avatar_data"),
    avatarMime: text("avatar_mime"),
    avatarUpdatedAt: dbTimestamp("avatar_updated_at"),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("users_name_unique").on(t.name),
    index("users_guest_expires_idx").on(t.guestExpiresAt),
  ],
);

// 私信附件：与任务附件同构，单文件上限 1GB（lib/dm.ts）。
// `storageKey` 非空 = 正文在磁盘上（见 lib/blob-store.ts），`data` 留空 Buffer；
// 历史附件仍是库内 bytea。附件随消息先落库再被消息引用；站内无删除入口，留档即永久。
export const dmAttachments = pgTable("dm_attachments", {
  id: uuid("id").primaryKey().defaultRandom(),
  uploaderId: uuid("uploader_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  filename: text("filename").notNull(),
  mimeType: text("mime_type"),
  size: integer("size").notNull(),
  data: bytea("data").notNull(),
  storageKey: text("storage_key"),
  createdAt: dbTimestampNow("created_at").notNull(),
});

// 用户间私信（点对点，无群聊）：content 与 attachmentId 至少其一非空（应用层校验）。
// readAt 由收件方打开会话时批量置为 now()——未读数与已读标记共用这一个字段。
export const dmMessages = pgTable(
  "dm_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    senderId: uuid("sender_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    recipientId: uuid("recipient_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    content: text("content").notNull().default(""),
    attachmentId: uuid("attachment_id").references(() => dmAttachments.id, {
      onDelete: "set null",
    }),
    readAt: dbTimestamp("read_at"),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [
    index("dm_messages_recipient_idx").on(t.recipientId),
    index("dm_messages_sender_idx").on(t.senderId),
    index("dm_messages_attachment_idx").on(t.attachmentId),
  ],
);

// 会话列表（消息栏）：搜索添加或收发过消息即建立一行，双方各自持有。
// 仅作列表成员与排序之用，已读状态记在消息上。
export const dmContacts = pgTable(
  "dm_contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    peerId: uuid("peer_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("dm_contacts_owner_peer_unique").on(t.ownerId, t.peerId),
    index("dm_contacts_owner_idx").on(t.ownerId),
  ],
);

// —— 群聊（微信/QQ 式）。表名带 dm_ 前缀属私信域：conversations/messages 已被 AI 会话占用。——

// 群：名称 1..30 字由应用层校验（lib/group-chat.ts）；解散即删行，成员/消息/邀请随 cascade 清掉
export const dmGroups = pgTable("dm_groups", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  createdAt: dbTimestampNow("created_at").notNull(),
});

// 群成员：lastReadAt 是未读基线——进群/接受邀请/打开会话时置为 DB 时钟 now()，
// 未读 = 该时刻**之后**别人发的消息。所有写入都用 DB 时钟（列默认值或 sql`now()`），
// 绝不传 JS Date，避免与 dbWallClock 的会话时区换算口径打架。
export const dmGroupMembers = pgTable(
  "dm_group_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => dmGroups.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    lastReadAt: dbTimestampNow("last_read_at").notNull(),
    joinedAt: dbTimestampNow("joined_at").notNull(),
  },
  (t) => [
    uniqueIndex("dm_group_members_group_user_unique").on(t.groupId, t.userId),
    index("dm_group_members_user_idx").on(t.userId),
  ],
);

// 群消息：content 与 attachmentId 至少其一非空（应用层校验，同 dm_messages）；
// 附件复用 dm_attachments。群聊无已读回执，已读状态只记在成员表的 lastReadAt 上。
export const dmGroupMessages = pgTable(
  "dm_group_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => dmGroups.id, { onDelete: "cascade" }),
    senderId: uuid("sender_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    content: text("content").notNull().default(""),
    attachmentId: uuid("attachment_id").references(() => dmAttachments.id, {
      onDelete: "set null",
    }),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [
    index("dm_group_messages_group_created_idx").on(t.groupId, t.createdAt),
    index("dm_group_messages_attachment_idx").on(t.attachmentId),
  ],
);

// 群邀请：**行存在即待处理**，接受/拒绝都删行——(群, 被邀请人) 唯一索引即保证
// 「一人最多一份待处理邀请」，拒绝后行已删可重邀，无需 status 列。
export const dmGroupInvites = pgTable(
  "dm_group_invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => dmGroups.id, { onDelete: "cascade" }),
    inviterId: uuid("inviter_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    inviteeId: uuid("invitee_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("dm_group_invites_group_invitee_unique").on(t.groupId, t.inviteeId),
    index("dm_group_invites_invitee_idx").on(t.inviteeId),
  ],
);

export const teams = pgTable("teams", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  inviteCode: text("invite_code").notNull().unique(),
  createdAt: dbTimestampNow("created_at").notNull(),
});

export const teamMembers = pgTable(
  "team_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: teamRoleEnum("role").notNull().default("student"),
    // 审批权限（按人勾选，管理员在权限页授予；admin 角色天然拥有全部三项，
    // 不依赖这三列——防唯一管理员把自己锁死）。加入团队默认全不勾。
    canApproveTaskDone: boolean("can_approve_task_done").notNull().default(false),
    canApproveResource: boolean("can_approve_resource").notNull().default(false),
    canAcceptProject: boolean("can_accept_project").notNull().default(false),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [uniqueIndex("team_members_team_user_unique").on(t.teamId, t.userId)],
);

// completed = 结题验收通过（approval 流 project_acceptance 决定或有权者直接结题）
export const projectStatusEnum = pgEnum("project_status", ["active", "completed", "archived"]);
export const milestoneStatusEnum = pgEnum("milestone_status", ["open", "done"]);
export const taskStatusEnum = pgEnum("task_status", ["todo", "doing", "done"]);
export const taskPriorityEnum = pgEnum("task_priority", ["low", "medium", "high"]);
export type ProjectStatus = (typeof projectStatusEnum.enumValues)[number];
export type TaskStatus = (typeof taskStatusEnum.enumValues)[number];
export type TaskPriority = (typeof taskPriorityEnum.enumValues)[number];

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    status: projectStatusEnum("status").notNull().default("active"),
    startDate: date("start_date"),
    endDate: date("end_date"),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [index("projects_team_idx").on(t.teamId)],
);

export const milestones = pgTable(
  "milestones",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    targetDate: date("target_date"),
    status: milestoneStatusEnum("status").notNull().default("open"),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [index("milestones_project_idx").on(t.projectId)],
);

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    milestoneId: uuid("milestone_id").references(() => milestones.id, {
      onDelete: "set null",
    }),
    // 子任务层级：自引用，空＝顶层任务。父任务删则子任务随之（cascade）。
    // 自引用外键须显式标注 AnyPgColumn，否则 TS 推断成环。
    parentTaskId: uuid("parent_task_id").references((): AnyPgColumn => tasks.id, {
      onDelete: "cascade",
    }),
    title: text("title").notNull(),
    description: text("description"),
    completionNote: text("completion_note"),
    // 任务数据库自定义属性值：Record<属性id, 值>，定义在 database_properties。
    // 校验与 jsonb 键级合并收口在 lib/properties.ts；NULL = 从未写过自定义值。
    // 只标键→unknown 的宽松形状：值按属性类型各异（字符串/数字/选项id/数组…），校验在 lib
    properties: jsonb("properties").$type<Record<string, unknown>>(),
    assigneeId: uuid("assignee_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdById: uuid("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    startDate: date("start_date"),
    dueDate: date("due_date"),
    status: taskStatusEnum("status").notNull().default("todo"),
    priority: taskPriorityEnum("priority").notNull().default("medium"),
    // 完成是否需要老师/管理员审批：建任务时勾选，默认要审（沿用审批流上线前的口径）。
    // 关掉后学生把任务拖到「已完成」即直接完成，不再生成完成申请。
    requireApproval: boolean("require_approval").notNull().default(true),
    sortOrder: doublePrecision("sort_order").notNull().default(0),
    createdAt: dbTimestampNow("created_at").notNull(),
    updatedAt: dbTimestampNow("updated_at").notNull(),
  },
  (t) => [
    index("tasks_project_idx").on(t.projectId),
    index("tasks_assignee_idx").on(t.assigneeId),
    index("tasks_parent_idx").on(t.parentTaskId),
  ],
);

export const messageRoleEnum = pgEnum("message_role", ["user", "assistant", "tool"]);
export type MessageRole = (typeof messageRoleEnum.enumValues)[number];

// 会话两种形态，同表承载 —— messages 只认 conversationId，分表就得把这条外键劈成两半。
// project：项目助手（项目页），**全员共享**，projectId 必填、ownerId 为空。
// personal：控制台助手（右侧面板），**严格按 ownerId 隔离**，projectId 为空；
//          同一用户可以有多条（会话列表），由下面的 CHECK 保证形态、ownerId 普通索引保查询。
// 两者由 CHECK 围住，库层面就不可能出现「既是项目又是个人」的脏行。
export const conversationKindEnum = pgEnum("conversation_kind", ["project", "personal"]);
export type ConversationKind = (typeof conversationKindEnum.enumValues)[number];

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: conversationKindEnum("kind").notNull().default("project"),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "cascade" }),
    createdById: uuid("created_by_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title"),
    // 会话分类：预设名或用户自定义短标签（应用层归一化，≤20 字符）；null = 未分类。
    // 自动归类只在为空时写入，用户手动改过的不会被下一轮对话覆盖。
    category: text("category"),
    // 最近一次落消息的时间，会话列表据此按「最近用过」排序；
    // 可空 —— 老数据没有，回落到 createdAt（见 lib/agent/conversation.ts 的排序）。
    lastMessageAt: dbTimestamp("last_message_at"),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [
    index("conversations_project_idx").on(t.projectId),
    // 普通索引：每人可以有多条个人会话，不再唯一。
    index("conversations_owner_idx").on(t.ownerId),
    check(
      "conversations_scope_chk",
      sql`(${t.kind} = 'project' AND ${t.projectId} IS NOT NULL AND ${t.ownerId} IS NULL)
        OR (${t.kind} = 'personal' AND ${t.projectId} IS NULL AND ${t.ownerId} IS NOT NULL)`,
    ),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: messageRoleEnum("role").notNull(),
    content: text("content").notNull(),
    toolCalls: jsonb("tool_calls"),
    // 用户随这句话上传的文件（`{ id, filename, mimeType, size }[]`，指向 agent_files）。
    // 与 tool_calls 一样刻意不标类型：结构属于应用层，schema 由 drizzle-kit 独立加载。
    // 文件名/大小在这里留快照 —— 源文件被清理后，聊天记录里仍能显示它当时叫什么。
    attachments: jsonb("attachments"),
    // 一轮问答（user + assistant）共用这个 id：删一条就能精确删掉整轮。
    // 可空 —— 老数据没有，删除时退回按原始 created_at 配对（微秒只存在于库里，别经 JS Date）。
    turnId: uuid("turn_id"),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [
    index("messages_conversation_idx").on(t.conversationId),
    index("messages_turn_idx").on(t.conversationId, t.turnId),
  ],
);

// 用户给助手消息打的私有标签：标签属于「这个人」，不是消息本身的属性 ——
// 同一条消息在不同用户眼里可以是不同的标签集合。因此不能存在 messages 行上。
// 只允许给 role=assistant 的消息打标（应用层校验，见 lib/agent/message-tags.ts）。
export const messageTags = pgTable(
  "message_tags",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    messageId: uuid("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // 归一化后的短标签（≤20 码点）；同名标签可跨消息复用
    tag: text("tag").notNull(),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [
    // 同一用户给同一条消息重复打同一个标签视为幂等，不落第二行
    uniqueIndex("message_tags_message_user_tag_unique").on(t.messageId, t.userId, t.tag),
    // 「按标签查我的历史消息」与「列我的标签」都走这个前缀
    index("message_tags_user_tag_idx").on(t.userId, t.tag),
  ],
);

// ------------------------------------------------------- 个人上下文

// 个人上下文：每人自记的一组背景（研究方向、当下在忙什么、协作偏好…），喂给 AI 助手。
// shared（默认）会进**项目助手**的系统提示 —— 本项目团队所有人都能通过助手看到它；
// private 只进本人的控制台助手。默认 shared 是刻意的：团队助手要「知道每个人在做什么」，
// 逐条可退回 private 是把该由用户决定的那部分留给他自己。
export const personalContextVisibilityEnum = pgEnum("personal_context_visibility", [
  "shared",
  "private",
]);
export type PersonalContextVisibility = (typeof personalContextVisibilityEnum.enumValues)[number];

// manual = 用户自己在界面上填的；agent = 助手拟草案、用户点确认后落的（界面据此标来路）
export const personalContextSourceEnum = pgEnum("personal_context_source", ["manual", "agent"]);
export type PersonalContextSource = (typeof personalContextSourceEnum.enumValues)[number];

export const personalContexts = pgTable(
  "personal_contexts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    visibility: personalContextVisibilityEnum("visibility").notNull().default("shared"),
    source: personalContextSourceEnum("source").notNull().default("manual"),
    createdAt: dbTimestampNow("created_at").notNull(),
    updatedAt: dbTimestampNow("updated_at").notNull(),
  },
  (t) => [index("personal_contexts_user_idx").on(t.userId, t.visibility)],
);

// ------------------------------------------------------------------ 技能（AI 助手）
//
// 技能 = 一段给模型看的工作流说明（SKILL.md 的正文）+ 可选的文本参考文件。
// 内置技能不入库（见 lib/agent/skill-builtins.ts），这张表只放用户自建 / 导入 / 让助手代写的。
// `files` 是 `[{ path, content }]`：只收文本，脚本原样保存但**永不执行**（没有沙箱）。
// 技能只属于个人助手：项目助手是团队共享会话，把私人技能读进上下文会泄露给队友。
export const skillSourceEnum = pgEnum("skill_source", ["manual", "agent", "import"]);
export type SkillSource = (typeof skillSourceEnum.enumValues)[number];

export type SkillFile = { path: string; content: string };

export const skills = pgTable(
  "skills",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull(),
    instructions: text("instructions").notNull(),
    // 参考文件（只读文本）。JSONB 数组；类型属于应用层，读写收口在 lib/skill.ts。
    files: jsonb("files").$type<SkillFile[]>().notNull().default([]),
    source: skillSourceEnum("source").notNull().default("manual"),
    // 导入来源：claude（SKILL.md / zip 包）| markdown | json；内置技能用 agilecampus
    origin: text("origin"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: dbTimestampNow("created_at").notNull(),
    updatedAt: dbTimestampNow("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("skills_user_name_unique").on(t.userId, t.name),
    index("skills_user_idx").on(t.userId),
  ],
);

export const taskDependencies = pgTable(
  "task_dependencies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    predecessorId: uuid("predecessor_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    successorId: uuid("successor_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("task_dep_pair_unique").on(t.predecessorId, t.successorId),
    index("task_dep_predecessor_idx").on(t.predecessorId),
  ],
);

// Personal API Token：CC 等浏览器外调用的认证凭据。
// 明文只生成时返回一次，库中仅存 sha256 hash（高熵 token 无需 bcrypt，且 hash 可建唯一索引供 O(1) 查验）。
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: dbTimestampNow("created_at").notNull(),
    lastUsedAt: dbTimestamp("last_used_at"),
    revokedAt: dbTimestamp("revoked_at"),
  },
  (t) => [index("api_tokens_user_idx").on(t.userId)],
);

// 资源占用登记：团队共享资源（服务器/算力等）的占用记录，纯登记无审批。
// endTime 可空=占用中；时长 = endTime - startTime（结束后计算）。
export const resourceUsages = pgTable(
  "resource_usages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    resourceName: text("resource_name").notNull(),
    purpose: text("purpose"),
    startTime: dbTimestamp("start_time").notNull(),
    endTime: dbTimestamp("end_time"),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [
    index("resource_usages_team_idx").on(t.teamId),
    index("resource_usages_user_idx").on(t.userId),
  ],
);

export const labelColorEnum = pgEnum("label_color", [
  "slate",
  "red",
  "amber",
  "green",
  "blue",
  "violet",
  "pink",
]);
export type LabelColor = (typeof labelColorEnum.enumValues)[number];

// 标签挂在团队而非项目：实验室内项目多且同质，共享一套免去每建一项目重建之苦。
// 唯一索引建在普通两列，大小写不敏感去重由 lib/label.ts 的 lower() 查询承担。
export const labels = pgTable(
  "labels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: labelColorEnum("color").notNull().default("slate"),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("labels_team_name_unique").on(t.teamId, t.name),
    index("labels_team_idx").on(t.teamId),
  ],
);

export const taskLabels = pgTable(
  "task_labels",
  {
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    labelId: uuid("label_id")
      .notNull()
      .references(() => labels.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.taskId, t.labelId] }),
    index("task_labels_label_idx").on(t.labelId),
  ],
);

// 任务附件：单文件上限 1GB（lib/attachment.ts）。`storageKey` 非空 = 正文在磁盘上，
// `data` 留空 Buffer；历史附件仍是库内 bytea。任务删除时附件行级联消失（磁盘文件
// 由删除路径尽力清理，不做级联）。
export const taskAttachments = pgTable(
  "task_attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    uploaderId: uuid("uploader_id")
      .notNull()
      .references(() => users.id),
    filename: text("filename").notNull(),
    mimeType: text("mime_type"),
    size: integer("size").notNull(),
    data: bytea("data").notNull(),
    storageKey: text("storage_key"),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [index("task_attachments_task_idx").on(t.taskId)],
);

// AI 助手对话里上传/生成的文件：与任务附件同构，单文件上限 1GB（lib/agent/files.ts），
// `storageKey` 非空 = 正文在磁盘上。**只属于上传者本人**——项目助手会话是团队共享的，
// 所以上传功能也只开在个人助手（工作台右侧面板），避免队友看到自己无权下载的文件。
// 用户可让助手把这些文件读进上下文，或复制成某个任务的附件（复制字节、各存一份）。
export const agentFiles = pgTable(
  "agent_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    filename: text("filename").notNull(),
    mimeType: text("mime_type"),
    size: integer("size").notNull(),
    data: bytea("data").notNull(),
    storageKey: text("storage_key"),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [index("agent_files_owner_idx").on(t.ownerId)],
);

// 任务动态：谁在何时对任务做了什么（创建/字段变更/子任务增改/附件增删）。
// 写入由 lib/task.ts 与 lib/attachment.ts 的写操作埋点承担，读端按 taskId 倒序取。
export const taskActivities = pgTable(
  "task_activities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id),
    type: text("type").notNull(),
    // type=field 时记变更字段名；其余类型为空
    field: text("field"),
    // 展示用文本（人名/中文名称/文件名），非裸 id；type=field 时为旧值→新值
    oldValue: text("old_value"),
    newValue: text("new_value"),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [index("task_activities_task_idx").on(t.taskId)],
);

// 动态流「已读/清除」标记：某用户在某条动态流（scope）里读到的最新时刻，未读 = 该时刻之后的动态条数。
// scope 取值："workbench"（工作台）或 "project:<项目id>"（项目页），两条流各记各的、互不影响。
// 没有标记 = 视为全部已读（功能上线时不给存量用户灌一屏未读）。
// cleared_at = 「清除记录」时刻：只影响该用户自己看到的动态流（隐藏该时刻前的记录），
// 库内数据与他人视图不动；此后新产生的记录照常显示。
export const feedReads = pgTable(
  "feed_reads",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(),
    lastReadAt: dbTimestampNow("last_read_at").notNull(),
    clearedAt: dbTimestamp("cleared_at"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.scope] })],
);

// 动态流「单条隐藏」：普通用户删掉自己看到的一条动态时写这里，只影响本人。
// 团队管理员删除同一条动态则直接删 task_activities 行（全局生效），不写这张表。
// 任务删除 / 用户删除时级联清理。
export const activityHides = pgTable(
  "activity_hides",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    activityId: uuid("activity_id")
      .notNull()
      .references(() => taskActivities.id, { onDelete: "cascade" }),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.activityId] }),
    index("activity_hides_activity_idx").on(t.activityId),
  ],
);

// 任务留言板（评论）：团队成员可在任务详情页留言讨论。
// 任务删除时留言级联消失。
export const taskComments = pgTable(
  "task_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    // @ 提醒：被 @ 的用户 id 数组（选择器模型，非正文内联 @ 文本）。NULL = 无 @。
    // $type<string[]> 给 Drizzle 精确 TS 类型；jsonb 直存，读取按 string[] 还原。
    mentions: jsonb("mentions").$type<string[]>(),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [index("task_comments_task_idx").on(t.taskId)],
);

// 项目留言板：与 task_comments 同构，但挂项目级——项目整体讨论，不归属某个任务。
// 项目删除时留言级联消失；@ 提醒同 task_comments.mentions。
export const projectComments = pgTable(
  "project_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    // @ 提醒：被 @ 的用户 id 数组。NULL = 无 @；$type<string[]> 给精确 TS 类型。
    mentions: jsonb("mentions").$type<string[]>(),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [index("project_comments_project_idx").on(t.projectId)],
);

// ------------------------------------------------------- 审批（任务完成 / 资源占用）

export const approvalTypeEnum = pgEnum("approval_type", [
  "task_done",
  "resource_usage",
  "project_acceptance",
]);
export type ApprovalType = (typeof approvalTypeEnum.enumValues)[number];

// 行存在即待处理是不够的（历史决定要留档），故带 status 列；pending 行受
// partial unique index 保护：同一任务同时最多一条待审的完成申请。
export const approvalStatusEnum = pgEnum("approval_status", ["pending", "approved", "rejected"]);
export type ApprovalStatus = (typeof approvalStatusEnum.enumValues)[number];

/**
 * 审批申请：成员向**拥有对应审核权限**的成员（admin 恒有；其余由权限页授予）发起，
 * 任一有权限者通过即生效。
 *
 * - task_done：taskId 指向目标任务（任务保持未完成直至通过）；撤回或
 *   被管理员直接完成等替代路径会删掉 pending 行。
 * - resource_usage：**通过时才建** resource_usages 行，故资源信息以快照
 *   存在本行上；拒绝则不留占用痕迹。
 * - project_acceptance：projectId 指向申请结题的项目（项目保持 active 直至
 *   通过）；有验收权限者也可在项目页直接结题，不经申请。
 */
export const approvalRequests = pgTable(
  "approval_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    requesterId: uuid("requester_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: approvalTypeEnum("type").notNull(),
    // type=task_done 时必填
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    // type=project_acceptance 时必填：申请结题验收的项目
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    // type=resource_usage 时的资源快照
    resourceName: text("resource_name"),
    purpose: text("purpose"),
    startTime: dbTimestamp("start_time"),
    endTime: dbTimestamp("end_time"),
    status: approvalStatusEnum("status").notNull().default("pending"),
    // 决定人；pending 时为空。决定人被删号后置空，决定记录本身保留
    approverId: uuid("approver_id").references(() => users.id, { onDelete: "set null" }),
    decidedAt: dbTimestamp("decided_at"),
    // 审批人填写的拒绝原因（通过时为空）：随回执系统消息发给申请人，详情页也展示
    decisionNote: text("decision_note"),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("approval_task_pending_unique")
      .on(t.taskId)
      .where(sql`${t.status} = 'pending'`),
    // 同一项目同时最多一条待审的结题申请（与任务完成申请同款护栏）
    uniqueIndex("approval_project_pending_unique")
      .on(t.projectId)
      .where(sql`${t.status} = 'pending'`),
    index("approval_requests_team_status_idx").on(t.teamId, t.status),
    index("approval_requests_requester_idx").on(t.requesterId),
  ],
);

/**
 * 系统消息：审批流的通知落点（替代以往的点对点私信）。
 * 收件人在消息页「系统消息」一栏看到：申请提醒（给审批人）与结果回执（给申请人）。
 * approvalId 关联审批行——审批行删除（任务删除级联等）时消息随之消失。
 * readAt 由收件人展开系统消息栏时批量置为 now()，与 dm_messages 的已读口径一致。
 */
export const systemMessages = pgTable(
  "system_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    approvalId: uuid("approval_id")
      .notNull()
      .references(() => approvalRequests.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    readAt: dbTimestamp("read_at"),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [
    index("system_messages_user_created_idx").on(t.userId, t.createdAt),
    index("system_messages_approval_idx").on(t.approvalId),
  ],
);

// 个人任务计划：工作台日历里「我打算什么时候做这个任务」的自记。
// 与任务官方起止日（tasks.start_date/due_date）无关——那是排期，这是个人安排；
// 任务官方起止在日历里只读标记，个人计划段才是可编辑的。一个任务可有多段
// （如 1/1→1/3、1/5、1/8 各一行），单天即起=止；同段重复由唯一索引去重。
// 纯个人数据，不进任务动态流，换人/换浏览器都跟着账号走。
export const taskPlans = pgTable(
  "task_plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    // 计划做这任务的一段时间：[plannedStart, plannedEnd] 闭区间（YYYY-MM-DD，日历日，无时区）
    plannedStart: date("planned_start").notNull(),
    plannedEnd: date("planned_end").notNull(),
    // 自定义颜色：只存色板键（lib/task-plan-colors.ts）；NULL = 跟随任务状态
    color: text("color"),
    createdAt: dbTimestampNow("created_at").notNull(),
    updatedAt: dbTimestampNow("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("task_plans_user_task_range_unique").on(
      t.userId,
      t.taskId,
      t.plannedStart,
      t.plannedEnd,
    ),
    index("task_plans_user_idx").on(t.userId),
  ],
);

// ------------------------------------------------------- 任务数据库（Notion 化）

// 自定义属性类型。"person" = 人员，值是团队成员 userId（v1 单人）
export const propertyTypeEnum = pgEnum("property_type", [
  "text",
  "number",
  "select",
  "multi_select",
  "date",
  "person",
  "checkbox",
]);
export type PropertyType = (typeof propertyTypeEnum.enumValues)[number];

// 单选/多选选项：id 稳定（改名换色不变 id），color 取 lib/board-columns 的 LABEL_COLORS 键
export type PropertyOption = { id: string; name: string; color: string };

// 视图种类（人物库已取消，无 cards）
export const viewKindEnum = pgEnum("view_kind", ["table", "board", "timeline"]);
export type ViewKind = (typeof viewKindEnum.enumValues)[number];

// 属性定义：每个项目一份。值本体不在此表——以 properties JSONB 存在 tasks 行上（键=属性 id）。
// 删属性/删选项时由 lib/properties.ts 事务剥离任务上已存的值。
export const databaseProperties = pgTable(
  "database_properties",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: propertyTypeEnum("type").notNull(),
    // 仅 select/multi_select 使用；其他类型为 null
    options: jsonb("options").$type<PropertyOption[]>(),
    position: doublePrecision("position").notNull().default(0),
    createdAt: dbTimestampNow("created_at").notNull(),
    updatedAt: dbTimestampNow("updated_at").notNull(),
  },
  (t) => [index("database_properties_project_idx").on(t.projectId)],
);

// 视图配置：项目共享（D3）。config 结构属应用层，读写收口在 lib/database-views.ts（同
// dashboardLayout 惯例）。无持久视图时前端用派生的内置默认视图（表格/看板/时间线），
// 首次编辑才落库（D4，零迁移）。视图写权限与任务写一致（admin/student）。
export const projectViews = pgTable(
  "project_views",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    kind: viewKindEnum("kind").notNull(),
    name: text("name").notNull(),
    config: jsonb("config"),
    position: doublePrecision("position").notNull().default(0),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: dbTimestampNow("created_at").notNull(),
    updatedAt: dbTimestampNow("updated_at").notNull(),
  },
  (t) => [index("project_views_project_idx").on(t.projectId)],
);

// ---------------------------------------------------------------- 在线文档编辑

/**
 * 可编辑文档的元数据。用 `(source_type, source_id)` 多态指向实际来源：
 * 当前只有任务附件（`task_attachment`），后续「总资源库」新增
 * `resource_library` 来源时只需注册新的 DocumentSourceAdapter，编辑器、
 * 权限、版本、协作链路均无需改动。
 *
 * - `task_id` 是生命周期锚点：任务删除时文档行级联消失；资源库等没有任务的
 *   来源留空，由对应 adapter 的 `onDocumentDeleted` 负责清理。
 * - `collaboration_enabled = false`（默认）时同一时刻只允许一个用户编辑，
 *   由 document_locks 行锁保证；开启后允许多人同时编辑，保存用
 *   current_version 乐观锁。
 * - 文件内容本身仍以 task_attachments 为准（filename/mime/size/storage_key
 *   在该行上更新），这里只存编辑态与版本号。
 */
export const documents = pgTable(
  "documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id").notNull(),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    format: text("format").notNull(), // text | docx | sheet
    filename: text("filename").notNull(),
    mimeType: text("mime_type"),
    currentVersion: integer("current_version").notNull().default(1),
    collaborationEnabled: boolean("collaboration_enabled").notNull().default(false),
    createdById: uuid("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: dbTimestampNow("created_at").notNull(),
    updatedAt: dbTimestampNow("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("documents_source_unique").on(t.sourceType, t.sourceId),
    index("documents_task_idx").on(t.taskId),
  ],
);

/**
 * 文档版本历史（同时是完整审计）：每次保存写入一条不可变记录。
 * `storage_key` 始终指向一份磁盘 blob；当前版本允许与 task_attachments
 * 共用同一个 key，旧版本各自独享 key。docx 额外保存 Tiptap JSON
 * (`editor_state`)，后续打开优先用它作为编辑态真源，避免 docx↔HTML
 * 反复往返造成格式漂移。
 *
 * 保留策略：最新 50 个版本 + 第 1 版（原始版），裁剪时排除当前版本。
 */
export const documentVersions = pgTable(
  "document_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    filename: text("filename").notNull(),
    mimeType: text("mime_type"),
    size: integer("size").notNull(),
    storageKey: text("storage_key").notNull(),
    editorState: jsonb("editor_state"),
    note: text("note"), // initial | autosave | manual | restore | save_as
    createdById: uuid("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [uniqueIndex("document_versions_doc_version_unique").on(t.documentId, t.version)],
);

/**
 * 文档级额外编辑授权。上传者与团队 admin 的编辑/管理权由来源适配器实时
 * 推导，不落行；这里只存「额外授权给某个团队成员」的记录，撤销即删行。
 */
export const documentEditors = pgTable(
  "document_editors",
  {
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    grantedById: uuid("granted_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.documentId, t.userId] }),
    index("document_editors_user_idx").on(t.userId),
  ],
);

/**
 * 单人编辑锁：一行一文档。协作开关关闭时，只有持锁者可以保存。
 * TTL 90s、客户端 30s 心跳；过期锁在下一次获取时被直接覆盖，无需后台清理。
 * `expires_at` 由应用写，不能有默认值（db:push 不应产生 ALTER）。
 */
export const documentLocks = pgTable("document_locks", {
  documentId: uuid("document_id")
    .primaryKey()
    .references(() => documents.id, { onDelete: "cascade" }),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  sessionId: text("session_id").notNull(),
  acquiredAt: dbTimestampNow("acquired_at").notNull(),
  expiresAt: dbTimestamp("expires_at").notNull(),
});

// ---------------------------------------------------------------- 资源库（团队 / 个人）

export const libraryKindEnum = pgEnum("library_kind", ["team", "personal"]);

/**
 * 一个团队一个库、一个用户一个库。文件夹/条目/日志都挂在这里，
 * 权限由 kind + teamId/ownerId 推导，不额外存 ACL。
 */
export const libraries = pgTable(
  "libraries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: libraryKindEnum("kind").notNull(),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "cascade" }),
    // 同步水位：应用写，无默认值（避免 db:push 产生意外 ALTER）
    lastSyncedAt: dbTimestamp("last_synced_at"),
    createdAt: dbTimestampNow("created_at").notNull(),
    updatedAt: dbTimestampNow("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("libraries_team_unique").on(t.teamId),
    uniqueIndex("libraries_owner_unique").on(t.ownerId),
    check(
      "libraries_scope_chk",
      sql`(${t.kind} = 'team' AND ${t.teamId} IS NOT NULL AND ${t.ownerId} IS NULL)
        OR (${t.kind} = 'personal' AND ${t.teamId} IS NULL AND ${t.ownerId} IS NOT NULL)`,
    ),
  ],
);

/**
 * 资源库文件夹。parentId 为空表示根层；同一库同一层用 lower(name) 去重。
 * 默认文件夹（任务附件/私信/群聊/助手生成/群文件/手动上传）由服务幂等创建，
 * isDefault=true 的文件夹不可删除或改名。
 */
export const libraryFolders = pgTable(
  "library_folders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    libraryId: uuid("library_id")
      .notNull()
      .references(() => libraries.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id").references((): AnyPgColumn => libraryFolders.id, {
      onDelete: "restrict",
    }),
    name: text("name").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: dbTimestampNow("created_at").notNull(),
    updatedAt: dbTimestampNow("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("library_folders_name_unique").on(
      t.libraryId,
      sql`coalesce(${t.parentId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      sql`lower(${t.name})`,
    ),
    index("library_folders_tree_idx").on(t.libraryId, t.parentId),
  ],
);

/**
 * 资源库条目：同一库、同一文件夹内 lower(filename) 相同即同一项。
 * 所有版本共享不可变 blob key；currentStorageKey 是当前版本指针的冗余，
 * 方便下载与 blob 引用检查。
 */
export const libraryItems = pgTable(
  "library_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    libraryId: uuid("library_id")
      .notNull()
      .references(() => libraries.id, { onDelete: "cascade" }),
    // null = 资源库根目录（根下可放文件，也可以有文件夹）
    folderId: uuid("folder_id").references(() => libraryFolders.id, {
      onDelete: "restrict",
    }),
    filename: text("filename").notNull(),
    mimeType: text("mime_type"),
    size: integer("size").notNull(),
    currentVersion: integer("current_version").notNull().default(1),
    currentStorageKey: text("current_storage_key").notNull(),
    // manual | task | dm | group | agent | ai | mixed
    origin: text("origin").notNull().default("manual"),
    createdById: uuid("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: dbTimestampNow("created_at").notNull(),
    updatedAt: dbTimestampNow("updated_at").notNull(),
  },
  (t) => [
    // folder_id 可为 null（根目录）。唯一索引里把 null 归一成零 UUID，
    // 否则 PG 的 NULL 互不相等会让根目录出现同名文件。
    uniqueIndex("library_items_name_unique").on(
      t.libraryId,
      sql`coalesce(${t.folderId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      sql`lower(${t.filename})`,
    ),
    index("library_items_folder_idx").on(t.libraryId, t.folderId, t.updatedAt),
    check("library_items_version_chk", sql`${t.currentVersion} >= 1`),
    check("library_items_size_chk", sql`${t.size} >= 0`),
  ],
);

/** 不可变版本行：恢复历史 = 追加一条新版本，旧版本不动。 */
export const libraryVersions = pgTable(
  "library_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    libraryId: uuid("library_id")
      .notNull()
      .references(() => libraries.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => libraryItems.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    filename: text("filename").notNull(),
    mimeType: text("mime_type"),
    size: integer("size").notNull(),
    storageKey: text("storage_key").notNull(),
    /** 来源幂等键（如 task_attachment:<id>:<version>、dm_attachment:<id>）；手工版本为空 */
    sourceKey: text("source_key"),
    editorState: jsonb("editor_state"),
    // initial | import | sync | manual | autosave | restore | save_as
    note: text("note").notNull(),
    // manual | task | dm | group | agent | ai | edit
    origin: text("origin").notNull(),
    createdById: uuid("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("library_versions_item_version_unique").on(t.itemId, t.version),
    uniqueIndex("library_versions_source_unique").on(t.itemId, t.sourceKey),
    index("library_versions_item_time_idx").on(t.itemId, t.createdAt),
    index("library_versions_storage_idx").on(t.storageKey),
    check("library_versions_version_chk", sql`${t.version} >= 1`),
  ],
);

/**
 * 来源绑定：记录资源库条目来自哪个任务附件/私信附件/助手文件。
 * live = 跟随源文档新版本；snapshot = 只保留首次/显式同步的内容。
 */
export const librarySourceLinks = pgTable(
  "library_source_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    libraryId: uuid("library_id")
      .notNull()
      .references(() => libraries.id, { onDelete: "cascade" }),
    itemId: uuid("item_id")
      .notNull()
      .references(() => libraryItems.id, { onDelete: "cascade" }),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id").notNull(),
    mode: text("mode").notNull().default("snapshot"),
    // task | dm | group | agent
    origin: text("origin").notNull(),
    lastSourceVersion: integer("last_source_version"),
    lastSyncedStorageKey: text("last_synced_storage_key"),
    lastSyncedAt: dbTimestamp("last_synced_at"),
    createdById: uuid("created_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: dbTimestampNow("created_at").notNull(),
    updatedAt: dbTimestampNow("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("library_source_links_unique").on(t.libraryId, t.sourceType, t.sourceId),
    index("library_source_links_source_idx").on(t.sourceType, t.sourceId),
    index("library_source_links_item_idx").on(t.itemId),
    check("library_source_links_mode_chk", sql`${t.mode} in ('live', 'snapshot')`),
  ],
);

/**
 * 操作日志。actorName 是快照：用户注销后团队仍能看到「谁做过什么」。
 * itemId/folderId 允许 set null，删除对象后日志仍保留。
 */
export const libraryOperations = pgTable(
  "library_operations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    libraryId: uuid("library_id")
      .notNull()
      .references(() => libraries.id, { onDelete: "cascade" }),
    itemId: uuid("item_id").references(() => libraryItems.id, { onDelete: "set null" }),
    folderId: uuid("folder_id").references(() => libraryFolders.id, { onDelete: "set null" }),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    actorName: text("actor_name").notNull(),
    type: text("type").notNull(),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    note: text("note"),
    createdAt: dbTimestampNow("created_at").notNull(),
  },
  (t) => [
    index("library_operations_library_time_idx").on(t.libraryId, t.createdAt),
    index("library_operations_item_time_idx").on(t.itemId, t.createdAt),
  ],
);
