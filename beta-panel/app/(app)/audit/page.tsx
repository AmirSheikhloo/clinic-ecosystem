import { Suspense } from "react";
import { AuditView } from "@/features/audit/AuditView";
import { PageSkeleton } from "@/components/ui/PageSkeleton";

export default function AuditPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <AuditView />
    </Suspense>
  );
}
