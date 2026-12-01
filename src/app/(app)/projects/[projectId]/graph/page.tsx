import Link from "next/link";
import { z } from "zod";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { ProjectPageHeader } from "../project-nav";
import { getProjectForUser, listProjectMilestones } from "@/lib/project";
import { listProjectDependencies, listProjectTasks } from "@/lib/task";
import { parseDay } from "@/lib/gantt";
import { todayIn } from "@/lib/time";
import { resolveUserTimeZone } from "@/lib/time-pref";
import { RelationshipGraph } from "./relationship-graph";

export default async function RelationshipGraphPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const session = await auth();
  if (!session?.user) redirect("/login");
  if (!z.uuid().safeParse(projectId).success) notFound();

  const access = await getProjectForUser(session.user.id, projectId);
  if (!access) notFound();

  const [tasks, milestones, dependencies] = await Promise.all([
    listProjectTasks(session.user.id, projectId),
    listProjectMilestones(session.user.id, projectId),
    listProjectDependencies(session.user.id, projectId),
  ]);

  const tz = await resolveUserTimeZone(session.user.id);
  const todayMs = parseDay(todayIn(tz))!;

  return (
    <main className="mx-auto max-w-5xl space-y-6 py-5 sm:py-8">
      <ProjectPageHeader
        projectId={projectId}
        teamId={access.project.teamId}
        title={`${access.project.name} · 关系图`}
        subtitle="按父子层级排列任务，横条为起止日期，箭头为任务依赖。点击任务查看详情。"
        back
        active="graph"
      />

      <RelationshipGraph
        projectId={projectId}
        todayMs={todayMs}
        projectStartDate={access.project.startDate}
        projectEndDate={access.project.endDate}
        tasks={tasks.map((t) => ({
          id: t.id,
          title: t.title,
          status: t.status,
          startDate: t.startDate,
          dueDate: t.dueDate,
          parentTaskId: t.parentTaskId,
          sortOrder: t.sortOrder,
        }))}
        milestones={milestones.map((m) => ({
          id: m.id,
          title: m.title,
          targetDate: m.targetDate,
        }))}
        dependencies={dependencies}
      />
    </main>
  );
}
