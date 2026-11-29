"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AccessDenied } from "@/components/feedback/AccessDenied";
import { useSession } from "@/components/session/SessionProvider";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { PageHeader } from "@/components/ui/PageHeader";
import { Tabs, type TabDef } from "@/components/ui/Tabs";
import { P } from "@/lib/permissions";
import { ResourcesAdmin } from "./ResourcesAdmin";
import { ServicesAdmin } from "./ServicesAdmin";

export function CatalogAdminView() {
  const { can, status } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const tabs: TabDef[] = [
    ...(can(P.servicesManage) ? [{ id: "services", label: "خدمات" }] : []),
    ...(can(P.resourcesManage) ? [{ id: "resources", label: "منابع" }] : []),
  ];
  const urlTab = params.get("tab");
  const [chosen, setChosen] = useState<string | null>(null);

  if (status === "loading") return <PageSkeleton />;
  if (!tabs.length) return <AccessDenied what="مدیریت خدمات و منابع" />;
  const fromUrl = tabs.some((t) => t.id === urlTab) ? (urlTab as string) : null;
  const active = tabs.some((t) => t.id === chosen) ? (chosen as string) : fromUrl ?? tabs[0].id;

  function selectTab(id: string) {
    setChosen(id);
    const next = new URLSearchParams(params.toString());
    next.set("tab", id);
    const qs = next.toString();
    router.replace(qs ? `/catalog/manage?${qs}` : "/catalog/manage");
  }

  return (
    <main className="space-y-5" data-testid="catalog-admin-page">
      <PageHeader
        title="مدیریت خدمات و منابع"
        description="ایجاد و ویرایش خدمت‌ها، تعرفه، مدت و الزامات منابع. این بخش فقط برای کاربران دارای مجوز مدیریت در دسترس است."
        actions={<Link href="/catalog" className="ds-btn ds-btn-ghost" data-testid="catalog-back">نمای مرجع</Link>}
      />
      <Tabs tabs={tabs} active={active} onChange={selectTab} label="بخش‌های مدیریت کاتالوگ" />
      {active === "services" && (
        <ServicesAdmin initialQuery={params.get("q") ?? ""} initialStatus={params.get("status") ?? "all"} />
      )}
      {active === "resources" && (
        <ResourcesAdmin
          initialQuery={params.get("q") ?? ""}
          initialType={params.get("type") ?? ""}
          initialStatus={params.get("status") ?? "all"}
        />
      )}
    </main>
  );
}
