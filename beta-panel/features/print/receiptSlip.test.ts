import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSlip, slipSections, type ReceiptSnapshot } from "./receiptSlip";
const snap:ReceiptSnapshot={
 clinic_name:"درمانگاه نمونه", show_software_name:false, invoice_number:"F-100001",dossier_number:"10001",
 jalali_date:"1405/10/11",time:"12:39",patient_display:"بیمار نمونه",
 lines:[{description:"ماساژ",provider_name:"درمانگر نمونه",gross_irr:480000,discount_irr:50000,amount_irr:430000,paid_irr:200000,outstanding_irr:230000,course_session_hint:"2 از 5"}],
 discount_irr:50000,total_payable_irr:430000,paid_irr:200000,outstanding_irr:230000,
};
test("receipt groups use clinic brand, actual allocations and session ordinal",()=>{
 const rows=buildSlip(snap);
 assert.deepEqual(rows[0],["__header__","درمانگاه نمونه"]);
 assert.ok(rows.some(r=>r[0]==="شماره قبض"&&r[1]==="F-100001"));
 assert.ok(!JSON.stringify(rows).includes("AstraMed"));
 const sections=slipSections(rows);
 const service=sections.find(s=>s.kind==="service");
 assert.deepEqual(service?.rows,[["درمانگر","درمانگر نمونه"],["جلسه","2 از 5"],["مبلغ","48,000 تومان"],["تخفیف","5,000 تومان"],["دریافتی","20,000 تومان"],["بدهی","23,000 تومان"]]);
 assert.deepEqual(buildSlip({...snap,show_software_name:true}).at(-1),["__footer__","AstraMed"]);
});
