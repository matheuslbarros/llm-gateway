import Link from "next/link";
import { type ProjectTab, ProjectTabs } from "@/components/page-nav";
import { api } from "@/lib/api";
import { load } from "@/lib/load";

/** The project's name with its tabs, for the project's screens. */
export async function ProjectHeader({
  projectId,
  current,
}: {
  projectId: string;
  current: ProjectTab;
}) {
  const projects = await load(api.listProjects);
  const project = projects.ok ? projects.data.find((p) => p.id === projectId) : undefined;
  return (
    <div className="space-y-3">
      <div>
        <p className="text-xs text-faint">
          <Link href="/" className="hover:text-ink">
            Projects
          </Link>{" "}
          /
        </p>
        <h1 className="text-xl font-semibold tracking-tight">{project?.name ?? projectId}</h1>
      </div>
      <ProjectTabs projectId={projectId} current={current} />
    </div>
  );
}
