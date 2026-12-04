import { Icon } from "@/components/ui/Icon";
import { financeStatusIcon, financeTone } from "@/lib/format/finance-presentation";
import { formatToman } from "@/lib/format/money";
import { financialStatusFa, invoiceLifecycleFa } from "@/lib/format/operational-status";
import type { ReactNode } from "react";

export function Toman({ value, incoming = false }: { value: number | bigint | string; incoming?: boolean }) {
  return <><bdi dir="ltr">{incoming ? "+" : ""}{formatToman(value)}</bdi> تومان</>;
}

export type FinanceFact = [key: string, label: string, value: number | bigint | undefined];

function AmountRows({ facts }: { facts: FinanceFact[] }) {
  return facts.map(([key, label, value]) => value === undefined ? null : (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1" key={key}>
      <dt>{label}</dt>
      <dd className="font-semibold tabular-nums whitespace-nowrap" data-testid={`finance-drawer-${key}`}><Toman value={value} /></dd>
    </div>
  ));
}

export function AppointmentFinanceSummary({
  description, status, lifecycle, primary, secondary, accounting, reference, children,
}: {
  description: string;
  status: string;
  lifecycle: string;
  primary?: FinanceFact;
  secondary: FinanceFact[];
  accounting: FinanceFact[];
  reference?: string | null;
  children?: ReactNode;
}) {
  return (
    <div className="space-y-3">
      <section data-finance-tone={financeTone(status)} className="ds-finance-summary rounded-xl border p-4 space-y-3" aria-label="خلاصه مالی خدمت">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h4 className="ds-section-title">خلاصه مالی خدمت</h4>
            <p className="ds-hint">{description}</p>
          </div>
          <span className="ds-finance-status-label" data-testid="finance-drawer-status">
            <span className="ds-finance-status-text">
              <Icon name={financeStatusIcon(status)} size="sm" />{financialStatusFa(status)}
            </span>
          </span>
        </div>
        {primary && primary[2] !== undefined ? <dl>
          <dt className="text-sm">{primary[1]}</dt>
          <dd className="ds-finance-summary-balance text-2xl font-bold tabular-nums" data-testid={`finance-drawer-${primary[0]}`}>
            <Toman value={primary[2]} />
          </dd>
        </dl> : null}
        {secondary.length ? <dl className="space-y-1.5 text-sm"><AmountRows facts={secondary} /></dl> : null}
        {status === "ZERO_PAYABLE" ? <p className="ds-hint">برای این خدمت پرداختی لازم نیست.</p> : null}
      </section>
      <details className="ds-finance-accounting" data-testid="finance-drawer-accounting">
        <summary className="cursor-pointer font-semibold text-sm py-2">جزئیات حسابداری</summary>
        <p className="ds-hint my-2">وضعیت صورتحساب · {invoiceLifecycleFa(lifecycle)}
          {reference ? <> · شماره <bdi dir="ltr">{reference}</bdi></> : null}
        </p>
        <dl className="space-y-2 text-sm"><AmountRows facts={accounting} /></dl>
        {children}
      </details>
    </div>
  );
}
