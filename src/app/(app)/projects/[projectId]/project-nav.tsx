import Link from "next/link";
import type { ReactNode } from "react";

type NavKey =
  | "timeline"
  | "burndown"
  | "contributors"
  | "graph"
  | "flow"
  | "library";

const ICONS: Record<NavKey, ReactNode> = {
  timeline: (
    <>
      <circle cx="3" cy="8" r="1.5" />
      <circle cx="8" cy="8" r="1.5" />
      <circle cx="13" cy="8" r="1.5" />
      <path d="M4.5 8h2M9.5 8h2" />
    </>
  ),
  burndown: (
    <>
      <path d="M2 3.5h12M2 12.5h12" />
      <path d="M3 4.5v3M6 4.5v1M9.5 4.5v6.5M13 4.5v2" />
    </>
  ),
  contributors: (
    <>
      <circle cx="5.5" cy="5" r="2.2" />
      <circle cx="11" cy="6.5" r="1.7" />
      <path d="M2 13c.4-2.2 1.8-3.4 3.5-3.4S8.6 10.8 9 13M10 12.6c.3-1.5 1.2-2.4 2.5-2.4 1 0 1.9.6 2.4 1.8" />
    </>
  ),
  graph: (
    <>
      <circle cx="4" cy="4" r="2" />
      <circle cx="12" cy="8" r="2" />
      <circle cx="4" cy="12" r="2" />
      <path d="M5.7 4.8 10.3 7.2M10.3 8.8 5.7 11.2" />
    </>
  ),
  flow: (
    <>
      <rect x="1.5" y="2.5" width="4.5" height="3.5" rx="1" />
      <rect x="10" y="6.2" width="4.5" height="3.5" rx="1" />
      <rect x="1.5" y="10" width="4.5" height="3.5" rx="1" />
      <path d="M6 4.2h2.2v3.8H10M6 11.8h2.2V7.9H10" />
    </>
  ),
  library: (
    <path d="M1.5 4.2A1.2 1.2 0 0 1 2.7 3h3.1l1.2 1.4h6.3a1.2 1.2 0 0 1 1.2 1.2v7.2a1.2 1.2 0 0 1-1.2 1.2H2.7a1.2 1.2 0 0 1-1.2-1.2Z" />
  ),
};

const ITEMS: { key: NavKey; label: string; href: (projectId: string, teamId: string) => string }[] = [
  { key: "timeline", label: "时间线", href: (p) => `/projects/${p}/timeline` },
  { key: "burndown", label: "燃尽图", href: (p) => `/projects/${p}/burndown` },
  { key: "contributors", label: "贡献度", href: (p) => `/projects/${p}/contributors` },
  { key: "graph", label: "关系图", href: (p) => `/projects/${p}/graph` },
  { key: "flow", label: "流程图", href: (p) => `/projects/${p}/flow` },
  {
    key: "library",
    label: "团队资源库",
    href: (p, t) => `/teams/${t}/library?fromProject=${p}`,
  },
];

export function ProjectNav({
  projectId,
  teamId,
  active,
}: {
  projectId: string;
  teamId: string;
  active?: NavKey;
}) {
  return (
    <nav className="proj-subnav" aria-label="项目视图" data-tutorial="project-subnav">
      {ITEMS.map((item) => (
        <Link
          key={item.key}
          href={item.href(projectId, teamId)}
          aria-current={active === item.key ? "page" : undefined}
          className={`ac-btn-ghost proj-nav-link whitespace-nowrap ${
            active === item.key ? "is-active" : ""
          }`}
        >
          <svg
            viewBox="0 0 16 16"
            className="h-4 w-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            {ICONS[item.key]}
          </svg>
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

/** 项目内页统一抬头：返回键 + 标题 + 右侧同一套视图导航 */
export function ProjectPageHeader({
  projectId,
  teamId,
  title,
  subtitle,
  back = false,
  active,
}: {
  projectId: string;
  teamId: string;
  title: string;
  subtitle?: string;
  back?: boolean;
  active?: NavKey;
}) {
  return (
    <header className="proj-page-head" data-tutorial="project-header">
      <div className="proj-page-head-main">
        {back && (
          <Link href={`/projects/${projectId}`} className="back-link">
            ← 返回项目
          </Link>
        )}
        <h1 className="font-display text-2xl font-semibold text-ink">{title}</h1>
        {subtitle && <p className="text-sm text-ink-soft">{subtitle}</p>}
      </div>
      <ProjectNav projectId={projectId} teamId={teamId} active={active} />
    </header>
  );
}
