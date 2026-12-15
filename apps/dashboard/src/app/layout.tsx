import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { api } from "@/lib/api";
import { load } from "@/lib/load";
import "./globals.css";

export const metadata: Metadata = {
  title: "LLM Gateway",
  description: "Every LLM call your apps make, grouped into sessions you can read.",
};

/** The Alerts link, with how many are unread. A gateway that doesn't answer just shows none. */
async function AlertsLink() {
  const alerts = await load(() => api.listAlerts({ unreadOnly: true }));
  const unread = alerts.ok ? alerts.data.unread : 0;
  return (
    <Link href="/alerts" className="flex items-center gap-1.5 text-muted hover:text-ink">
      Alerts
      {unread > 0 ? (
        <span className="rounded-full bg-bad/15 px-1.5 py-0.5 font-mono text-[10px] leading-none text-bad">
          {unread > 99 ? "99+" : unread}
          <span className="sr-only"> unread</span>
        </span>
      ) : null}
    </Link>
  );
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen">
        <header className="sticky top-0 z-20 border-b border-line bg-canvas/85 backdrop-blur">
          <nav className="mx-auto flex h-12 max-w-[1500px] items-center gap-6 px-5 text-sm">
            <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
              <span className="grid size-5 place-items-center rounded bg-call/20 text-[10px] text-call">
                ◆
              </span>
              LLM Gateway
            </Link>
            <Link href="/" className="text-muted hover:text-ink">
              Projects
            </Link>
            <Link href="/providers" className="text-muted hover:text-ink">
              Providers
            </Link>
            <Link href="/prices" className="text-muted hover:text-ink">
              Prices
            </Link>
            <AlertsLink />
            <span className="ml-auto text-xs text-faint">Study project · runs on your machine</span>
          </nav>
        </header>
        <main className="mx-auto max-w-[1500px] px-5 py-6">{children}</main>
      </body>
    </html>
  );
}
