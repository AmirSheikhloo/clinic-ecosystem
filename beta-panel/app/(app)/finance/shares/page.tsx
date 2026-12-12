import { Suspense } from "react";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { PractitionerShareReport } from "@/features/finance/PractitionerShareReport";

export default function Page() {
  return <Suspense fallback={<PageSkeleton/>}><PractitionerShareReport/></Suspense>;
}
