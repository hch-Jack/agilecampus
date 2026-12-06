import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { AppError, ForbiddenError } from "@/lib/errors";
import {
  createTeam,
  dissolveTeam,
  getTeamForMember,
  getTeamMembership,
  joinTeam,
  leaveTeam,
  listMyTeams,
  listTeamMembers,
  removeMember,
  teamContentCounts,
} from "@/lib/team";
import { hasPermission } from "@/lib/team-permissions";
import {
  createLabel,
  deleteLabel,
  listTeamLabelsWithUsage,
  renameLabel,
  setTaskLabels,
} from "@/lib/label";
import {
  createResourceUsage,
  endResourceUsage,
  listTeamResourceUsages,
} from "@/lib/resource";
import {
  completeProjectDirectly,
  countUnreadSystemMessages,
  decideApproval,
  getApprovalDetail,
  listMyApprovalHistory,
  listMySystemMessages,
  listPendingApprovalsForApprover,
  markSystemMessagesRead,
  reopenProject,
  requestProjectAcceptance,
  requestResourceUsage,
} from "@/lib/approval";
import {
  createMilestone,
  listMyProjects,
  listProjectMilestones,
  listTeamProjects,
} from "@/lib/project";
import {
  createProjectComment,
  createTaskComment,
  deleteProjectComment,
  deleteTaskComment,
  listProjectBoardComments,
  listTaskComments,
} from "@/lib/comment";
import { deleteTask } from "@/lib/task";
import {
  addTaskPlanSegment,
  clearTaskPlan,
  listMyTaskPlans,
  removeTaskPlanSegment,
  setTaskPlanSegmentColor,
} from "@/lib/task-plan";
import { isTaskPlanColor } from "@/lib/task-plan-colors";
import { uploadAttachment } from "@/lib/attachment";
import {
  createPropertyDef,
  deletePropertyDef,
  listPropertyDefs,
  reorderPropertyDefs,
  setTaskProperties,
  updatePropertyDef,
} from "@/lib/properties";
import {
  browseLibrary,
  copyLibraryItem,
  describeLibraryItem,
  libraryRefFromScope,
  listItemVersionsForAgent,
  myLibrariesSummary,
  readLibraryFileText,
  searchLibrary,
} from "@/lib/agent/library";
import {
  createLibraryFolder,
  deleteLibraryFolder,
  renameLibraryFolder,
} from "@/lib/library/folders";
import {
  deleteLibraryItem,
  deleteLibraryVersion,
  moveLibraryItem,
  renameLibraryItem,
} from "@/lib/library/versions";
import { restoreLibraryVersion } from "@/lib/library/restore";
import { uploadToLibrary } from "@/lib/library/upload";
import { LIBRARY_FILE_TYPES } from "@/lib/library/file-kind";
import { countUnread, listConversations, listMessages } from "@/lib/dm";
import {
  countGroupUnread,
  countPendingGroupInvites,
  dissolveGroup,
  kickMember,
  leaveGroup,
  listGroupConversations,
  listMyGroupInvites,
  openGroupConversation,
  respondToGroupInvite,
} from "@/lib/group-chat";
import {
  createPersonalContext,
  deletePersonalContext,
  listMyPersonalContext,
  setPersonalContextVisibility,
} from "@/lib/personal-context";
import {
  updateUserPassword,
  updateUserProfile,
  updateUserTimeZone,
  userAvatarUrl,
} from "@/lib/user";
import { setAiHistoryLimit } from "@/lib/agent/memory";
import { deleteAllPersonalConversations } from "@/lib/agent/conversation";
import { AI_HISTORY_LIMIT_MAX, AI_HISTORY_LIMIT_MIN } from "@/lib/agent/history-limit";
import {
  getDashboardLayout,
  getRailCollapsed,
  getRailLayout,
  saveDashboardLayout,
  saveRailCollapsed,
  saveRailLayout,
} from "@/lib/dashboard-layout-store";
import type { DashboardLayoutDoc } from "@/lib/dashboard-layout";

type ActionRun = (userId: string, input: unknown) => Promise<unknown>;

export type PlatformActionDef = {
  description: string;
  input: z.ZodType;
  run: ActionRun;
};

