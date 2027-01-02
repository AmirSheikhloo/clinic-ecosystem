"use client";

import { useRef, useState } from "react";
import { Alert } from "@/components/feedback/Alert";
import { EmptyState } from "@/components/feedback/EmptyState";
import { MoneyInput } from "@/components/forms/MoneyInput";
import { SelectMenu } from "@/components/forms/SelectMenu";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { apiJson } from "@/lib/api";
import { formatJalaliDateTime } from "@/lib/format/jalali";
import { useApiQuery } from "@/lib/use-api-query";
import { useIdempotencyKey } from "@/lib/use-idempotency";
import { ShiftDiscrepancyDialog, REVIEW_LABEL, type ReviewStatus } from "./ShiftDiscrepancyDialog";

type Shift = {
  id: string;
  department_name: string | null;
  shift_label: string;
  opened_at_utc: string;
  closed_at_utc: string | null;
  opening_cash_irr: string;
  expected_cash_irr: string | null;
  counted_cash_irr: string | null;
  variance_irr: string | null;
  review_status: ReviewStatus | null;
  can_review: boolean;
};

type ShiftList = {
  items: Shift[];
  departments: { id: string; name: string }[];
  can_open_unassigned: boolean;
};

const URL = "/api/v1/finance/shifts";
const UNASSIGNED = "unassigned";

function shiftCash(value: string | null): string {
  if (value === null) return "—";
  const amount = BigInt(value);
  const absolute = amount < BigInt(0) ? -amount : amount;
  const fraction = absolute % BigInt(10);
  return (amount < BigInt(0) ? "-" : "") + (absolute / BigInt(10)).toLocaleString("en-US")
    + (fraction ? "." + fraction : "") + " تومان";
}

