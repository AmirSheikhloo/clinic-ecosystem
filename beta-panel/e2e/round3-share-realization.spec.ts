import { nameSuffix } from "./ops-helpers";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { tehranTodayYmd } from "../lib/tehran";
import { bff, credsFromEnv, loginAs, ensurePractitionerService } from "./ops-helpers";

test("the authorized report and CSV reconcile a performed share and its refund", async ({page}) => {
  await loginAs(page, credsFromEnv("OWNER"), "owner");
  const marker = nameSuffix(Date.now());
  const finance = "/api/v1/finance";
  const call = async (method: string, url: string, body?: unknown, code = 200) => {
    const result = await bff(page, method, url, {
      body, headers: method === "POST" ? {"Idempotency-Key": crypto.randomUUID()} : undefined,
    });
    expect(result.status, JSON.stringify(result.body)).toBe(code);
    return result.body;
  };
  const mapping = await call("GET", "/api/v1/ops/practitioner-mapping-options");
  const resource = (mapping?.resources as {id: string; label: string}[])
    .find(item => item.label === "Synthetic commission acceptance");
  expect(resource).toBeTruthy();
  const staff = await call("POST", "/api/v1/staff", {
    first_name:"سهم آزمایشی", last_name:marker, staff_kind:"DOCTOR",
  }, 201);
  const staffId = staff?.staff_profile_id;
  await call("POST", "/api/v1/ops/practitioner-mappings", {staff_profile_id:staffId, resource_id:resource!.id});
  await call("PUT", `${finance}/practitioner-shares/staff/${staffId}/rules`, {
    rule_kind:"FIXED_IRR", rule_value:3_000_000, discount_policy:"CLINIC_FUNDED", expected_version:0,
  });
  const patient = await call("POST", "/api/v1/patients", {first_name:"بیمار آزمایشی", last_name:marker,
    identity_type:"EXCEPTION",identity_exception_reason:"Synthetic share evidence"}, 201);
  const catalog = await call("GET", "/api/v1/catalog/services");
  const services = (Array.isArray(catalog) ? catalog : catalog?.items) as {id:string;service_name:string}[];
  const service = services.find(item=>item.service_name==="No Requirement Service");
  expect(service).toBeTruthy();
  await ensurePractitionerService(page, resource!.id, service!.id);
  const day = new Date(`${tehranTodayYmd()}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate()+9);
  const ymd = day.toISOString().slice(0,10);
  const booking = await call("POST", "/api/v1/appointments", {
    beneficiary_patient_id:patient?.patient_profile_id, service_id:service?.id, resource_ids:[resource!.id],
    start_at_utc:`${ymd}T22:30:00+03:30`, end_at_utc:`${ymd}T23:00:00+03:30`,
  });
  const appointment = `/api/v1/appointments/${booking?.appointment_id}`;
  const draft = await call("POST", finance+"/invoices/draft", {
    patient_id:patient?.patient_profile_id, lines:[{
      appointment_id:booking?.appointment_id, service_id:service?.id, line_kind:"SERVICE",
      description:"Synthetic performed service", code:"E2E-SHARE", unit_price_irr:10_000_000, discount_amount:2_000_000,
    }],
  });
  const invoice = `${finance}/invoices/${draft?.id}`;
  await call("POST", invoice+"/post", {expected_version:1});
  const posted = await call("GET", invoice);
  const line = (posted?.lines as {id:string}[])[0];
  await call("POST", finance+"/receipts", {
    invoice_id:draft?.id, payment_method:"MANUAL_CARD_TRANSFER", amount_irr:8_000_000,
    allocations:[{invoice_line_id:line.id,amount_irr:8_000_000}],
  });
  await page.goto(`/finance/shares?staff=${staffId}`);
  await expect(page.getByText("سهمی برای فیلترهای انتخابی ثبت نشده است.")).toBeVisible();
  for (const action of ["complete"]) {
    const state = await call("GET", appointment);
    const result = await bff(page,"POST",appointment+"/"+action,{headers:{
      "If-Match":String(state?.aggregate_version),"Idempotency-Key":crypto.randomUUID(),
    }});
    expect(result.status,JSON.stringify(result.body)).toBe(200);
  }
  const balance = await call("GET",invoice);
  const allocation = (balance?.allocations as {id:string;receipt_id:string}[])[0];
  await call("POST",finance+"/refunds", {
    invoice_id:draft?.id, invoice_line_id:line.id, original_allocation_id:allocation.id,
    original_receipt_id:allocation.receipt_id, amount_irr:2_000_000, refund_method:"MANUAL_CARD_TRANSFER",
    reason_code:"SYNTHETIC",
  });
  await page.reload();
  const row = page.getByRole("row").filter({hasText:marker});
  await expect(row).toContainText("3,000,000");
  await expect(row).toContainText("-750,000");
  await expect(row).toContainText("2,250,000");
  await page.screenshot({path:test.info().outputPath("round3-recorded-share-and-refund.png")});
  const downloadWait = page.waitForEvent("download");
  await page.getByRole("button",{name:"CSV صفحه"}).click();
  const download = await downloadWait;
  expect(download.suggestedFilename()).toBe("practitioner-shares-irr.csv");
  expect(await readFile(await download.path(),"utf8")).toContain('"3000000","-750000","2250000"');
  const rangeWait = page.waitForEvent("download");
  await page.getByRole("button",{name:"CSV کل بازه",exact:true}).click();
  const rangeFile = await rangeWait;
  expect(rangeFile.suggestedFilename()).toBe("practitioner-shares-range-irr.csv");
  expect(await readFile(await rangeFile.path(),"utf8")).toContain('"3000000","-750000","2250000"');
  await page.evaluate(()=>{
    const open = window.open.bind(window);
    window.open = (...args) => {
      const popup = open(...args);
      if (popup) popup.print = () => {popup.document.documentElement.dataset.printInvoked = "true";};
      return popup;
    };
  });
  const popupWait = page.waitForEvent("popup");
  await page.getByRole("button",{name:"چاپ کل بازه",exact:true}).click();
  const printed = await popupWait;
  await expect(printed.locator("html")).toHaveAttribute("data-print-invoked","true");
  await expect(printed.getByRole("heading",{name:"تمام ردیف‌های بازه"})).toBeVisible();
  const printedCells = printed.getByRole("row").filter({hasText:marker}).getByRole("cell");
  await expect(printedCells.nth(4)).toHaveAttribute("dir","ltr");
  expect((await printedCells.allTextContents()).slice(-3)).toEqual(["3000000","-750000","2250000"]);
  await printed.screenshot({path:test.info().outputPath("round4-share-full-print.png")});
  await printed.close();
  await page.getByTestId("share-realizations-toggle").click();
  const reversal = page.getByTestId("share-realization-event").filter({hasText:"برگشت تخصیص"});
  await expect(reversal).toContainText("2,250,000");
  await reversal.getByText("مبنای محاسبه و منبع").click();
  await expect(reversal).toContainText("قاعدهٔ نسخه 1");
  await page.screenshot({path:test.info().outputPath("round3-commission-realization-events.png")});
  await page.goto(`/finance?patient=${patient?.patient_profile_id}`);
  await page.getByTestId("finance-open-invoice").click();
  await page.getByTestId("tab-invoice-notes").click();
  await page.getByTestId("invoice-note-source").getByRole("button").click();
  await page.getByRole("option",{name:/^تعدیل سهم درمانگر/}).click();
  const financialNote = "توضیح مصنوعی برای تعدیل سهم پس از استرداد";
  await page.getByTestId("invoice-note-body").fill(financialNote);
  await page.getByRole("checkbox",{name:"نمایش در گزارش مجاز مالی"}).check();
  await page.getByTestId("invoice-note-save").click();
  await expect(page.getByTestId("invoice-note-list")).toContainText(financialNote);
  await page.screenshot({path:test.info().outputPath("round3-invoice-note-share-adjustment.png")});
  await page.goto("/finance");
  const performance = page.getByTestId("performed-performance");
  await performance.getByRole("button",{name:"عملکرد خدمات انجام‌شده",exact:true}).click();
  const performed = performance.getByTestId("performed-performance-row").filter({hasText:marker});
  await expect(performed).toContainText("2,250,000");
  await performed.getByText("ریز مبالغ و اسناد").click();
  await expect(performed).toContainText("2,000,000");
  await page.screenshot({path:test.info().outputPath("round4-performed-performance.png")});
  await performed.getByRole("link",{name:/^سند /}).click();
  await expect(page.getByTestId("tab-invoice-notes")).toBeVisible();
  await page.goto("/finance?report=receivables");
  const aged = page.getByTestId("finance-receivables");
  await expect(aged.getByText(/ماندهٔ [0-9]+ صورتحساب/)).toBeVisible();
  await page.screenshot({path:test.info().outputPath("round4-receivables.png")});

  day.setUTCDate(day.getUTCDate()+1);
  const freeDay = day.toISOString().slice(0,10);
  await call("PUT", `${finance}/practitioner-shares/staff/${staffId}/rules`, {
    rule_kind:"FIXED_IRR",rule_value:3_000_000,discount_policy:"AFFECTS_SHARE",expected_version:1,
  });
  const free = await call("POST", "/api/v1/appointments", {
    beneficiary_patient_id: patient?.patient_profile_id, service_id: service?.id, resource_ids: [resource!.id],
    start_at_utc: `${freeDay}T22:30:00+03:30`, end_at_utc: `${freeDay}T23:00:00+03:30`,
  });
  const freeAppointment = `/api/v1/appointments/${free?.appointment_id}`;
  const freeDraft = await call("POST", finance+"/invoices/draft", {
    patient_id: patient?.patient_profile_id, lines: [{
      appointment_id: free?.appointment_id, service_id: service?.id, line_kind: "SERVICE",
      description: "خدمت مصنوعی با تخفیف کامل", code: "E2E-ZERO-FUNDED",
      unit_price_irr: 10_000_000,
    }],
  });
  const freeInvoice = `${finance}/invoices/${freeDraft?.id}`;
  await page.goto(`/appointments?view=list&date=${freeDay}&patient=${patient?.patient_profile_id}`);
  const freeRow = page.getByTestId("appointment-row").and(page.locator(`[data-row-key="${free?.appointment_id}"]`));
  await freeRow.getByTestId("list-open-finance").click();
  const freeDrawer = page.getByTestId("appointment-finance-drawer");
  await freeDrawer.getByTestId("finance-drawer-discount").click();
  const policy = freeDrawer.getByTestId("finance-drawer-share-policy");
  await policy.getByText("سیاست تخفیف برای سهم همین خدمت").click();
  await policy.getByRole("button",{name:"درمانگر",exact:true}).click();
  await page.getByRole("option",{name:`سهم آزمایشی ${marker}`}).click();
  await policy.getByRole("button",{name:"سیاست تخفیف",exact:true}).click();
  await page.getByRole("option",{name:"تخفیف بر عهده کلینیک",exact:true}).click();
  await policy.getByLabel("دلیل ثبت سیاست").fill("توافق آزمایشی برای سهم کلینیک");
  await freeDrawer.getByTestId("finance-drawer-discount-percent").fill("100");
  await freeDrawer.getByTestId("finance-drawer-reason").getByRole("button").click();
  await page.getByRole("option",{name:"تخفیف حمایتی یا مناسبتی"}).click();
  await expect(policy.getByTestId("finance-drawer-share-preview")).toContainText("سهم تأمین‌شده توسط کلینیک 300,000 تومان");
  await page.screenshot({path:test.info().outputPath("clinic-funded-service-policy.png")});
  await freeDrawer.getByTestId("finance-drawer-submit").click();
  await expect(freeDrawer.getByTestId("toast-item").getByText("تخفیف ثبت شد")).toBeVisible();
  await call("POST", freeInvoice + "/post", {expected_version: 2});
  const freeVersion = await call("GET", freeAppointment);
  const completed = await bff(page,"POST",freeAppointment+"/complete",{headers:{
    "If-Match":String(freeVersion?.aggregate_version),"Idempotency-Key":crypto.randomUUID(),
  }});
  expect(completed.status, JSON.stringify(completed.body)).toBe(200);
  await page.goto(`/finance?invoice=${freeDraft?.id}`);
  await page.getByTestId("tab-invoice-accounting").click();
  const funding = page.getByTestId("invoice-share-funding");
  await expect(funding).toContainText("ماندهٔ تعهد 300,000 تومان");
  await page.screenshot({path:test.info().outputPath("clinic-funded-zero-payable.png")});
  await funding.getByRole("button",{name:"برگشت تعهد سهم"}).click();
  await funding.getByLabel("مبلغ برگشت (تومان)").fill("50000");
  await funding.getByLabel("مرجع مدرک اصلاح").fill("مدرک مصنوعی مرورگر 01");
  await funding.getByLabel("دلیل برگشت تعهد").fill("بازبینی مستند سهم آزمایشی");
  await funding.getByRole("checkbox").check();
  await funding.getByRole("button",{name:"ثبت برگشت تعهد"}).click();
  await expect(funding).toContainText("ماندهٔ تعهد 250,000 تومان");
  await page.screenshot({path:test.info().outputPath("clinic-funded-reversal.png")});
  await page.getByTestId("tab-invoice-activity").click();
  await expect(page.getByTestId("finance-receipt-history")).toContainText("تخصیص پرداخت ثبت نشده است.");
});

test("freezes a shared funded service with explicit beneficiary bases", async ({page},info) => {
  await loginAs(page,credsFromEnv("OWNER"));
  const finance="/api/v1/finance";
  const tag=Date.now().toString().slice(-6);
  const names=[`سهم اول ${tag}`,`سهم دوم ${tag}`];
  const call=async(method:string,path:string,body?:unknown,code=200,headers:Record<string,string>={})=>{
    const result=await bff(page,method,path,{body,headers:{"Idempotency-Key":crypto.randomUUID(),...headers}});
    expect(result.status,JSON.stringify(result.body)).toBe(code);
    return result.body;
  };
  const resources=[];
  for(const [index,name] of names.entries()){
    const resource=await call("POST","/api/v1/catalog/admin/resources",{
      resource_type:"PRACTITIONER",resource_name:name,
    },201);
    const staff=await call("POST","/api/v1/staff",{
      first_name:name.slice(0,-7),last_name:tag,staff_kind:"DOCTOR",
    },201);
    await call("POST","/api/v1/ops/practitioner-mappings",{
      staff_profile_id:staff?.staff_profile_id,resource_id:resource?.resource_id,
    });
    await call("PUT",`${finance}/practitioner-shares/staff/${staff?.staff_profile_id}/rules`,{
      rule_kind:"PERCENT_BPS",rule_value:index===0?3000:4000,discount_policy:"CLINIC_FUNDED",expected_version:0,
    });
    resources.push(resource?.resource_id);
  }
  const patient=await call("POST","/api/v1/patients",{
    first_name:"بیمار مصنوعی",last_name:nameSuffix(tag),identity_type:"EXCEPTION",
  },201);
  const catalog=await call("GET","/api/v1/catalog/services");
  const services=(Array.isArray(catalog)?catalog:catalog?.items) as {id:string;service_name:string}[];
  const service=services.find(item=>item.service_name==="No Requirement Service");
  expect(service).toBeTruthy();
  for (const id of resources) await ensurePractitionerService(page, String(id), service!.id);
  const day=new Date(`${tehranTodayYmd()}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate()+13);
  const ymd=day.toISOString().slice(0,10);
  const booking=await call("POST","/api/v1/appointments",{
    beneficiary_patient_id:patient?.patient_profile_id,service_id:service?.id,resource_ids:resources,
    start_at_utc:`${ymd}T21:30:00+03:30`,end_at_utc:`${ymd}T22:00:00+03:30`,
  });
  const draft=await call("POST",finance+"/invoices/draft",{patient_id:patient?.patient_profile_id,
    lines:[{appointment_id:booking?.appointment_id,service_id:service?.id,line_kind:"SERVICE",
      description:"خدمت مشترک آزمایشی",code:"E2E-SHARED",unit_price_irr:10_000_000,discount_amount:10_000_000}],
  });
  await page.goto(`/finance?invoice=${draft?.id}`);
  await page.getByTestId("tab-invoice-accounting").click();
  const basis=page.getByTestId("shared-share-basis");
  await basis.getByText("مبنای سهم خدمت مشترک").click();
  await basis.getByLabel(`${names[0]} · وزن مبنا`).fill("60");
  await basis.getByLabel(`${names[1]} · وزن مبنا`).fill("40");
  await basis.getByLabel("دلیل تعیین سهم مشترک").fill("توافق مستند آزمایشی");
  await basis.getByRole("button",{name:"پیش‌نمایش سهم مشترک"}).click();
  const preview=basis.getByTestId("shared-basis-distribution");
  await expect(preview.getByRole("listitem").filter({hasText:names[0]})).toContainText("180,000 تومان");
  await expect(preview.getByRole("listitem").filter({hasText:names[1]})).toContainText("160,000 تومان");
  await page.screenshot({path:info.outputPath("shared-share-frozen-weights.png")});
  const saved=page.waitForResponse(response=>response.url().endsWith("/shared-basis")&&response.request().method()==="POST");
  await basis.getByRole("button",{name:"تثبیت مبنای سهم"}).click();
  expect((await saved).ok()).toBe(true);
  await call("POST",`${finance}/invoices/${draft?.id}/post`,{expected_version:2});
  const appointment=`/api/v1/appointments/${booking?.appointment_id}`;
  const actual=await call("GET",appointment);
  await call("POST",appointment+"/complete",null,200,{"If-Match":String(actual?.aggregate_version)});
  await page.reload();
  await page.getByTestId("tab-invoice-accounting").click();
  await expect(page.getByTestId("invoice-share-funding").getByRole("listitem")).toHaveCount(2);
  await page.screenshot({path:info.outputPath("shared-share-funded-obligations.png")});
});

