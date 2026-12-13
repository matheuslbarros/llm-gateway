export function ErrorState({ title, message }: { title: string; message: string }) {
  return (
    <div className="rounded-xl border border-bad/30 bg-bad/5 px-5 py-4">
      <p className="text-sm font-medium text-bad">{title}</p>
      <p className="mt-1 text-sm text-muted">{message}</p>
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-line px-5 py-10 text-center">
      <p className="text-sm font-medium text-ink">{title}</p>
      {children ? <div className="mx-auto mt-2 max-w-lg text-sm text-muted">{children}</div> : null}
    </div>
  );
}
