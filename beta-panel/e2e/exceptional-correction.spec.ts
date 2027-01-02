import { nameSuffix } from "./ops-helpers";
import { expect, test } from "@playwright/test";
import { tehranTodayYmd } from "../lib/tehran";
import { bff, credsFromEnv, loginAs, ensurePractitionerService } from "./ops-helpers";

test("a documented mistaken completion releases the charge and preserves actual receipts", async ({page})=>{
  await loginAs(page,credsFromEnv("OWNER"),"owner");
  const tag=Date.now().toString();
  const finance="/api/v1/finance";
  const call=async(method:string,path:string,body?:unknown,code=200,version?:number)=>{
    const result=await bff(page,method,path,{body,headers:{...(method==="POST"?{
      "Idempotency-Key":crypto.randomUUID()}:{}),...(version?{"If-Match":String(version)}:{})}});
    expect(result.status,JSON.stringify(result.body)).toBe(code);
    return result.body;
  };
  const shift=await call("POST",finance+"/shifts",{label:"صندوق پذیرش رسیدگی",opening_cash_irr:0});
  const patient=await call("POST","/api/v1/patients",{first_name:"نرگس",last_name:"نمونه "+nameSuffix(tag),
    identity_type:"EXCEPTION",identity_exception_reason:"پرونده آزمایشی رسیدگی"},201);
  const resource=await call("POST","/api/v1/catalog/admin/resources",{
    resource_type:"PRACTITIONER",resource_name:`درمانگر رسیدگی ${tag}`,
  },201);
  const catalog=await call("GET","/api/v1/catalog/services");
  const service=(Array.isArray(catalog)?catalog:catalog?.items as {id:string;service_name:string}[])
    .find(item=>item.service_name==="No Requirement Service");
  expect(service).toBeTruthy();
  await ensurePractitionerService(page, String(resource?.resource_id), service!.id);
  const day=new Date(`${tehranTodayYmd()}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate()+18);
  const date=day.toISOString().slice(0,10);
  const booking=await call("POST","/api/v1/appointments",{beneficiary_patient_id:patient?.patient_profile_id,service_id:service!.id,
    resource_ids:[resource?.resource_id],start_at_utc:`${date}T20:00:00+03:30`,end_at_utc:`${date}T20:30:00+03:30`});
  const appointment=`/api/v1/appointments/${booking?.appointment_id}`;
  const draft=await call("POST",finance+"/invoices/draft",{patient_id:patient?.patient_profile_id,lines:[{
    line_kind:"SERVICE",description:"ثبت آزمایشی هزینه ویزیت",code:"REVIEW",service_id:service?.id,
    appointment_id:booking?.appointment_id,unit_price_irr:1_000_000}]});
  const invoice=`${finance}/invoices/${draft?.id}`;
  await call("POST",invoice+"/post",{expected_version:1});
  const posted=await call("GET",invoice);
  const line=(posted?.lines as {id:string}[])[0];
  await call("POST",finance+"/receipts",{invoice_id:draft?.id,payment_method:"CASH",amount_irr:500_000,
    allocations:[{invoice_line_id:line.id,amount_irr:500_000}]});
  const status=await call("GET",appointment);
  await call("POST",appointment+"/complete",undefined,200,Number(status?.aggregate_version));
  await page.goto(`/appointments/correction/${booking?.appointment_id}`);
  await expect(page.getByTestId("exceptional-plan-facts")).toHaveCount(0);
  await page.getByRole("button",{name:"نتیجه بررسی انجام خدمت",exact:true}).click();
  await page.getByRole("option",{name:"انجام خدمت به اشتباه ثبت شده",exact:true}).click();
  await page.getByRole("button", { name: "وضعیت عملیاتی پس از رسیدگی" }).click();
  await page.getByRole("option", { name: "لغوشده", exact: true }).click();
  await expect(page.getByTestId("exceptional-plan-facts")).toBeVisible();
  await page.getByLabel("دلیل مستند",{exact:true}).fill("ثبت انجام به اشتباه به این نوبت نسبت داده شد");
  await page.getByLabel("مرجع مدرک",{exact:true}).fill(`گزارش مصنوعی ${tag}`);
  await expect(page.getByText("موارد نیازمند رسیدگی پیش از اعمال نتیجه")).toBeVisible();
  await page.screenshot({path:test.info().outputPath("exceptional-correction-plan.png"),fullPage:true});
  await page.getByRole("button",{name:"ثبت نتیجه طرح اصلاح"}).click();
  await expect(page.getByText("پرونده رسیدگی ذخیره شد.",{exact:false})).toBeVisible();
  await page.getByRole("button",{name:/ادامه رسیدگی/}).click();
  await page.getByLabel("تأیید می‌کنم هزینه برای این انجامِ اشتباه ثبت شده",{exact:false}).check();
  await page.getByRole("button",{name:"ثبت نتیجه طرح اصلاح"}).click();
  await expect(page.getByText("نتیجه بررسی ثبت شد و سوابق اولیه حفظ شدند.")).toBeVisible();
  const after=await call("GET",invoice);
  expect(after?.pending_refund_irr).toBe(500_000);
  expect(after?.refunds).toEqual([]);
  expect((await call("GET",appointment))?.status).toBe("CANCELLED");
  await page.goto(`/finance?invoice=${draft?.id}`);
  await page.getByTestId("tab-invoice-accounting").click();
  const detail=page.getByTestId("finance-invoice-accounting");
  await expect(detail).toContainText("مبلغ نیازمند بازپرداخت");
  await expect(detail).toContainText("50,000");
  await detail.screenshot({path:test.info().outputPath("exceptional-release-pending-refund.png")});
  await call("POST",`${finance}/shifts/${shift?.id}/close`,{counted_cash_irr:500_000});
});
