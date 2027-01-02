"use client";

import { DigitCounterInput } from "@/components/forms/DigitCounterInput";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { TimeRangeField } from "@/components/forms/TimeRangeField";
import type { DashboardAdvFilters } from "./filter-types";

type ServiceOpt = { value: string; label: string };

type Props = {
  open: boolean;
  adv: DashboardAdvFilters;
  onChange: (next: DashboardAdvFilters) => void;
  services: ServiceOpt[];
  isOnline: boolean;
  onlineReview: "all" | "unreviewed" | "reviewed";
  onOnlineReviewChange: (v: "all" | "unreviewed" | "reviewed") => void;
};

const GENDER = [
  { value: "", label: "همه" },
  { value: "FEMALE", label: "زن" },
  { value: "MALE", label: "مرد" },
];

const INSURANCE = [
  { value: "", label: "همه" },
  { value: "TAMIN", label: "تأمین اجتماعی" },
  { value: "SALAMAT", label: "بیمه سلامت" },
  { value: "NIROU", label: "نیروهای مسلح" },
  { value: "IRAN", label: "بیمه ایران" },
  { value: "UNINSURED", label: "فاقد بیمه" },
  { value: "UNKNOWN", label: "بیمه نامشخص" },
];

const FINANCE = [
  { value: "", label: "همه" },
  { value: "PAID", label: "پرداخت‌شده" },
  { value: "UNPAID", label: "پرداخت‌نشده" },
  { value: "PARTIAL", label: "پرداخت ناقص" },
  { value: "ZERO_PAYABLE", label: "بدون هزینه" },
  { value: "FULL_REFUND", label: "بازپرداخت کامل" },
  { value: "PARTIAL_REFUND", label: "بازپرداخت جزئی" },
  { value: "REFUND_PENDING", label: "نیازمند بازپرداخت" },
  { value: "PACKAGE_COVERED", label: "ثبت در بسته درمان" },
  { value: "NO_INVOICE", label: "هنوز صورتحساب ندارد" },
  { value: "FINANCE_REVIEW", label: "نیازمند رسیدگی مالی" },
  { value: "DRAFT", label: "پیش‌نویس" },
  { value: "NO_PAYMENT", label: "بدون پرداخت" },
  { value: "UNKNOWN", label: "وضعیت مالی نامشخص" },
];

const OPS = [
  { value: "", label: "همه" },
  { value: "CONFIRMED", label: "در انتظار" },
  { value: "COMPLETED", label: "انجام‌شده" },
  { value: "NEEDS_STATUS", label: "نیازمند تعیین وضعیت" },
  { value: "CANCELLED", label: "لغوشده" },
  { value: "NO_SHOW", label: "انجام‌نشده" },
];

const CHANNEL = [
  { value: "", label: "همه" },
  { value: "ONLINE_WEB", label: "سایت" },
  { value: "ONLINE_BOT", label: "ربات" },
  { value: "MANUAL_STAFF", label: "دستی" },
];

const ONLINE_REVIEW = [
  { value: "all", label: "همهٔ رزروهای ثبت‌شده امروز" },
  { value: "unreviewed", label: "بررسی‌نشده · همهٔ تاریخ‌ها" },
  { value: "reviewed", label: "بررسی‌شده · ثبت‌شده امروز" },
];

export function DashboardFilterPanel({
  open,
  adv,
  onChange,
  services,
  isOnline,
  onlineReview,
  onOnlineReviewChange,
}: Props) {
  function patch(partial: Partial<DashboardAdvFilters>) {
    onChange({ ...adv, ...partial });
  }

  return (
    <div
      className={`ds-adv-filters${open ? " is-open" : ""}`}
      data-testid="advanced-filters"
      aria-hidden={!open}
      inert={!open}
    >
      <div className="ds-adv-filters-inner">
        <div className="ds-adv-filters-grid">
          <label className="text-sm">
            نام بیمار
            <input
              className="ds-input mt-1"
              value={adv.patientName}
              onChange={(e) => patch({ patientName: e.target.value })}
              data-testid="filter-patient-name"
              placeholder="نام یا نام خانوادگی"
            />
          </label>
          <DigitCounterInput
            kind="national_id"
            label="کد ملی"
            value={adv.nationalId}
            onValueChange={(v) => patch({ nationalId: v })}
            data-testid="filter-national-id"
          />
          <DigitCounterInput
            kind="phone"
            label="شماره تماس"
            value={adv.phone}
            onValueChange={(v) => patch({ phone: v })}
            data-testid="filter-phone"
          />
          <SelectMenu
            label="جنسیت"
            value={adv.gender}
            options={GENDER}
            onChange={(v) => patch({ gender: v })}
            testId="filter-gender"
          />
          <SelectMenu
            label="بیمه"
            value={adv.insurance}
            options={INSURANCE}
            onChange={(v) => patch({ insurance: v })}
            testId="filter-insurance"
          />
          <TimeRangeField
            label="بازه ساعت مراجعه"
            value={{ from: adv.timeFrom, to: adv.timeTo }}
            onChange={(range) => patch({ timeFrom: range.from, timeTo: range.to })}
            openEnded
            enforceOrder
            testId="filter-time"
          />
          <SelectMenu
            label="خدمت درمانی"
            value={adv.serviceId}
            options={[{ value: "", label: "همه" }, ...services]}
            onChange={(v) => patch({ serviceId: v })}
            searchable
            testId="filter-service"
          />
          <SelectMenu
            label="وضعیت مالی"
            value={adv.financialStatus}
            options={FINANCE}
            onChange={(v) => patch({ financialStatus: v })}
            testId="filter-finance"
          />
          <SelectMenu
            label="عملیات پذیرش"
            value={adv.opsStatus}
            options={OPS}
            onChange={(v) => patch({ opsStatus: v })}
            testId="filter-ops"
          />
          <SelectMenu
            label="روش نوبت‌گیری"
            value={adv.channel}
            options={CHANNEL}
            onChange={(v) => patch({ channel: v })}
            testId="filter-channel"
          />
          {isOnline ? (
            <SelectMenu
              label="وضعیت بررسی"
              value={onlineReview}
              options={ONLINE_REVIEW}
              onChange={(v) => onOnlineReviewChange(v as typeof onlineReview)}
              testId="filter-online-review"
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
