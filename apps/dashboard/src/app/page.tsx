import Link from "next/link";
import { CreateProjectForm } from "@/components/create-project-form";
import { EmptyState, ErrorState } from "@/components/error-state";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api";
import { formatAgo } from "@/lib/format";
import { load } from "@/lib/load";

export const dynamic = "force-dynamic";

export default async function ProjectsPage() {
  const projects = await load(api.listProjects);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Projects</h1>
        <p className="mt-1 text-sm text-muted">
          Each app that calls a model through the gateway uses its own project key.
        </p>
      </div>
      {!projects.ok ? (
        <ErrorState title="Can't load projects" message={projects.message} />
      ) : projects.data.length === 0 ? (
        <EmptyState title="No projects yet">
          Create one below, then point your app's OpenAI base URL at the gateway with the project's
          key.
        </EmptyState>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {projects.data.map((project) => (
            <Link
              key={project.id}
              href={`/projects/${project.id}`}
              className="group rounded-xl border border-line bg-panel p-4 transition-colors hover:border-call/50"
            >
              <p className="font-medium text-ink group-hover:text-call">{project.name}</p>
              <p className="mt-2 font-mono text-[11px] text-faint">
                {project.id} · key {project.keyPrefix}…
              </p>
              <p className="mt-1 text-xs text-muted">Created {formatAgo(project.createdAt)}</p>
            </Link>
          ))}
        </div>
      )}
      <Card>
        <CardHeader>
          <CardTitle>New project</CardTitle>
        </CardHeader>
        <CardContent>
          <CreateProjectForm />
        </CardContent>
      </Card>
    </div>
  );
}
