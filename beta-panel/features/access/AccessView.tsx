"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AccessDenied } from "@/components/feedback/AccessDenied";
import { useSession } from "@/components/session/SessionProvider";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { PageHeader } from "@/components/ui/PageHeader";
import { Tabs, type TabDef } from "@/components/ui/Tabs";
import { P } from "@/lib/permissions";
import { AccountsTab } from "./AccountsTab";
import { GovernanceTab } from "./GovernanceTab";
import { StationSettings } from "@/features/print/StationSettings";
import { RolesTab } from "./RolesTab";

export function AccessView() {
  const { can, status } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const tabs: TabDef[] = [
    ...(can(P.accountsView) ? [{ id: "accounts", label: "حساب‌های کاربری" }] : []),
    ...(can(P.rolesView) ? [{ id: "roles", label: "نقش‌ها و مجوزها" }] : []),
    ...(can(P.governanceView) ? [{ id: "governance", label: "مالک و مدیران" }] : []),
    ...(can(P.governanceManage) ? [{ id:"system",label:"تنظیمات سیستم" }] : []),
  ];
  const urlTab = params.get("tab");
  const [chosen, setChosen] = useState<string | null>(null);

  if (status === "loading") return <PageSkeleton />;
  if (!tabs.length) return <AccessDenied what="مدیریت کاربران و دسترسی" />;
  const fromUrl = tabs.some((t) => t.id === urlTab) ? (urlTab as string) : null;
  const active = tabs.some((t) => t.id === chosen) ? (chosen as string) : fromUrl ?? tabs[0].id;

  function selectTab(id: string) {
    setChosen(id);
    const next = new URLSearchParams(params.toString());
    next.set("tab", id);
    const qs = next.toString();
    router.replace(qs ? `/access?${qs}` : "/access");
  }

  return (
    <main className="space-y-5" data-testid="access-page">
      <PageHeader
        title="کاربران و دسترسی"
        description="حساب‌های ورود، نقش‌ها و مجوزهای هر نقش. مجوزها در سرور اعمال می‌شود؛ پس از تغییر نقش، نشست جاری دوباره خوانده می‌شود تا منو و دکمه‌ها هم‌خوان بمانند."
      />
      <Tabs tabs={tabs} active={active} onChange={selectTab} label="بخش‌های مدیریت دسترسی" />
      {active === "accounts" && <AccountsTab />}
      {active === "roles" && <RolesTab />}
      {active === "governance" && <GovernanceTab />}
      {active === "system" && can(P.governanceManage) && <StationSettings />}
    </main>
  );
}
