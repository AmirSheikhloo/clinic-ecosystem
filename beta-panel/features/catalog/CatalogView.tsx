"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { EmptyState } from "@/components/feedback/EmptyState";
import { QueryBoundary } from "@/components/feedback/QueryBoundary";
import { SearchField } from "@/components/forms/SearchField";
import { SelectField } from "@/components/forms/SelectField";
import { useSession } from "@/components/session/SessionProvider";
import { DeskSettings } from "./DeskSettings";
import { Button } from "@/components/ui/Button";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { useRouter, useSearchParams } from "next/navigation";
import { formatCount } from "@/lib/format/numbers";
import { normalizeInputDigits } from "@/lib/format/digits";
import { P } from "@/lib/permissions";
import { RESOURCE_TYPE_LABEL, resourceTypeLabel } from "@/lib/resources";
import { CATALOG_CACHE_MS } from "@/lib/query-cache";
import { useApiQuery } from "@/lib/use-api-query";

type Service = { id: string; service_name: string; default_duration_minutes: number; is_active: boolean };
type Resource = { id: string; resource_name: string; resource_type: string; is_active?: boolean };

export function CatalogView() {
  const { can } = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const urlQuery = params.get("q") ?? "";
  const [draft, setDraft] = useState(urlQuery);
  const [seenUrlQuery, setSeenUrlQuery] = useState(urlQuery);
  if (seenUrlQuery !== urlQuery) {
    setSeenUrlQuery(urlQuery);
    setDraft(urlQuery);
  }

  const urlTypeRaw = params.get("type") ?? "";
  const urlType = Object.prototype.hasOwnProperty.call(RESOURCE_TYPE_LABEL, urlTypeRaw) ? urlTypeRaw : "";
  const [type, setType] = useState(urlType);
  const [seenUrlType, setSeenUrlType] = useState(urlType);
  if (seenUrlType !== urlType) {
    setSeenUrlType(urlType);
    setType(urlType);
  }

  useEffect(() => {
    const trimmed = draft.trim();
    const currentQ = (params.get("q") ?? "").trim();
    const currentType = params.get("type") ?? "";
    if (trimmed === currentQ && type === currentType) return;
    const handle = window.setTimeout(() => {
      const next = new URLSearchParams();
      if (trimmed) next.set("q", trimmed);
      if (type) next.set("type", type);
      const qs = next.toString();
      router.replace(qs ? `/catalog?${qs}` : "/catalog");
    }, 250);
    return () => window.clearTimeout(handle);
  }, [draft, type, params, router]);
  const [refresh, setRefresh] = useState(0);
  const services = useApiQuery<{ items: Service[] }>("/api/catalog/services", "بارگذاری خدمات ناموفق بود", refresh, { cacheMs: CATALOG_CACHE_MS });
  const resources = useApiQuery<{ items: Resource[] }>("/api/catalog/resources", "بارگذاری منابع ناموفق بود", refresh, { cacheMs: CATALOG_CACHE_MS });
  const canManage = can(P.servicesManage) || can(P.resourcesManage);
  const term = draft.trim().toLowerCase();
  const visibleServices = (services.data?.items ?? []).filter((item) => !term || item.service_name.toLowerCase().includes(term));
  const visibleResources = (resources.data?.items ?? []).filter(
    (item) => (!term || item.resource_name.toLowerCase().includes(term)) && (!type || item.resource_type === type),
  );
  const loading = (services.loading && !services.data) || (resources.loading && !resources.data);

  return (
    <main className="space-y-5" data-testid="catalog-page">
      <PageHeader
        title="خدمات و منابع"
        description="نمای مرجع خدمت‌ها و منابع فعال که در نوبت‌دهی استفاده می‌شود."
        meta={<StatusBadge tone={canManage ? "ok" : "neutral"}>{canManage ? "دسترسی مدیریت" : "فقط مشاهده"}</StatusBadge>}
        actions={
          <>
            <Button variant="ghost" icon="refresh" loading={services.loading || resources.loading} onClick={() => setRefresh((v) => v + 1)}>
              به‌روزرسانی
            </Button>
            {can(P.servicesManage) && can(P.coursesManage) && <DeskSettings services={services.data?.items??[]} />}
            {canManage ? (
              <Link
                href={(() => {
                  const next = new URLSearchParams();
                  if (type) next.set("tab", "resources");
                  if (term) next.set("q", draft.trim());
                  if (type) next.set("type", type);
                  const qs = next.toString();
                  return qs ? `/catalog/manage?${qs}` : "/catalog/manage";
                })()}
                className="ds-btn ds-btn-primary"
                data-testid="catalog-manage-link"
              >
                مدیریت خدمات و منابع
              </Link>
            ) : null}
          </>
        }
      />

      <div className="ds-card ds-filter-grid p-3">
        <div className="ds-filter-wide">
          <SearchField
            label="جستجو"
            value={draft}
            onValueChange={(v) => setDraft(normalizeInputDigits(v))}
            placeholder="نام خدمت یا منبع"
            aria-label="جستجوی خدمات و منابع"
            data-testid="catalog-search"
          />
        </div>
        <SelectField label="نوع منبع" value={type} onChange={(e) => setType(e.target.value)} data-testid="catalog-type">
          <option value="">همه انواع</option>
          {Object.entries(RESOURCE_TYPE_LABEL).map(([key, label]) => (
            <option key={key} value={key}>{label}</option>
          ))}
        </SelectField>
      </div>

      <QueryBoundary loading={loading} error={services.error ?? resources.error} deniedWhat="مشاهدهٔ خدمات و منابع" onRetry={() => setRefresh((v) => v + 1)}>
        <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="ds-card space-y-3 p-5" data-testid="catalog-services">
            <h2 className="ds-section-title">خدمات ({formatCount(visibleServices.length)})</h2>
            {!visibleServices.length ? <EmptyState icon="catalog" title="خدمتی یافت نشد" description="عبارت جستجو را تغییر دهید." /> : null}
            <ul className="space-y-2">
              {visibleServices.map((service) => (
                <li key={service.id} className="flex items-center justify-between gap-2 rounded-[var(--ds-radius-md)] border border-[var(--ds-border)] px-3 py-2">
                  <span className="min-w-0 truncate font-medium" title={service.service_name}>{service.service_name}</span>
                  <span className="flex-none"><StatusBadge>{formatCount(service.default_duration_minutes)} دقیقه</StatusBadge></span>
                </li>
              ))}
            </ul>
          </div>
          <div className="ds-card space-y-3 p-5" data-testid="catalog-resources">
            <h2 className="ds-section-title">منابع ({formatCount(visibleResources.length)})</h2>
            {!visibleResources.length ? <EmptyState icon="layers" title="منبعی یافت نشد" description="عبارت جستجو یا نوع منبع را تغییر دهید." /> : null}
            <ul className="space-y-2">
              {visibleResources.map((resource) => (
                <li key={resource.id} className="flex items-center justify-between gap-2 rounded-[var(--ds-radius-md)] border border-[var(--ds-border)] px-3 py-2">
                  <span className="min-w-0 truncate font-medium" title={resource.resource_name}>{resource.resource_name}</span>
                  <span className="flex-none"><StatusBadge tone="info">{resourceTypeLabel(resource.resource_type)}</StatusBadge></span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </QueryBoundary>
    </main>
  );
}
