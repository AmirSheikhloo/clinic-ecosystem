import { Suspense } from "react";
import { AccessView } from "@/features/access/AccessView";
import { PageSkeleton } from "@/components/ui/PageSkeleton";

export default function AccessPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <AccessView />
    </Suspense>
  );
}
