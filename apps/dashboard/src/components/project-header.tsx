import Link from "next/link";
import { LiveUpdates } from "@/components/live-updates";
import { type ProjectTab, ProjectTabs } from "@/components/page-nav";
import { api } from "@/lib/api";
import { load } from "@/lib/load";

/** The project's name with its tabs, for the project's screens. */
export async function ProjectHeader({
  projectId,
  current,
  live = false,
}: {
  projectId: string;
  current: ProjectTab;
  /** Shows the live switch, for screens whose data changes as calls come in. */
  live?: boolean;
}) {
  const projects = await load(api.listProjects);
  const project = projects.ok ? projects.data.find((p) => p.id === projectId) : undefined;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs text-faint">
            <Link href="/" className="hover:text-ink">
              Projects
            </Link>{" "}
            /
          </p>
          <h1 className="text-xl font-semibold tracking-tight">{project?.name ?? projectId}</h1>
        </div>
        {live && <LiveUpdates projectId={projectId} />}
      </div>
      <ProjectTabs projectId={projectId} current={current} />
    </div>
  );
}