test("purchases a package before booking, redeems a performed unit, and records only actual refunds", async ({page}) => {
  await loginAs(page,credsFromEnv("OWNER"),"owner");
  const marker=Date.now().toString();
  const finance="/api/v1/finance";
  const call=async(method:string,path:string,body?:unknown,code=200,version?:number)=>{
    const result=await bff(page,method,path,{body,headers:method==="POST"?{
      "Idempotency-Key":crypto.randomUUID(),...(version?{"If-Match":String(version)}:{})
    }:undefined});
    expect(result.status,JSON.stringify(result.body)).toBe(code);
    return result.body;
  };
  const shifts=await call("GET",finance+"/shifts");
  const active=(shifts?.items as {id:string;department_id:string|null;closed_at_utc:string|null}[])
    .find(item=>!item.department_id&&!item.closed_at_utc);
  const opened=active?null:await call("POST",finance+"/shifts",{label:"صندوق آزمایشی بسته درمان",opening_cash_irr:0});
  const resource=await call("POST","/api/v1/catalog/admin/resources",{
    resource_type:"PRACTITIONER",resource_name:`درمانگر بسته ${marker}`,
  },201);
  const staff=await call("POST","/api/v1/staff",{first_name:"درمانگر بسته",last_name:marker,staff_kind:"DOCTOR"},201);
  await call("POST","/api/v1/ops/practitioner-mappings",{staff_profile_id:staff?.staff_profile_id,resource_id:resource?.resource_id});
  const patient=await call("POST","/api/v1/patients",{first_name:"نیلوفر",last_name:"نمونه "+nameSuffix(marker),
    identity_type:"EXCEPTION",identity_exception_reason:"پرونده مصنوعی بسته درمان"},201);
  const patientId=String(patient?.patient_profile_id);
  const packageTitle=`بسته آزمایشی بازتوانی ${marker}`;
  await page.goto(`/finance?patient=${patientId}`);
  await page.getByText("بسته‌های تجاری درمان",{exact:true}).click();
  await page.getByRole("button",{name:"ثبت توافق خرید بسته"}).click();
  await page.getByLabel("عنوان بسته").fill(packageTitle);
  await page.getByLabel("شماره یا مرجع توافق").fill(`توافق ${marker}`);
  await page.getByLabel("مبلغ توافق‌شده (تومان)").fill("4000000");
  await page.getByRole("button",{name:"خدمت 1",exact:true}).click();
  const serviceOption=page.getByRole("option",{name:"No Requirement Service",exact:true});
  await serviceOption.click();
  await page.getByLabel("تعداد جلسه").fill("10");
  await page.getByRole("button",{name:"ثبت پیش‌نویس توافق"}).click();
  const ledger=page.getByTestId("treatment-package-ledger");
  await expect(ledger).toContainText(packageTitle);
  await ledger.getByRole("button",{name:"باز کردن صورتحساب بسته"}).click();
  await page.getByTestId("finance-post-invoice").click();
  const readPackages=await call("GET",finance+`/treatment-packages?patient_id=${patientId}`);
  const item=(readPackages?.items as {id:string;invoice_id:string}[])[0];
  await expect.poll(async()=>(await call("GET",finance+`/invoices/${item.invoice_id}`))?.status).toBe("POSTED");
  const invoice=`${finance}/invoices/${item.invoice_id}`;
  const posted=await call("GET",invoice);
  const line=(posted?.lines as {id:string}[])[0];
  await page.getByTestId("invoice-collect").locator("summary").click();
  await page.getByTestId("finance-pay-amount").fill("4000000");
  await page.getByTestId("finance-pay-cash").click();
  await expect(page.getByTestId("finance-action-msg")).toContainText("ثبت شد");
  await page.getByRole("button", { name:"بازگشت به صورتحساب‌ها" }).click();
  await expect(ledger.getByText("وجه تخصیص‌یافته",{exact:true}).locator("..")).toContainText("4,000,000");
  const options=await call("GET",finance+`/treatment-packages/purchase-options?patient_id=${patientId}`);
  const service=(options?.services as {id:string;service_name:string}[]).find(row=>row.service_name==="No Requirement Service");
  expect(service).toBeTruthy();
  await ensurePractitionerService(page, String(resource?.resource_id), service!.id);
  const date=new Date(`${tehranTodayYmd()}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate()+17);
  const ymd=date.toISOString().slice(0,10);
  const booked=await call("POST","/api/v1/appointments",{beneficiary_patient_id:patientId,
    service_id:service?.id,resource_ids:[resource?.resource_id],start_at_utc:`${ymd}T20:00:00+03:30`,end_at_utc:`${ymd}T20:30:00+03:30`});
  const appt=`/api/v1/appointments/${booked?.appointment_id}`;
  const state=await call("GET",appt);
  await call("POST",appt+"/complete",undefined,200,Number(state?.aggregate_version));
  await page.getByTestId("finance-refresh").click();
  await ledger.getByRole("button",{name:"جلسه انجام‌شده",exact:true}).click();
  await page.getByRole("option",{name:/No Requirement Service/}).click();
  await ledger.getByRole("button",{name:"ثبت مصرف جلسه",exact:true}).click();
  await expect(ledger.getByText("ارزش جلسات مصرف‌شده").locator("..")).toContainText("400,000");
  await ledger.getByText("جلسه‌های بسته (10)").click();
  await ledger.screenshot({path:test.info().outputPath("package-performed-unit.png")});
  await ledger.getByRole("button",{name:"لغو جلسه‌های باقی‌مانده"}).click();
  await ledger.getByLabel("دلیل لغو").fill("درخواست بیمار برای لغو جلسات باقیمانده");
  await ledger.getByRole("button",{name:"تأیید لغو بسته"}).click();
  await expect(ledger.getByText("نیازمند بازپرداخت").locator("..")).toContainText("3,600,000");
  const afterCancel=await call("GET",invoice);
  expect(afterCancel?.refunds).toEqual([]);
  const apply=(afterCancel?.allocations as {id:string;receipt_id:string;allocation_kind:string}[]).find(a=>a.allocation_kind==="APPLY");
  await call("POST",finance+"/refunds",{invoice_id:item.invoice_id,invoice_line_id:line.id,original_receipt_id:apply?.receipt_id,
    original_allocation_id:apply?.id,amount_irr:1_000_000,refund_method:"CASH",reason_code:"OTHER",reason_text:"بازپرداخت بخشی از توافق"});
  await page.getByTestId("finance-refresh").click();
  await expect(ledger.getByText("نیازمند بازپرداخت").locator("..")).toContainText("3,500,000");
  await expect(ledger.getByText("بازپرداخت ثبت‌شده").locator("..")).toContainText("100,000");
  await ledger.screenshot({path:test.info().outputPath("package-cancellation-partial-refund.png")});
  await page.goto(`/appointments/correction/${booked?.appointment_id}`);
  await page.getByRole("button",{name:"نتیجه بررسی انجام خدمت",exact:true}).click();
  await page.getByRole("option",{name:"انجام خدمت به اشتباه ثبت شده",exact:true}).click();
  await page.getByRole("button", { name: "وضعیت عملیاتی پس از رسیدگی" }).click();
  await page.getByRole("option", { name: "لغوشده", exact: true }).click();
  await expect(page.getByTestId("exceptional-plan-facts")).toBeVisible();
  await page.getByLabel("دلیل مستند",{exact:true}).fill("جلسه متعلق به نوبت دیگری بوده است");
  await page.getByLabel("مرجع مدرک",{exact:true}).fill(`مدرک تطبیق بسته ${marker}`);
  await page.getByLabel("تأیید می‌کنم هزینه برای این انجامِ اشتباه ثبت شده",{exact:false}).check();
  await page.getByRole("button",{name:"ثبت نتیجه طرح اصلاح"}).click();
  await expect(page.getByText("نتیجه بررسی ثبت شد و سوابق اولیه حفظ شدند.")).toBeVisible();
  await page.goto(`/finance?patient=${patientId}`);
  await page.getByText("بسته‌های تجاری درمان",{exact:true}).click();
  await page.getByRole("button",{name:"بسته درمان",exact:true}).click();
  await page.getByRole("option",{name:packageTitle}).click();
  await expect(ledger).toContainText("تعهد فعلی پس از رسیدگی 0 تومان است.");
  await expect(ledger.getByText("نیازمند بازپرداخت").locator("..")).toContainText("3,900,000");
  await expect(ledger.getByText("بازپرداخت ثبت‌شده").locator("..")).toContainText("100,000");
  await ledger.screenshot({path:test.info().outputPath("package-corrected-after-cancellation.png")});
  if(opened)await call("POST",`${finance}/shifts/${opened.id}/close`,{counted_cash_irr:39_000_000});
});
