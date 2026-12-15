import { ErrorState } from "@/components/error-state";
import { ProjectHeader } from "@/components/project-header";
import { SettingsForm } from "@/components/settings-form";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api";
import { load } from "@/lib/load";

export const dynamic = "force-dynamic";

export default async function SettingsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const settings = await load(() => api.getSettings(projectId));
  return (
    <div className="space-y-5">
      <ProjectHeader projectId={projectId} current="settings" />
      {!settings.ok ? (
        <ErrorState title="Can't load settings" message={settings.message} />
      ) : (
        <Card className="max-w-3xl">
          <CardHeader>
            <CardTitle>When something counts as an issue</CardTitle>
          </CardHeader>
          <CardContent>
            <SettingsForm projectId={projectId} settings={settings.data} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
