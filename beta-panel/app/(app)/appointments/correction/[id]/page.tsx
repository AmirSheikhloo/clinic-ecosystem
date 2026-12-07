import { Suspense } from "react";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { ExceptionalCorrectionView } from "@/features/appointments/ExceptionalCorrectionView";

export default async function Page({params}:{params:Promise<{id:string}>}){
  const {id}=await params;
  return <Suspense fallback={<PageSkeleton/>}><ExceptionalCorrectionView appointmentId={id}/></Suspense>;
}
