import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { teamMembers, teams } from "@/db/schema";
import { createTeam } from "./team";
import { createMilestone, createProject } from "./project";
import { createTask, setTaskSuccessors, updateTask } from "./task";
import { createLabel, setTaskLabels } from "./label";
import { uploadAttachment } from "./attachment";
import { createProjectComment, createTaskComment } from "./comment";
import { DEFAULT_TIMEZONE, todayIn } from "./time";

const SAMPLE_TEAM_NAME = "示例团队 · 新手体验";

function addDays(base: string, days: number): string {
  const d = new Date(`${base}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * 给新注册账号准备一份可上手的示例内容：
 * 1 个示例团队 + 2 个示例项目（含里程碑、标签、任务/子任务、依赖、留言、附件与完成记录）。
 *
 * 只在账号创建时调用一次；若该账号已有示例团队则直接跳过（幂等）。
 * 不修改任何表结构或既有业务字段，全部复用现有领域服务写入。
 */
export async function seedOnboardingSampleContent(userId: string): Promise<void> {
  const [existing] = await db
    .select({ id: teams.id })
    .from(teamMembers)
    .innerJoin(teams, eq(teamMembers.teamId, teams.id))
    .where(and(eq(teamMembers.userId, userId), eq(teams.name, SAMPLE_TEAM_NAME)))
    .limit(1);
  if (existing) return;

  const today = todayIn(DEFAULT_TIMEZONE, new Date());

  // 示例团队：创建者是 admin，才能继续创建项目、里程碑、标签等
  const team = await createTeam(userId, SAMPLE_TEAM_NAME);

  const [docLabel, designLabel, activityLabel, studyLabel] = await Promise.all([
    createLabel(userId, team.id, { name: "文档", color: "blue" }),
    createLabel(userId, team.id, { name: "设计", color: "amber" }),
    createLabel(userId, team.id, { name: "活动", color: "green" }),
    createLabel(userId, team.id, { name: "学习", color: "violet" }),
  ]);

  // ---------------------------------------------------------------- 示例项目二
  // 先建较简单的项目，后建的「校园活动策划」会在「所有项目」里排到第一张卡片。
  const readingProject = await createProject(userId, team.id, {
    name: "示例项目二：读书分享会",
    description:
      "第二个示例项目，用来体验项目卡片、里程碑、任务分配与资源库。所有内容都可以自由修改或删除。",
    startDate: addDays(today, -4),
    endDate: addDays(today, 14),
  });
  const readingMilestone = await createMilestone(userId, readingProject.id, {
    title: "筹备完成",
    targetDate: addDays(today, 7),
  });

  const pickBookTask = await createTask(userId, readingProject.id, {
    title: "确定分享书目",
    description: "收集大家想读的书，投票选出本期分享书目。",
    assigneeId: userId,
    startDate: addDays(today, -4),
    dueDate: addDays(today, -2),
    milestoneId: readingMilestone.id,
    priority: "medium",
    requireApproval: false,
  });
  await updateTask(userId, pickBookTask.id, {
    status: "done",
    completionNote: "已选定《原子习惯》作为本期分享书目，并整理了推荐理由。",
  });
  await setTaskLabels(userId, pickBookTask.id, [studyLabel.id]);

  const outlineTask = await createTask(userId, readingProject.id, {
    title: "制作分享提纲",
    description: "整理分享会流程、重点章节与讨论问题，可直接打开附件在线编辑。",
    assigneeId: userId,
    startDate: today,
    dueDate: addDays(today, 4),
    milestoneId: readingMilestone.id,
    priority: "high",
    requireApproval: false,
  });
  await setTaskLabels(userId, outlineTask.id, [studyLabel.id, docLabel.id]);
  await uploadAttachment(userId, outlineTask.id, {
    filename: "分享会流程.md",
    mimeType: "text/markdown",
    data: Buffer.from(
      [
        "# 读书分享会流程",
        "",
        "1. 主持人开场（5 分钟）",
        "2. 领读人分享《原子习惯》核心观点（20 分钟）",
        "3. 分组讨论：如何把习惯拆成小步骤（15 分钟）",
        "4. 自由交流与合影（10 分钟）",
        "",
        "> 这是一份示例附件：点击可预览，也可以直接在线编辑并保存新版本。",
      ].join("\n"),
      "utf8",
    ),
  });

  await createTask(userId, readingProject.id, {
    title: "邀请分享嘉宾",
    description: "联系一位老师或高年级同学担任领读嘉宾。",
    assigneeId: userId,
    startDate: addDays(today, 1),
    dueDate: addDays(today, 6),
    milestoneId: readingMilestone.id,
    priority: "medium",
    requireApproval: false,
  });

  const bookRoomTask = await createTask(userId, readingProject.id, {
    title: "预定活动教室",
    description: "预定一间可容纳 30 人的教室，并确认投影设备可用。",
    assigneeId: userId,
    startDate: addDays(today, -1),
    dueDate: addDays(today, 2),
    priority: "low",
    requireApproval: false,
  });
  await setTaskLabels(userId, bookRoomTask.id, [activityLabel.id]);

  // ---------------------------------------------------------------- 示例项目一（最完整）
  const eventProject = await createProject(userId, team.id, {
    name: "示例项目一：校园活动策划",
    description:
      "带你体验看板拖拽、任务详情、子任务、附件在线编辑、留言、资源库与 AI 助手的示例项目。所有内容都可以放心修改或删除。",
    startDate: addDays(today, -2),
    endDate: addDays(today, 21),
  });
  const [needMilestone, promoMilestone, eventMilestone] = await Promise.all([
    createMilestone(userId, eventProject.id, {
      title: "需求确认",
      targetDate: addDays(today, 3),
    }),
    createMilestone(userId, eventProject.id, {
      title: "宣传启动",
      targetDate: addDays(today, 10),
    }),
    createMilestone(userId, eventProject.id, {
      title: "活动举办",
      targetDate: addDays(today, 18),
    }),
  ]);

  // 第一个创建的任务：看板「待办」列首张卡片，也是教程自动进入任务详情的那一条
  const writingTask = await createTask(userId, eventProject.id, {
    title: "撰写活动策划书",
    description:
      "整理活动目标、流程、预算与人员分工；可以直接在线编辑附件模板，也可以继续添加子任务跟进。",
    assigneeId: userId,
    startDate: today,
    dueDate: addDays(today, 4),
    milestoneId: needMilestone.id,
    priority: "high",
    requireApproval: false,
  });
  await setTaskLabels(userId, writingTask.id, [docLabel.id, activityLabel.id]);
  await uploadAttachment(userId, writingTask.id, {
    filename: "活动策划书模板.md",
    mimeType: "text/markdown",
    data: Buffer.from(
      [
        "# 校园活动策划书（示例模板）",
        "",
        "## 一、活动目标",
        "让更多同学了解并参与本次校园活动。",
        "",
        "## 二、活动流程",
        "- 签到与破冰",
        "- 主题分享",
        "- 互动体验",
        "- 总结与合影",
        "",
        "## 三、人员分工",
        "| 角色 | 负责人 | 职责 |",
        "| --- | --- | --- |",
        "| 统筹 | 我 | 进度与协调 |",
        "| 宣传 | 待定 | 海报与推文 |",
        "| 后勤 | 待定 | 场地与物资 |",
        "",
        "> 示例附件：点击文件可预览，支持在线编辑并自动保存历史版本。",
      ].join("\n"),
      "utf8",
    ),
  });
  await uploadAttachment(userId, writingTask.id, {
    filename: "活动预算表.csv",
    mimeType: "text/csv",
    data: Buffer.from(
      ["项目,预算(元),备注", "宣传物料,200,海报与横幅", "场地布置,150,气球与桌牌", "饮用水,80,按 50 人计"].join(
        "\n",
      ),
      "utf8",
    ),
  });
  await createTaskComment(
    userId,
    writingTask.id,
    "这是示例任务留言：可以在这里同步进度或提问；输入 @ 可以提醒团队成员。",
  );

  const surveyTask = await createTask(userId, eventProject.id, {
    title: "调研同学需求",
    description: "通过问卷了解同学感兴趣的活动形式与时间安排。",
    assigneeId: userId,
    startDate: addDays(today, -2),
    dueDate: addDays(today, -1),
    milestoneId: needMilestone.id,
    priority: "high",
    requireApproval: false,
  });
  await updateTask(userId, surveyTask.id, { status: "doing" });
  await setTaskLabels(userId, surveyTask.id, [activityLabel.id]);

  const posterTask = await createTask(userId, eventProject.id, {
    title: "设计宣传海报",
    description: "根据策划书确定主视觉与文案，输出适合公众号与线下张贴的海报。",
    assigneeId: userId,
    startDate: addDays(today, 2),
    dueDate: addDays(today, 9),
    milestoneId: promoMilestone.id,
    priority: "medium",
    requireApproval: false,
  });
  await setTaskLabels(userId, posterTask.id, [designLabel.id]);
  await uploadAttachment(userId, posterTask.id, {
    filename: "海报需求说明.txt",
    mimeType: "text/plain",
    data: Buffer.from(
      [
        "海报需求说明（示例附件）",
        "尺寸：1080 × 1440 像素",
        "风格：清爽、明亮、有校园感",
        "必备信息：活动名称、时间、地点、报名方式",
        "交付格式：PNG + 可编辑源文件",
      ].join("\n"),
      "utf8",
    ),
  });

  const venueTask = await createTask(userId, eventProject.id, {
    title: "确认场地与物资",
    description: "预约活动场地并核对桌椅、投影、插线板等物资。",
    assigneeId: userId,
    startDate: addDays(today, -2),
    dueDate: addDays(today, 1),
    milestoneId: needMilestone.id,
    priority: "medium",
    requireApproval: false,
  });
  await updateTask(userId, venueTask.id, {
    status: "done",
    completionNote: "已预约学生活动中心 201，物资清单见任务附件。",
  });
  await setTaskLabels(userId, venueTask.id, [activityLabel.id]);
  await uploadAttachment(userId, venueTask.id, {
    filename: "物资清单.txt",
    mimeType: "text/plain",
    data: Buffer.from(
      [
        "活动物资清单（示例附件）",
        "- 投影仪转接线 ×1",
        "- 桌牌 ×4",
        "- 气球与横幅（宣传物料）",
        "- 矿泉水 ×2 箱",
        "- 签到表与签字笔",
      ].join("\n"),
      "utf8",
    ),
  });

  const promoTask = await createTask(userId, eventProject.id, {
    title: "发布活动推文",
    description: "在海报完成后撰写并发布公众号推文，同步开放报名。",
    assigneeId: userId,
    startDate: addDays(today, 6),
    dueDate: addDays(today, 12),
    milestoneId: promoMilestone.id,
    priority: "low",
    requireApproval: false,
  });
  await setTaskLabels(userId, promoTask.id, [designLabel.id, docLabel.id]);

  const reviewTask = await createTask(userId, eventProject.id, {
    title: "活动复盘",
    description: "整理参与人数、现场照片与反馈，输出复盘总结。",
    assigneeId: userId,
    startDate: addDays(today, 12),
    dueDate: addDays(today, 20),
    milestoneId: eventMilestone.id,
    priority: "low",
    requireApproval: false,
  });
  await setTaskLabels(userId, reviewTask.id, [activityLabel.id, docLabel.id]);

  // 子任务：让任务详情的「子任务」区域有可勾选的示例
  const subtaskA = await createTask(userId, eventProject.id, {
    title: "收集往期活动资料",
    startDate: today,
    dueDate: addDays(today, 1),
    parentTaskId: writingTask.id,
    assigneeId: userId,
    priority: "medium",
    requireApproval: false,
  });
  await updateTask(userId, subtaskA.id, { status: "done" });

  await createTask(userId, eventProject.id, {
    title: "确定活动流程与预算",
    startDate: today,
    dueDate: addDays(today, 3),
    parentTaskId: writingTask.id,
    assigneeId: userId,
    priority: "high",
    requireApproval: false,
  });

  // 任务依赖：策划书 → 海报 → 推文（供关系图 / 流程图展示）
  await setTaskSuccessors(userId, writingTask.id, [posterTask.id]);
  await setTaskSuccessors(userId, posterTask.id, [promoTask.id]);

  await createProjectComment(
    userId,
    eventProject.id,
    "这是项目留言板示例：项目整体进展、会议纪要或需要大家确认的事项都可以贴在这里。",
  );
}