export function CashierShifts() {
  const [showClosed, setShowClosed] = useState(false);
  const [reviewShift, setReviewShift] = useState<Shift | null>(null);
  const [posShift, setPosShift] = useState<Shift | null>(null);
  const [dialog, setDialog] = useState<"open" | Shift | null>(null);
  const [department, setDepartment] = useState("");
  const [label, setLabel] = useState("");
  const [amount, setAmount] = useState<number | "">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const pending = useRef(false);
  const intent = useIdempotencyKey();
  const shifts = useApiQuery<ShiftList>(URL, "بارگذاری شیفت‌های صندوق ناموفق بود");
  const pos = useApiQuery<{ items: { id: string; label: string; received_irr: string; refunded_irr: string }[] }>(
    posShift ? URL + "/" + posShift.id + "/pos" : null, "بارگذاری گردش کارت‌خوان ناموفق بود",
  );
  const ready = !!shifts.data && !shifts.loading && !shifts.refreshing && !shifts.error;
  const options = [
    ...(shifts.data?.departments ?? []).map(({ id, name }) => ({ value: id, label: name })),
    ...(shifts.data?.can_open_unassigned ? [{ value: UNASSIGNED, label: "صندوق مرکزی (بدون بخش)" }] : []),
  ];
  const visible = shifts.data?.items.filter(shift => !!shift.closed_at_utc === showClosed) ?? [];
  const valid = amount !== "" && (dialog !== "open" || (!!department && !!label.trim()));

  function openForm(action: "open" | Shift) {
    setDialog(action);
    setDepartment(options.length === 1 ? options[0].value : "");
    setLabel("");
    setAmount("");
    setError("");
  }

  async function submit() {
    if (!dialog || !valid || pending.current || !ready) return;
    const path = dialog === "open" ? URL : URL + "/" + dialog.id + "/close";
    const body = dialog === "open"
      ? { department_id: department === UNASSIGNED ? null : department, label: label.trim(), opening_cash_irr: amount }
      : { counted_cash_irr: amount };
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await apiJson(path, {
        method: "POST",
        body,
        idempotencyKey: intent.keyFor({ path, body }),
        fallbackMessage: "ثبت عملیات صندوق ناموفق بود",
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      intent.reset();
      setMessage(dialog === "open" ? "شیفت صندوق باز شد." : "شیفت بسته و شمارش نقد ثبت شد.");
      setShowClosed(dialog !== "open");
      setDialog(null);
      shifts.reload();
    } catch {
      setError("ثبت عملیات صندوق ناموفق بود. دوباره تلاش کنید.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3" id="cashier-shifts" aria-labelledby="cashier-shifts-title" data-testid="cashier-shifts">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="ds-section-title" id="cashier-shifts-title">شیفت‌های صندوق</h2>
        <Button size="sm" icon="plus" onClick={() => openForm("open")} disabled={!ready || !options.length}
          data-testid="cashier-shift-open">باز کردن شیفت</Button>
      </div>
      {shifts.loading || shifts.refreshing ? <p className="ds-hint" role="status">در حال دریافت شیفت‌ها…</p> : null}
      {shifts.error ? <Alert>{shifts.error.message} <Button size="sm" variant="ghost" onClick={shifts.reload}>تلاش دوباره</Button></Alert> : null}
      {message ? <Alert tone="ok" testId="cashier-shift-success">{message}</Alert> : null}
      <div className="flex flex-wrap gap-2" role="group" aria-label="وضعیت شیفت">
        <Button size="sm" variant={!showClosed ? "primary" : "subtle"} aria-pressed={!showClosed}
          onClick={() => setShowClosed(false)}>شیفت‌های باز</Button>
        <Button size="sm" variant={showClosed ? "primary" : "subtle"} aria-pressed={showClosed}
          onClick={() => setShowClosed(true)}>شیفت‌های بسته</Button>
      </div>
      {ready && !visible.length ? <EmptyState title={showClosed ? "شیفت بسته‌ای ثبت نشده است" : "شیفت بازی وجود ندارد"} /> : null}
      <ul className="space-y-2">
        {visible.map(shift => (
          <li key={shift.id} className="ds-card grid gap-3 p-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-center"
            data-testid="cashier-shift-row">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <strong className="break-words">{shift.shift_label}</strong>
                <StatusBadge tone={shift.closed_at_utc ? "neutral" : "ok"}>{shift.closed_at_utc ? "بسته" : "باز"}</StatusBadge>
                {shift.review_status ? <StatusBadge tone={shift.review_status === "RESOLVED" ? "ok" : "warn"}>
                  {REVIEW_LABEL[shift.review_status]}
                </StatusBadge> : null}
              </div>
              <p className="ds-hint">{shift.department_name ?? "صندوق مرکزی"} · شروع {formatJalaliDateTime(shift.opened_at_utc)}</p>
              {shift.closed_at_utc ? <p className="ds-hint">پایان {formatJalaliDateTime(shift.closed_at_utc)}</p> : null}
              <dl className="flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums">
                <div><dt className="ds-hint">وجه آغازین</dt><dd>{shiftCash(shift.opening_cash_irr)}</dd></div>
                {shift.closed_at_utc ? <>
                  <div><dt className="ds-hint">نقد مورد انتظار</dt><dd>{shiftCash(shift.expected_cash_irr)}</dd></div>
                  <div><dt className="ds-hint">نقد شمارش‌شده</dt><dd>{shiftCash(shift.counted_cash_irr)}</dd></div>
                  <div><dt className="ds-hint">مغایرت</dt><dd>{shiftCash(shift.variance_irr)}</dd></div>
                </> : null}
              </dl>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="ghost" onClick={() => setPosShift(shift)} data-testid="cashier-shift-pos">گردش کارت‌خوان</Button>
              {shift.review_status ? <Button size="sm" variant="ghost" onClick={() => setReviewShift(shift)}
                data-testid="cashier-discrepancy-open">پیگیری مغایرت</Button> : null}
              {!shift.closed_at_utc ? <Button size="sm" variant="warning" disabled={!ready} onClick={() => openForm(shift)}
                data-testid="cashier-shift-close">بستن شیفت</Button> : null}
            </div>
          </li>
        ))}
      </ul>
      {reviewShift ? <ShiftDiscrepancyDialog shift={reviewShift} onClose={() => setReviewShift(null)}
        onSaved={() => { shifts.reload(); setMessage("پیگیری مغایرت ثبت شد."); }} /> : null}
      <Dialog open={posShift !== null} onClose={() => setPosShift(null)} title="گردش کارت‌خوان شیفت"
        description={posShift?.shift_label} testId="cashier-pos-dialog"
        footer={<Button variant="cancel" onClick={() => setPosShift(null)}>بستن</Button>}>
        {pos.loading ? <p className="ds-hint" role="status">در حال دریافت اطلاعات کارت‌خوان…</p> : null}
        {pos.error ? <Alert>{pos.error.message} <Button size="sm" variant="ghost" onClick={pos.reload}>تلاش دوباره</Button></Alert> : null}
        {pos.data?.items.length === 0 ? <EmptyState title="گردش کارت‌خوانی در این شیفت ثبت نشده است" /> : null}
        {pos.data?.items.length ? <ul className="divide-y divide-[var(--ds-border)]">
          {pos.data.items.map(terminal => <li key={terminal.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
            <strong>{terminal.label}</strong>
            <span className="tabular-nums">دریافت {shiftCash(terminal.received_irr)} · استرداد {shiftCash(terminal.refunded_irr)}</span>
          </li>)}
        </ul> : null}
      </Dialog>
      <Dialog open={dialog !== null} onClose={() => { if (!busy) setDialog(null); }}
        title={dialog === "open" ? "باز کردن شیفت صندوق" : "بستن شیفت صندوق"}
        testId="cashier-shift-dialog" footer={<>
          <Button variant="cancel" disabled={busy} onClick={() => setDialog(null)}>انصراف</Button>
          <Button loading={busy} disabled={!ready || !valid} onClick={() => void submit()}
            data-testid="cashier-shift-submit">{dialog === "open" ? "باز کردن شیفت" : "ثبت و بستن شیفت"}</Button>
        </>}>
        <div className="grid gap-3">
          {dialog === "open" ? <>
            <SelectMenu label="بخش" value={department} onChange={setDepartment} options={[{ value: "", label: "انتخاب بخش" }, ...options]}
              disabled={busy} testId="cashier-shift-department" />
            <label className="text-sm">نام شیفت<input className="ds-input mt-1" value={label} maxLength={100}
              disabled={busy} onChange={e => setLabel(e.target.value)} data-testid="cashier-shift-label" /></label>
          </> : null}
          <label className="text-sm">
            {dialog === "open" ? "وجه نقد آغاز شیفت (تومان)" : "وجه نقد شمارش‌شده (تومان)"}
            <MoneyInput className="mt-1" valueIrr={amount} onValueIrrChange={setAmount} disabled={busy}
              data-testid="cashier-shift-amount" />
          </label>
          {error ? <Alert>{error}</Alert> : null}
        </div>
      </Dialog>
    </section>
  );
}
