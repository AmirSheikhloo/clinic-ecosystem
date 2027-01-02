import { nameSuffix } from "./ops-helpers";
import { expect,test } from "@playwright/test";
import { bff,credsFromEnv,loginAs } from "./ops-helpers";

test("cashier assigns verified patient credit from an existing receipt",async ({page},testInfo)=>{
  await loginAs(page,credsFromEnv("OWNER"),"owner");
  const finance = "/api/v1/finance";
  const post = (path:string,body:unknown) => bff(page,"POST",path,{
    body,headers:{"Idempotency-Key":crypto.randomUUID()},
  });
  const patient = await post("/api/v1/patients",{
    first_name:"آزمایش",last_name:"اعتبار "+nameSuffix(Date.now()),identity_type:"EXCEPTION",
    identity_exception_reason:"Synthetic credit acceptance",
  });
  expect(patient.status,JSON.stringify(patient.body)).toBe(201);
  const patientId = patient.body?.patient_profile_id;
  const catalog = await bff(page,"GET","/api/v1/catalog/services");
  const services = (Array.isArray(catalog.body) ? catalog.body : catalog.body?.items) as {
    id:string;service_name:string;
  }[];
  const serviceId = services.find(item=>item.service_name==="No Requirement Service")?.id;
  expect(serviceId).toBeTruthy();
  const depositBody = {
    patient_id:patientId,payment_method:"CASH",payment_amount_irr:50_000,accept_unapplied_credit:true,
    lines:[{service_id:serviceId,charge_without_service_reason:"Synthetic deposit test"}],
  };
  let deposit = await post(finance+"/desk-checkout",depositBody);
  if (deposit.body?.error==="cashier_shift_required") {
    const shift = await post(finance+"/shifts",{label:"Synthetic credit shift",opening_cash_irr:0});
    expect(shift.status,JSON.stringify(shift.body)).toBe(200);
    deposit = await post(finance+"/desk-checkout",depositBody);
  }
  expect(deposit.status,JSON.stringify(deposit.body)).toBe(200);
  expect(Number(deposit.body?.unapplied_credit_irr)).toBeGreaterThanOrEqual(2_000);
  const draft = await post(finance+"/invoices/draft",{
    patient_id:patientId,lines:[{line_kind:"SERVICE",description:"خدمت آزمایشی اعتبار",code:"E2E-CREDIT",
      service_id:serviceId,unit_price_irr:10_000,charge_without_service_reason:"Synthetic credit target"},
    {line_kind:"SERVICE",description:"ردیف دوم آزمایشی",code:"E2E-SECOND",
      service_id:serviceId,unit_price_irr:10_000,charge_without_service_reason:"Synthetic batch target"}],
  });
  expect(draft.status,JSON.stringify(draft.body)).toBe(200);
  const invoice = finance+"/invoices/"+draft.body?.id;
  const posted = await post(invoice+"/post",{expected_version:1});
  expect(posted.status,JSON.stringify(posted.body)).toBe(200);
  await page.goto(`/finance?patient=${patientId}`);
  const row = page.getByTestId("finance-invoice").filter({hasText:String(posted.body?.invoice_number)});
  await row.getByTestId("finance-open-invoice").click();
  const credit = page.getByTestId("invoice-patient-credit");
  await credit.getByRole("button",{name:"تخصیص اعتبار بیمار",exact:true}).click();
  await credit.getByTestId("credit-receipt").getByRole("button").click();
  await page.getByRole("listbox",{name:"رسید اعتبار"}).getByRole("option").click({timeout:10_000});
  await credit.getByTestId("credit-line").getByRole("button").click();
  await page.getByRole("listbox",{name:"ردیف صورتحساب"}).getByRole("option",{name:"خدمت آزمایشی اعتبار"}).click({timeout:10_000});
  await credit.getByLabel("مبلغ اعتبار (تومان)").fill("200");
  await page.screenshot({path:testInfo.outputPath("round4-patient-credit.png")});
  await credit.getByRole("button",{name:"ثبت تخصیص اعتبار"}).click();
  await expect(page.getByText("اعتبار بیمار تخصیص یافت")).toBeVisible();
  const detail = await bff(page,"GET",invoice);
  expect(detail.body?.outstanding).toBe(18_000);
  const allocations = detail.body?.allocations as {id:string;receipt_id:string;is_patient_credit:boolean;amount_irr:number}[];
  expect(allocations).toHaveLength(1);
  expect(allocations[0]).toMatchObject({receipt_id:deposit.body?.receipt_id,is_patient_credit:true,amount_irr:2_000});
  const secondLine = (detail.body?.lines as {id:string;description:string}[]).find(row=>row.description==="ردیف دوم آزمایشی");
  expect(secondLine).toBeTruthy();
  const receipt = await post(finance+"/receipts",{
    invoice_id:draft.body?.id,amount_irr:4_000,payment_method:"CASH",
    allocations:[{invoice_line_id:secondLine?.id,amount_irr:4_000}],
  });
  expect(receipt.status,JSON.stringify(receipt.body)).toBe(200);
  const beforeRefund = await bff(page,"GET",invoice);
  const secondAllocation = (beforeRefund.body?.allocations as {id:string;receipt_id:string}[])
    .find(row=>row.receipt_id===receipt.body?.id);
  await page.reload();
  await row.getByTestId("finance-open-invoice").click();
  const batch = page.getByTestId("invoice-batch-refund");
  await batch.getByRole("button",{name:"استرداد چند ردیف"}).click();
  await batch.getByTestId(`batch-refund-amount-${allocations[0].id}`).fill("100");
  await batch.getByTestId(`batch-refund-amount-${secondAllocation?.id}`).fill("100");
  await batch.getByRole("button",{name:"دلیل استرداد گروهی"}).click();
  await page.getByRole("listbox",{name:"دلیل استرداد گروهی"}).getByRole("option",{name:"پرداخت تکراری"}).click();
  await page.screenshot({path:testInfo.outputPath("round4-batch-refund.png")});
  await batch.getByRole("button",{name:/^ثبت استرداد گروهی/}).click();
  await expect(page.getByText("استرداد چند ردیف ثبت شد")).toBeVisible();
  const afterRefund = await bff(page,"GET",invoice);
  expect(afterRefund.body?.outstanding).toBe(16_000);
  expect((afterRefund.body?.refunds as {amount_irr:number}[]).map(row=>row.amount_irr)).toEqual([1_000,1_000]);
});
