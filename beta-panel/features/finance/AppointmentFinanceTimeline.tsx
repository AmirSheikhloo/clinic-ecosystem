import type { ReactNode } from "react";
import { Icon } from "@/components/ui/Icon";
import type { IconName } from "@/components/ui/icon-paths";
import { formatTehran } from "@/lib/client";
import { Toman } from "./AppointmentFinanceSummary";

export type FinanceTimelineEvent = {
  id: string;
  at?: string;
  title: string;
  detail?: string;
  reference?: string;
  icon: IconName;
  amount: number;
  flow?: "in" | "out";
  action?: ReactNode;
};

export function AppointmentFinanceTimeline({ events, refunds }: { events: FinanceTimelineEvent[]; refunds: boolean }) {
  if (!events.length) return null;
  const sorted = [...events].sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "") || b.id.localeCompare(a.id));
  return (
    <section aria-label="گردش مالی نوبت" className="space-y-2" data-testid={refunds ? "finance-drawer-refund-history" : undefined}>
      <h4 className="ds-section-title">گردش مالی نوبت</h4>
      <ol className="divide-y divide-[var(--ds-border)]" data-testid="finance-drawer-payments">
        {sorted.map((event) => (
          <li key={event.id} className="flex items-start gap-2.5 py-2.5 text-sm">
            <span className="ds-menu-icon shrink-0" data-tone={event.flow === "out" ? "red" : event.flow === "in" ? "green" : "blue"}>
              <Icon name={event.icon} size="sm" />
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap justify-between gap-x-3">
                <span className="font-semibold">{event.title}</span>
                <span className="tabular-nums font-semibold whitespace-nowrap"
                  data-flow={event.flow} data-testid="finance-timeline-amount">
                  <Toman value={event.amount} incoming={event.flow === "in"} />
                </span>
              </div>
              {event.detail ? <p>{event.detail}</p> : null}
              {event.at || event.reference ? <p className="ds-hint">
                {event.at ? formatTehran(event.at) : null}
                {event.at && event.reference ? " · " : null}
                {event.reference ? <bdi dir="ltr">{event.reference}</bdi> : null}
              </p> : null}
              {event.action}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
