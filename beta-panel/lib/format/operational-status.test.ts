import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  financialStatusFa,
  identityTypeFa,
  inventoryLotStatusFa,
  invoiceLifecycleFa,
  needsOperationalStatus,
  operationalPresentation,
  operationalStatusLabel,
  paymentMethodFa,
} from "./operational-status";

describe("operational presentation", () => {
  it("maps domain statuses to PO-approved labels", () => {
    assert.equal(operationalStatusLabel(operationalPresentation("CONFIRMED")), "در انتظار");
    assert.equal(operationalStatusLabel(operationalPresentation("COMPLETED")), "انجام‌شده");
    assert.equal(operationalStatusLabel(operationalPresentation("CANCELLED")), "لغوشده");
    assert.equal(operationalStatusLabel(operationalPresentation("NO_SHOW")), "انجام‌نشده");
    assert.equal(
      operationalStatusLabel(operationalPresentation("CONFIRMED", { needsStatus: true })),
      "نیازمند تعیین وضعیت",
    );
  });

  it("uses the same due-state rule for the row and detail drawer", () => {
    const end = "2026-11-29T08:30:00Z";
    const now = Date.parse("2026-11-29T09:00:00Z");
    assert.equal(needsOperationalStatus("CONFIRMED", end, now), true);
    assert.equal(needsOperationalStatus("CONFIRMED", end, now - 3600000), false);
    assert.equal(needsOperationalStatus("CHECKED_IN", end, now), true);
    assert.equal(needsOperationalStatus("CANCELLED", end, now), false);
    assert.equal(operationalPresentation("CHECKED_IN"), "needs_status");
  });

  it("localizes financial codes and never returns raw UNPAID as the label", () => {
    assert.equal(financialStatusFa("PAID"), "پرداخت‌شده");
    assert.equal(financialStatusFa("UNPAID"), "پرداخت‌نشده");
    assert.equal(financialStatusFa("PARTIAL"), "پرداخت ناقص");
    assert.equal(financialStatusFa("NO_PAYMENT"), "بدون پرداخت");
    assert.equal(financialStatusFa(undefined), "وضعیت مالی نامشخص");
    assert.notEqual(financialStatusFa("UNPAID"), "UNPAID");
  });

  it("localizes invoice lifecycle codes", () => {
    assert.equal(invoiceLifecycleFa("POSTED"), "ثبت‌شده");
    assert.equal(invoiceLifecycleFa("DRAFT"), "پیش‌نویس");
    assert.notEqual(invoiceLifecycleFa("POSTED"), "POSTED");
  });

  it("localizes payment methods, identity types, and lot statuses", () => {
    assert.equal(paymentMethodFa("CASH"), "نقدی");
    assert.equal(paymentMethodFa("POS"), "کارت‌خوان");
    assert.notEqual(paymentMethodFa("CASH"), "CASH");
    assert.equal(identityTypeFa("IR_NATIONAL_ID"), "کد ملی");
    assert.equal(inventoryLotStatusFa("AVAILABLE"), "موجود");
    assert.equal(inventoryLotStatusFa("QUARANTINED"), "قرنطینه");
  });
});
