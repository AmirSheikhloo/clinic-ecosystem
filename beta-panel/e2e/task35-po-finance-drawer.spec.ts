/** UI contract regression with controlled synthetic read responses. Does not prove ledger mutations. */
import { expect, test } from "@playwright/test";
import { bff, loginAs, receptionistCreds } from "./ops-helpers";

test("finance drawer renders explicit list error, retry, empty, detail error and real-shaped history", async ({ page }) => {
  await loginAs(page, receptionistCreds(), "receptionist");
  await page.goto("/dashboard");
  await expect(page.getByTestId("dashboard-row").first()).toBeVisible({ timeout: 30_000 });

  const invoiceId = "11111111-1111-4111-8111-111111111111";
  const lineId = "22222222-2222-4222-8222-222222222222";
  let patientId = "";
  let appointmentId = "";
  let listRequests = 0;
  let detailRequests = 0;
  const invoice = () => ({
    id: invoiceId, invoice_number: "SYN-001", status: "POSTED",
    patient_id: patientId, financial_status: "PARTIAL_REFUND",
    patient_payable_total: 100000, allocated_total: 60000, outstanding: 40000,
  });

  await page.route("**/api/v1/finance/invoices?*", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.has("appointment_id")) return route.continue();
    patientId = params.get("patient_id") ?? "";
    appointmentId = params.get("appointment_id") ?? "";
    listRequests++;
    if (listRequests === 1) return route.fulfill({ status: 503, json: { error: "test_read_failure" } });
    return route.fulfill({ json: { items: listRequests === 2 ? [] : [invoice()] } });
  });
  await page.route("**/api/v1/finance/invoices/" + invoiceId, async (route) => {
    detailRequests++;
    if (detailRequests === 1) return route.fulfill({ status: 503, json: { error: "test_detail_failure" } });
    return route.fulfill({ json: {
      ...invoice(),
      lines: [
        { id: lineId, line_status: "ACTIVE", description: "خدمت آزمایشی", patient_payable_amount: 100000, discount_amount: 0, appointment_id: appointmentId, service_id: null },
        { id: "other-line", line_status: "ACTIVE", description: "خدمت نامرتبط", patient_payable_amount: 999999, discount_amount: 0, appointment_id: "unrelated", service_id: null },
      ],
      allocations: [
        { id: "apply", receipt_id: "r1", invoice_line_id: lineId, allocation_kind: "APPLY", refundable_irr: 60000, reversed_irr: 40000, refunded_irr: 40000, amount_irr: 100000, payment_method: "CASH" },
        { id: "reverse", receipt_id: "r1", invoice_line_id: lineId, allocation_kind: "REVERSE", refundable_irr: 0, amount_irr: 40000, payment_method: "CASH" },
      ],
      refunds: [{ id: "refund", invoice_line_id: lineId, refund_number: "SYN-R1", amount_irr: 40000, refund_method: "CASH", reason_code: "PATIENT_REQUEST", occurred_at_utc: "2026-11-29T10:00:00Z" }],
    } });
  });

  await page.getByTestId("dashboard-open-finance").first().click();
  await page.getByTestId("finance-quick-MORE").click();
  const drawer = page.getByTestId("appointment-finance-drawer");
  await expect(drawer.getByTestId("query-error")).toBeVisible();
  await drawer.getByRole("button", { name: "تلاش دوباره" }).click();
  await expect(drawer.getByTestId("finance-drawer-empty")).toBeVisible();
  await expect(drawer.getByTestId("finance-drawer-pay-cash")).toHaveCount(0);
  // A successful empty result is not a request error. Reopen for a new read.
  await expect(drawer.getByRole("button", { name: "تلاش دوباره" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await page.getByTestId("dashboard-open-finance").first().click();
  await page.getByTestId("finance-quick-MORE").click();
  await expect(drawer.getByTestId("finance-drawer-detail-error")).toBeVisible();
  await drawer.getByRole("button", { name: "تلاش دوباره" }).click();
  await expect(drawer.getByTestId("finance-drawer-status")).toContainText("بازپرداخت جزئی");
  await expect(drawer.getByTestId("finance-drawer-payments")).toBeVisible();
  await expect(drawer.getByTestId("finance-drawer-refund-history")).toBeVisible();
  await expect(drawer.getByText("خدمت نامرتبط", { exact: true })).toHaveCount(0);
  expect(patientId).not.toBe("");
  expect(appointmentId).not.toBe("");
  // Bidirectional navigation keeps the same appointment, without stacking drawers.
  await drawer.getByTestId("finance-drawer-open-appointment").click();
  await expect(drawer).toHaveCount(0);
  const appointment = page.getByTestId("appointment-dialog");
  await expect(appointment).toBeVisible();
  await appointment.getByTestId("appointment-open-finance").click();
  await expect(appointment).toHaveCount(0);
  await expect(drawer).toBeVisible();
});


test("manual card transfer records a real receipt from the dashboard", async ({page}) => {
  await loginAs(page, receptionistCreds(), "receptionist");
  await page.goto("/dashboard#dash-today");
  const row = page.getByTestId("dashboard-row").filter({hasText:"پرداخت‌نشده"}).first();
  await expect(row).toBeVisible({timeout:30_000});
  await row.getByTestId("dashboard-open-finance").click();
  const button = page.getByTestId("finance-quick-CARD_TO_CARD");
  await expect(button).toBeEnabled();
  const responsePromise = page.waitForResponse(r => r.url().includes("/finance-quick") && r.request().method()==="POST");
  await button.click();
  const response = await responsePromise;
  expect(response.status()).toBe(200);
  const payment = await response.json();
  expect(payment.action).toBe("MANUAL_CARD_TRANSFER");
  expect(payment.financial_status_code).toBe("PAID");
  expect(payment.amount_irr).toBeGreaterThan(0);
  await page.reload();
  const result = await bff(page, "GET", `/api/v1/finance/invoices?appointment_id=${payment.appointment_id}`);
  expect(result.status).toBe(200);
  const invoice = (result.body?.items as Array<{id:string}>)[0];
  expect(invoice?.id).toBeTruthy();
  const detail = await bff(page, "GET", `/api/v1/finance/invoices/${invoice.id}`);
  expect(detail.status).toBe(200);
  type Allocation = {id:string;receipt_id:string;invoice_line_id:string;allocation_kind:string;payment_method:string;original_payment_method:string;method_revision:number;amount_irr:number;refundable_irr:number};
  const allocation = (detail.body?.allocations as Allocation[]).find(a=>a.allocation_kind==="APPLY" && a.payment_method==="MANUAL_CARD_TRANSFER" && a.amount_irr===payment.amount_irr)!;
  expect(allocation?.receipt_id).toBeTruthy();
  const targetRow = page.getByTestId("dashboard-row").and(page.locator('[data-row-key="'+payment.appointment_id+'"]'));
  await expect(targetRow).toBeVisible({timeout:30000});
  await targetRow.getByTestId("dashboard-open-finance").click();
  await page.getByTestId("finance-quick-MORE").click();
  const editor = page.getByTestId("receipt-method-editor").first();
  await editor.getByTestId("receipt-method-edit").click();
  await editor.getByTestId("receipt-method-target").getByRole("button").click();
  await page.getByTestId("receipt-method-target-panel").getByRole("option", { name: "نقدی", exact: true }).click();
  await editor.getByTestId("receipt-method-reason").fill("اصلاح روش دریافت آزمایشی");
  await editor.getByTestId("receipt-method-submit").click();
  await expect(editor).toContainText("اصلاح شماره 1");
  const corrected = await bff(page,"GET","/api/v1/finance/invoices/"+invoice.id);
  const same = (corrected.body?.allocations as Allocation[]).find(a=>a.id===allocation.id)!;
  expect(same.payment_method).toBe("CASH");
  expect(same.original_payment_method).toBe("MANUAL_CARD_TRANSFER");
  expect(same.amount_irr).toBe(allocation.amount_irr);
  const stale = await bff(page,"POST","/api/v1/finance/receipts/"+allocation.receipt_id+"/correct-method",{body:{payment_method:"POS",expected_revision:0,reason:"stale"},headers:{"Idempotency-Key":crypto.randomUUID()}});
  expect(stale.status).toBe(409);
  const amount = Math.max(1,Math.floor(allocation.amount_irr/2));
  const refundBody = {original_receipt_id:allocation.receipt_id,invoice_id:invoice.id,invoice_line_id:allocation.invoice_line_id,original_allocation_id:allocation.id,amount_irr:amount,refund_method:"MANUAL_CARD_TRANSFER",reason_code:"PATIENT_REQUEST",reason_text:"synthetic transfer refund"};
  const refundKey = crypto.randomUUID();
  const refund = await bff(page,"POST","/api/v1/finance/refunds",{body:refundBody,headers:{"Idempotency-Key":refundKey}});
  expect(refund.status).toBe(200);
  const replay = await bff(page,"POST","/api/v1/finance/refunds",{body:refundBody,headers:{"Idempotency-Key":refundKey}});
  expect(replay.status).toBe(200);
  expect(replay.body?.id).toBe(refund.body?.id);
  const after = await bff(page,"GET","/api/v1/finance/invoices/"+invoice.id);
  expect((after.body?.refunds as Array<{id:string;refund_method:string;amount_irr:number}>).filter(r=>r.id===refund.body?.id)).toEqual([expect.objectContaining({refund_method:"MANUAL_CARD_TRANSFER",amount_irr:amount})]);
  expect((after.body?.allocations as Allocation[]).find(a=>a.id===allocation.id)?.refundable_irr).toBe(allocation.amount_irr-amount);
});
