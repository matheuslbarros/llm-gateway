import Link from "next/link";
import { notFound } from "next/navigation";
import { CallView } from "@/components/call-view";
import { ErrorState } from "@/components/error-state";
import { Card } from "@/components/ui/card";
import { api } from "@/lib/api";
import { load } from "@/lib/load";

export const dynamic = "force-dynamic";

export default async function CallPage({ params }: { params: Promise<{ callId: string }> }) {
  const { callId } = await params;
  const call = await load(() => api.getCall(callId));
  if (!call.ok && call.status === 404) notFound();
  if (!call.ok) return <ErrorState title="Can't load this call" message={call.message} />;
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <p className="text-xs text-faint">
        <Link href={`/sessions/${call.data.sessionId}?step=${callId}`} className="hover:text-ink">
          Back to its session
        </Link>
      </p>
      <Card className="p-5">
        <CallView call={call.data} />
      </Card>
    </div>
  );
}
