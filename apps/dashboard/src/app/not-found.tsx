import Link from "next/link";
import { EmptyState } from "@/components/error-state";

export default function NotFound() {
  return (
    <EmptyState title="Nothing here">
      <Link href="/" className="text-call hover:underline">
        Back to projects
      </Link>
    </EmptyState>
  );
}