function define<S extends z.ZodType>(
  description: string,
  input: S,
  run: (userId: string, input: z.infer<S>) => Promise<unknown>,
): PlatformActionDef {
  return {
    description,
    input,
    run: (userId, raw) => run(userId, raw as z.infer<S>),
  };
}

function parseDate(raw: string, label: string): Date {
  const value = new Date(raw);
  if (Number.isNaN(value.getTime())) throw new AppError(`${label}格式无效`);
  return value;
}

function decodeBase64(raw: string): Buffer {
  const buffer = Buffer.from(raw, "base64");
  if (buffer.length === 0) throw new AppError("文件内容为空");
  return buffer;
}

function toStream(buffer: Buffer): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(buffer));
      controller.close();
    },
  });
}

function planColor(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined || raw === null) return raw;
  if (!isTaskPlanColor(raw)) throw new AppError("颜色无效");
  return raw;
}

const libraryScopeSchema = {
  scope: z.enum(["personal", "team"]).default("personal"),
  teamId: z.uuid().nullish(),
};

const labelColor = z.enum(["slate", "red", "amber", "green", "blue", "violet", "pink"]);

export const PLATFORM_ACTIONS = {
  "team.list": define("列出我加入的团队及内容计数", z.object({}), async (userId) =>
    listMyTeams(userId),
  ),
  "team.get": define(
    "查看团队详情、成员与内容计数",
    z.object({ teamId: z.uuid() }),
    async (userId, input) => {
      const team = await getTeamForMember(userId, input.teamId);
      const [members, counts] = await Promise.all([
        listTeamMembers(input.teamId),
        teamContentCounts(input.teamId),
      ]);
      return { ...team, members, counts };
    },
  ),
  "team.create": define(
    "创建团队（创建者为管理员）",
    z.object({ name: z.string().trim().min(1, "请填写团队名称") }),
    async (userId, input) => createTeam(userId, input.name),
  ),
  "team.join": define(
    "凭邀请码加入团队",
    z.object({ inviteCode: z.string().trim().min(1, "请填写邀请码") }),
    async (userId, input) => joinTeam(userId, input.inviteCode),
  ),
  "team.dissolve": define(
    "解散团队（硬删除，不可恢复）",
    z.object({ teamId: z.uuid() }),
    async (userId, input) => {
      await dissolveTeam(userId, input.teamId);
      return { dissolved: input.teamId };
    },
  ),
  "team.members.list": define(
    "列出团队成员",
    z.object({ teamId: z.uuid() }),
    async (_userId, input) => listTeamMembers(input.teamId),
  ),
  "team.members.remove": define(
    "移除团队成员（管理员）",
    z.object({ teamId: z.uuid(), userId: z.uuid() }),
    async (userId, input) => {
      await removeMember(userId, input.teamId, input.userId);
      return { removed: input.userId };
    },
  ),
  "team.leave": define(
    "退出团队（可指定接任者；独自一人时需 dissolveIfSole）",
    z.object({
      teamId: z.uuid(),
      successorUserId: z.uuid().optional(),
      dissolveIfSole: z.boolean().optional(),
    }),
    async (userId, input) =>
      leaveTeam(userId, input.teamId, {
        successorUserId: input.successorUserId,
        dissolveIfSole: input.dissolveIfSole,
      }),
  ),
  "team.label.list": define(
    "列出团队标签及使用数",
    z.object({ teamId: z.uuid() }),
    async (userId, input) => listTeamLabelsWithUsage(userId, input.teamId),
  ),
  "team.label.create": define(
    "创建团队标签（管理员）",
    z.object({
      teamId: z.uuid(),
      name: z.string().trim().min(1, "请填写标签名"),
      color: labelColor.optional(),
    }),
    async (userId, input) =>
      createLabel(userId, input.teamId, { name: input.name, color: input.color }),
  ),
  "team.label.update": define(
    "修改团队标签名称或颜色（管理员）",
    z.object({
      labelId: z.uuid(),
      name: z.string().trim().min(1).optional(),
      color: labelColor.optional(),
    }),
    async (userId, input) =>
      renameLabel(userId, input.labelId, { name: input.name, color: input.color }),
  ),
  "team.label.delete": define(
    "删除团队标签（管理员）",
    z.object({ labelId: z.uuid() }),
    async (userId, input) => {
      await deleteLabel(userId, input.labelId);
      return { deleted: input.labelId };
    },
  ),
  "team.resource.list": define(
    "列出团队资源占用",
    z.object({ teamId: z.uuid() }),
    async (userId, input) => listTeamResourceUsages(userId, input.teamId),
  ),
  "team.resource.create": define(
    "登记资源占用（无审核权时自动转审批申请）",
    z.object({
      teamId: z.uuid(),
      resourceName: z.string().trim().min(1, "请填写资源名称"),
      purpose: z.string().trim().optional(),
      startTime: z.string().min(1, "请选择开始时间"),
      endTime: z.string().optional(),
    }),
    async (userId, input) => {
      const membership = await getTeamMembership(userId, input.teamId);
      if (!membership) throw new ForbiddenError();
      const payload = {
        resourceName: input.resourceName,
        purpose: input.purpose,
        startTime: parseDate(input.startTime, "开始时间"),
        endTime: input.endTime ? parseDate(input.endTime, "结束时间") : undefined,
      };
      if (hasPermission(membership.role, membership, "resource")) {
        const usage = await createResourceUsage(userId, input.teamId, payload);
        return { applied: true, usage };
      }
      await requestResourceUsage(userId, input.teamId, payload);
      return { applied: false, message: "已提交审批，待有审核权限的成员通过后生效" };
    },
  ),
  "team.resource.end": define(
    "结束进行中的资源占用",
    z.object({ usageId: z.uuid() }),
    async (userId, input) => endResourceUsage(userId, input.usageId),
  ),
  "project.list": define(
    "列出项目（可按团队过滤）",
    z.object({ teamId: z.uuid().optional() }),
    async (userId, input) =>
      input.teamId ? listTeamProjects(userId, input.teamId) : listMyProjects(userId),
  ),
  "project.milestone.list": define(
    "列出项目里程碑",
    z.object({ projectId: z.uuid() }),
    async (userId, input) => listProjectMilestones(userId, input.projectId),
  ),
  "project.milestone.create": define(
    "创建项目里程碑（管理员）",
    z.object({
      projectId: z.uuid(),
      title: z.string().trim().min(1, "请填写里程碑标题"),
      targetDate: z.iso.date().optional(),
    }),
    async (userId, input) =>
      createMilestone(userId, input.projectId, {
        title: input.title,
        targetDate: input.targetDate,
      }),
  ),
  "project.comment.list": define(
    "列出项目留言板",
    z.object({ projectId: z.uuid() }),
    async (userId, input) => listProjectBoardComments(userId, input.projectId),
  ),
  "project.comment.create": define(
    "在项目留言板留言",
    z.object({
      projectId: z.uuid(),
      content: z.string().trim().min(1, "留言内容不能为空").max(2000),
      mentions: z.array(z.uuid()).optional(),
    }),
    async (userId, input) =>
      createProjectComment(userId, input.projectId, input.content, input.mentions ?? []),
  ),
  "project.comment.delete": define(
    "删除项目留言",
    z.object({ commentId: z.uuid() }),
    async (userId, input) => {
      await deleteProjectComment(userId, input.commentId);
      return { deleted: input.commentId };
    },
  ),
  "project.acceptance.request": define(
    "申请项目结题验收",
    z.object({ projectId: z.uuid(), note: z.string().max(2000).optional() }),
    async (userId, input) => {
      await requestProjectAcceptance(userId, input.projectId, input.note);
      return { requested: input.projectId };
    },
  ),
  "project.acceptance.complete": define(
    "直接完成项目结题（有验收权）",
    z.object({ projectId: z.uuid() }),
    async (userId, input) => {
      await completeProjectDirectly(userId, input.projectId);
      return { completed: input.projectId };
    },
  ),
  "project.acceptance.reopen": define(
    "将已结题项目恢复为进行中（有验收权）",
    z.object({ projectId: z.uuid() }),
    async (userId, input) => {
      await reopenProject(userId, input.projectId);
      return { reopened: input.projectId };
    },
  ),
  "project.property.list": define(
    "列出项目的自定义属性定义",
    z.object({ projectId: z.uuid() }),
    async (userId, input) => listPropertyDefs(userId, input.projectId),
  ),
  "project.property.create": define(
    "创建项目自定义属性",
    z.object({
      projectId: z.uuid(),
      name: z.string().trim().min(1),
      type: z.string().min(1),
      options: z.unknown().optional(),
    }),
    async (userId, input) =>
      createPropertyDef(userId, input.projectId, {
        name: input.name,
        type: input.type as never,
        options: input.options,
      }),
  ),
  "project.property.update": define(
    "修改项目自定义属性名称或选项",
    z.object({
      projectId: z.uuid(),
      defId: z.uuid(),
      name: z.string().trim().min(1).optional(),
      options: z.unknown().optional(),
    }),
    async (userId, input) =>
      updatePropertyDef(userId, input.projectId, input.defId, {
        name: input.name,
        options: input.options,
      }),
  ),
  "project.property.delete": define(
    "删除项目自定义属性",
    z.object({ projectId: z.uuid(), defId: z.uuid() }),
    async (userId, input) => {
      await deletePropertyDef(userId, input.projectId, input.defId);
      return { deleted: input.defId };
    },
  ),
  "project.property.reorder": define(
    "重排项目自定义属性顺序",
    z.object({ projectId: z.uuid(), orderedIds: z.array(z.uuid()) }),
    async (userId, input) => {
      await reorderPropertyDefs(userId, input.projectId, input.orderedIds);
      return { reordered: input.orderedIds.length };
    },
  ),
  "task.delete": define(
    "删除任务（级联子任务与依赖）",
    z.object({ taskId: z.uuid() }),
    async (userId, input) => {
      await deleteTask(userId, input.taskId);
      return { deleted: input.taskId };
    },
  ),
  "task.plan.list": define(
    "列出任务上的个人计划段",
    z.object({ taskIds: z.array(z.uuid()).max(200) }),
    async (userId, input) => listMyTaskPlans(userId, input.taskIds),
  ),
  "task.plan.add": define(
    "给任务添加个人计划段",
    z.object({
      taskId: z.uuid(),
      projectId: z.uuid(),
      start: z.iso.date(),
      end: z.iso.date(),
      color: z.string().nullable().optional(),
    }),
    async (userId, input) => {
      await addTaskPlanSegment(
        userId,
        input.taskId,
        input.projectId,
        input.start,
        input.end,
        planColor(input.color) as never,
      );
      return { added: true };
    },
  ),
  "task.plan.color": define(
    "修改任务计划段颜色（null=跟随状态）",
    z.object({
      taskId: z.uuid(),
      projectId: z.uuid(),
      start: z.iso.date(),
      end: z.iso.date(),
      color: z.string().nullable(),
    }),
    async (userId, input) => {
      await setTaskPlanSegmentColor(
        userId,
        input.taskId,
        input.projectId,
        input.start,
        input.end,
        planColor(input.color) as never,
      );
      return { updated: true };
    },
  ),
  "task.plan.remove": define(
    "删除指定任务计划段",
    z.object({
      taskId: z.uuid(),
      projectId: z.uuid(),
      start: z.iso.date(),
      end: z.iso.date(),
    }),
    async (userId, input) => {
      await removeTaskPlanSegment(
        userId,
        input.taskId,
        input.projectId,
        input.start,
        input.end,
      );
      return { removed: true };
    },
  ),
  "task.plan.clear": define(
    "清空任务的个人计划段",
    z.object({ taskId: z.uuid(), projectId: z.uuid() }),
    async (userId, input) => {
      await clearTaskPlan(userId, input.taskId, input.projectId);
      return { cleared: true };
    },
  ),
  "task.comment.list": define(
    "列出任务留言",
    z.object({ taskId: z.uuid() }),
    async (userId, input) => listTaskComments(userId, input.taskId),
  ),
  "task.comment.create": define(
    "在任务下留言",
    z.object({
      taskId: z.uuid(),
      content: z.string().trim().min(1, "留言内容不能为空").max(2000),
      mentions: z.array(z.uuid()).optional(),
    }),
    async (userId, input) =>
      createTaskComment(userId, input.taskId, input.content, input.mentions ?? []),
  ),
  "task.comment.delete": define(
    "删除任务留言",
    z.object({ commentId: z.uuid() }),
    async (userId, input) => {
      await deleteTaskComment(userId, input.commentId);
      return { deleted: input.commentId };
    },
  ),
  "task.attachment.upload": define(
    "上传任务附件（base64）",
    z.object({
      taskId: z.uuid(),
      filename: z.string().trim().min(1).max(200),
      mimeType: z.string().max(200).optional(),
      contentBase64: z.string().min(1),
    }),
    async (userId, input) => {
      const data = decodeBase64(input.contentBase64);
      return uploadAttachment(userId, input.taskId, {
        filename: input.filename,
        mimeType: input.mimeType,
        size: data.length,
        data,
      });
    },
  ),
  "task.label.set": define(
    "全量设置任务标签",
    z.object({ taskId: z.uuid(), labelIds: z.array(z.uuid()) }),
    async (userId, input) => {
      await setTaskLabels(userId, input.taskId, input.labelIds);
      return { taskId: input.taskId, labelIds: input.labelIds };
    },
  ),
  "task.property.set": define(
    "设置任务自定义属性值",
    z.object({ taskId: z.uuid(), values: z.record(z.uuid(), z.unknown()) }),
    async (userId, input) => setTaskProperties(userId, input.taskId, input.values),
  ),
  "library.overview": define("我的全部资源库概览", z.object({}), async (userId) =>
    myLibrariesSummary(userId),
  ),
  "library.browse": define(
    "浏览资源库目录或按关键词过滤",
    z.object({
      ...libraryScopeSchema,
      folderId: z.uuid().nullish(),
      q: z.string().max(100).optional(),
      type: z.enum(LIBRARY_FILE_TYPES).optional(),
      sort: z.enum(["name", "modified", "size", "type"]).optional(),
      dir: z.enum(["asc", "desc"]).optional(),
    }),
    async (userId, input) =>
      browseLibrary(userId, {
        scope: input.scope,
        teamId: input.teamId,
        folderId: input.folderId,
        q: input.q,
        type: input.type,
        sort: input.sort,
        dir: input.dir,
      }),
  ),
  "library.search": define(
    "跨资源库按文件名搜索",
    z.object({
      query: z.string().trim().min(1, "请输入要搜索的关键词"),
      scope: z.enum(["all", "personal", "team"]).optional(),
      teamId: z.uuid().nullish(),
      limit: z.number().int().min(1).max(50).optional(),
    }),
    async (userId, input) =>
      searchLibrary(userId, {
        query: input.query,
        scope: input.scope,
        teamId: input.teamId,
        limit: input.limit,
      }),
  ),
  "library.item.get": define(
    "查看资源库文件详情",
    z.object({ itemId: z.uuid() }),
    async (userId, input) => describeLibraryItem(userId, input.itemId),
  ),
  "library.item.rename": define(
    "重命名资源库文件",
    z.object({ itemId: z.uuid(), filename: z.string().trim().min(1).max(200) }),
    async (userId, input) => {
      await renameLibraryItem(userId, input.itemId, input.filename);
      return { itemId: input.itemId, filename: input.filename };
    },
  ),
  "library.item.move": define(
    "移动资源库文件到文件夹（null=根目录）",
    z.object({ itemId: z.uuid(), folderId: z.uuid().nullable() }),
    async (userId, input) => {
      await moveLibraryItem(userId, input.itemId, input.folderId);
      return { itemId: input.itemId, folderId: input.folderId };
    },
  ),
  "library.item.delete": define(
    "删除资源库文件（历史版本一并删除）",
    z.object({ itemId: z.uuid(), deleteSources: z.boolean().optional() }),
    async (userId, input) => {
      const result = await deleteLibraryItem(userId, input.itemId, {
        deleteSources: input.deleteSources,
      });
      return { deleted: input.itemId, ...result };
    },
  ),
  "library.folder.create": define(
    "新建资源库文件夹",
    z.object({
      ...libraryScopeSchema,
      parentId: z.uuid().nullish(),
      name: z.string().trim().min(1).max(100),
    }),
    async (userId, input) =>
      createLibraryFolder(
        userId,
        libraryRefFromScope(userId, { scope: input.scope, teamId: input.teamId }),
        input.parentId ?? null,
        input.name,
      ),
  ),
  "library.folder.rename": define(
    "重命名资源库文件夹",
    z.object({ folderId: z.uuid(), name: z.string().trim().min(1).max(100) }),
    async (userId, input) => {
      await renameLibraryFolder(userId, input.folderId, input.name);
      return { folderId: input.folderId, name: input.name };
    },
  ),
  "library.folder.delete": define(
    "删除资源库文件夹（keep-files 默认）",
    z.object({
      folderId: z.uuid(),
      mode: z.enum(["delete-all", "keep-files"]).optional(),
    }),
    async (userId, input) =>
      deleteLibraryFolder(userId, input.folderId, input.mode ?? "keep-files"),
  ),
  "library.version.list": define(
    "列出资源库文件版本历史",
    z.object({ itemId: z.uuid() }),
    async (userId, input) => listItemVersionsForAgent(userId, input.itemId),
  ),
  "library.version.delete": define(
    "删除资源库文件历史版本",
    z.object({ itemId: z.uuid(), version: z.number().int().min(1) }),
    async (userId, input) => {
      await deleteLibraryVersion(userId, input.itemId, input.version);
      return { itemId: input.itemId, deletedVersion: input.version };
    },
  ),
  "library.version.restore": define(
    "恢复资源库文件历史版本",
    z.object({ itemId: z.uuid(), version: z.number().int().min(1) }),
    async (userId, input) =>
      restoreLibraryVersion({
        itemId: input.itemId,
        userId,
        version: input.version,
      }),
  ),
  "library.upload": define(
    "上传文件到资源库（base64）",
    z.object({
      ...libraryScopeSchema,
      folderId: z.uuid().nullable().optional(),
      filename: z.string().trim().min(1).max(200),
      mimeType: z.string().max(200).nullish(),
      contentBase64: z.string().min(1),
    }),
    async (userId, input) => {
      const data = decodeBase64(input.contentBase64);
      return uploadToLibrary(
        userId,
        libraryRefFromScope(userId, { scope: input.scope, teamId: input.teamId }),
        {
          folderId: input.folderId,
          filename: input.filename,
          mimeType: input.mimeType ?? null,
          stream: toStream(data),
        },
      );
    },
  ),
  "library.read": define(
    "读取资源库文件正文（文本/Word/Excel 抽取）",
    z.object({ itemId: z.uuid(), version: z.number().int().min(1).optional() }),
    async (userId, input) => readLibraryFileText(userId, input.itemId, input.version),
  ),
  "library.copy": define(
    "复制资源库文件到另一个库或文件夹",
    z.object({
      itemId: z.uuid(),
      ...libraryScopeSchema,
      folderId: z.uuid().nullish(),
      filename: z.string().trim().min(1).max(200).optional(),
    }),
    async (userId, input) =>
      copyLibraryItem(userId, {
        itemId: input.itemId,
        scope: input.scope,
        teamId: input.teamId,
        folderId: input.folderId,
        filename: input.filename,
      }),
  ),
  "message.conversations": define("列出私信与群聊会话", z.object({}), async (userId) => {
    const [dms, groups] = await Promise.all([
      listConversations(userId),
      listGroupConversations(userId),
    ]);
    const rows = [
      ...dms.map((c) => ({ kind: "dm" as const, ...c })),
      ...groups,
    ];
    const withLast = rows
      .filter((c) => c.lastAt !== null)
      .sort((a, b) => (b.lastAt! > a.lastAt! ? 1 : -1));
    const silent = rows.filter((c) => c.lastAt === null);
    return [...withLast, ...silent];
  }),
  "message.unread": define("统计各类未读数", z.object({}), async (userId) => {
    const [dm, group, invites, system] = await Promise.all([
      countUnread(userId),
      countGroupUnread(userId),
      countPendingGroupInvites(userId),
      countUnreadSystemMessages(userId),
    ]);
    return { dm, group, invites, system, total: dm + group + invites + system };
  }),
  "message.dm.open": define(
    "打开私信会话并标记已读",
    z.object({ peerId: z.uuid() }),
    async (userId, input) => listMessages(userId, input.peerId),
  ),
  "message.group.open": define(
    "打开群聊会话",
    z.object({ groupId: z.uuid() }),
    async (userId, input) => openGroupConversation(userId, input.groupId),
  ),
  "message.invites.list": define("列出我的群聊邀请", z.object({}), async (userId) =>
    listMyGroupInvites(userId),
  ),
  "message.invite.respond": define(
    "接受或拒绝群聊邀请",
    z.object({ inviteId: z.uuid(), accept: z.boolean() }),
    async (userId, input) => respondToGroupInvite(userId, input.inviteId, input.accept),
  ),
  "message.group.leave": define(
    "退出群聊",
    z.object({ groupId: z.uuid() }),
    async (userId, input) => {
      await leaveGroup(userId, input.groupId);
      return { left: input.groupId };
    },
  ),
  "message.group.kick": define(
    "移出群成员",
    z.object({ groupId: z.uuid(), userId: z.uuid() }),
    async (userId, input) => {
      await kickMember(userId, input.groupId, input.userId);
      return { kicked: input.userId };
    },
  ),
  "message.group.dissolve": define(
    "解散群聊",
    z.object({ groupId: z.uuid() }),
    async (userId, input) => {
      await dissolveGroup(userId, input.groupId);
      return { dissolved: input.groupId };
    },
  ),
  "message.system.list": define(
    "列出系统消息",
    z.object({ limit: z.number().int().min(1).max(100).optional() }),
    async (userId, input) => listMySystemMessages(userId, input.limit ?? 30),
  ),
  "message.system.read": define("标记系统消息全部已读", z.object({}), async (userId) => {
    await markSystemMessagesRead(userId);
    return { read: true };
  }),
  "approval.pending": define(
    "列出待我处理的审批",
    z.object({ limit: z.number().int().min(1).max(100).optional() }),
    async (userId, input) => listPendingApprovalsForApprover(userId, input.limit ?? 20),
  ),
  "approval.history": define(
    "列出我的审批历史",
    z.object({ limit: z.number().int().min(1).max(200).optional() }),
    async (userId, input) => listMyApprovalHistory(userId, input.limit ?? 50),
  ),
  "approval.get": define(
    "查看审批详情",
    z.object({ approvalId: z.uuid() }),
    async (userId, input) => getApprovalDetail(userId, input.approvalId),
  ),
  "approval.decide": define(
    "通过或拒绝审批",
    z.object({
      approvalId: z.uuid(),
      decision: z.enum(["approved", "rejected"]),
      note: z.string().max(2000).optional(),
    }),
    async (userId, input) => {
      await decideApproval(userId, input.approvalId, input.decision, input.note);
      return { approvalId: input.approvalId, decision: input.decision };
    },
  ),
  "me.get": define("查看我的账号资料", z.object({}), async (userId) => {
    const [row] = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        identity: users.identity,
        timezone: users.timezone,
        aiHistoryLimit: users.aiHistoryLimit,
        feishuOpenId: users.feishuOpenId,
        feishuName: users.feishuName,
        avatarUpdatedAt: users.avatarUpdatedAt,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.id, userId));
    if (!row) throw new AppError("用户不存在");
    const { feishuOpenId, avatarUpdatedAt, ...rest } = row;
    return {
      ...rest,
      avatarUrl: userAvatarUrl(row.id, avatarUpdatedAt),
      feishuBound: Boolean(feishuOpenId),
    };
  }),
  "me.update": define(
    "修改我的用户名与身份",
    z.object({
      name: z.string().trim().min(1).max(50).optional(),
      identity: z.enum(["teacher", "student"]).nullable().optional(),
    }),
    async (userId, input) => {
      const [current] = await db
        .select({ name: users.name, identity: users.identity })
        .from(users)
        .where(eq(users.id, userId));
      if (!current) throw new AppError("用户不存在");
      return updateUserProfile(userId, {
        name: input.name ?? current.name,
        identity: input.identity === undefined ? current.identity : input.identity,
      });
    },
  ),
  "me.timezone": define(
    "修改我的时区偏好",
    z.object({ timezone: z.string().min(1) }),
    async (userId, input) => ({ timezone: await updateUserTimeZone(userId, input.timezone) }),
  ),
  "me.password": define(
    "修改我的登录密码（需验证当前密码）",
    z.object({
      currentPassword: z.string().min(1),
      newPassword: z.string().min(8, "新密码至少 8 位"),
    }),
    async (userId, input) => {
      await updateUserPassword(userId, {
        currentPassword: input.currentPassword,
        newPassword: input.newPassword,
        requireCurrent: true,
      });
      return { updated: true };
    },
  ),
  "me.context.list": define("列出我的个人上下文", z.object({}), async (userId) =>
    listMyPersonalContext(userId),
  ),
  "me.context.create": define(
    "新增个人上下文（批量）",
    z.object({
      entries: z
        .array(
          z.object({
            content: z.string().trim().min(1).max(1000),
            visibility: z.enum(["shared", "private"]).optional(),
          }),
        )
        .min(1)
        .max(50),
    }),
    async (userId, input) => {
      const count = await createPersonalContext(userId, input.entries);
      return { created: count };
    },
  ),
  "me.context.visibility": define(
    "修改个人上下文可见性",
    z.object({ id: z.uuid(), visibility: z.enum(["shared", "private"]) }),
    async (userId, input) => {
      await setPersonalContextVisibility(userId, input.id, input.visibility);
      return { updated: input.id };
    },
  ),
  "me.context.delete": define(
    "删除个人上下文",
    z.object({ id: z.uuid() }),
    async (userId, input) => {
      await deletePersonalContext(userId, input.id);
      return { deleted: input.id };
    },
  ),
  "me.history.get": define("查看助手历史条数偏好", z.object({}), async (userId) => {
    const [row] = await db
      .select({ aiHistoryLimit: users.aiHistoryLimit })
      .from(users)
      .where(eq(users.id, userId));
    return {
      limit: row?.aiHistoryLimit ?? 10,
      min: AI_HISTORY_LIMIT_MIN,
      max: AI_HISTORY_LIMIT_MAX,
    };
  }),
  "me.history.set": define(
    "修改助手历史条数偏好",
    z.object({
      limit: z.number().int().min(AI_HISTORY_LIMIT_MIN).max(AI_HISTORY_LIMIT_MAX),
    }),
    async (userId, input) => ({ limit: await setAiHistoryLimit(userId, input.limit) }),
  ),
  "me.history.reset": define("清空我的助手聊天记录", z.object({}), async (userId) => {
    const deleted = await deleteAllPersonalConversations(userId);
    return { deleted };
  }),
  "me.dashboardLayout.get": define("查看我的工作台布局", z.object({}), async (userId) =>
    getDashboardLayout(userId),
  ),
  "me.dashboardLayout.set": define(
    "保存我的工作台布局",
    z.object({ doc: z.unknown() }),
    async (userId, input) => saveDashboardLayout(userId, input.doc as DashboardLayoutDoc),
  ),
  "me.railLayout.get": define("查看我的常驻栏布局", z.object({}), async (userId) =>
    getRailLayout(userId),
  ),
  "me.railLayout.set": define(
    "保存我的常驻栏布局",
    z.object({ doc: z.unknown() }),
    async (userId, input) => saveRailLayout(userId, input.doc as DashboardLayoutDoc),
  ),
  "me.railCollapsed.get": define("查看常驻栏是否收起", z.object({}), async (userId) => ({
    collapsed: await getRailCollapsed(userId),
  })),
  "me.railCollapsed.set": define(
    "设置常驻栏收起状态",
    z.object({ collapsed: z.boolean() }),
    async (userId, input) => {
      await saveRailCollapsed(userId, input.collapsed);
      return { collapsed: input.collapsed };
    },
  ),
} satisfies Record<string, PlatformActionDef>;

export type PlatformActionName = keyof typeof PLATFORM_ACTIONS;

export function listPlatformActions() {
  return Object.entries(PLATFORM_ACTIONS).map(([name, def]) => ({
    action: name,
    description: def.description,
  }));
}

export async function runPlatformAction(
  userId: string,
  action: string,
  input: unknown,
): Promise<unknown> {
  const def = PLATFORM_ACTIONS[action as PlatformActionName] as PlatformActionDef | undefined;
  if (!def) throw new AppError(`未知操作：${action}`);
  const parsed = def.input.safeParse(input ?? {});
  if (!parsed.success) {
    throw new AppError(parsed.error.issues[0]?.message ?? "参数无效");
  }
  return def.run(userId, parsed.data);
}
