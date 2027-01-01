import { test } from "node:test";
import assert from "node:assert/strict";
import { consumption, distribute, productRows, requestKey } from "./desk-group";
import type { CartPatientSlot } from "./multi-patient-cart";
import type { DraftServiceLine } from "./types";
import { combinedSlip } from "../print/receiptSlip";

test("a group discount and two tenders conserve the exact total for all patients",()=>{
  const slots=[480000,350000,500000].map(priceIrr=>({lines:[{priceIrr}]})) as CartPatientSlot[];
  const parts=distribute(slots,[10000,20000,0],[{method:"CASH",amount_irr:100001},{method:"POS",amount_irr:1199999}]);
  assert.deepEqual(parts.map(p=>p.remaining),[0,0,0]);
  assert.equal(parts.reduce((n,p)=>n+p.payments[0].amount_irr,0),100001);
  assert.equal(parts.reduce((n,p)=>n+p.payments[1].amount_irr,0),1199999);
  const partial=distribute(slots.slice(0,2),[0,0],[{method:"CASH",amount_irr:415000}]);
  assert.deepEqual(partial.map(p=>p.remaining),[240000,175000]);
});
test("priced companion is debited once even when its product is sold separately",()=>{
  const cup={product:{id:"cup",default_price_irr:16500,available:"2"},quantity:2} as DraftServiceLine;
  const service={companions:[cup],stockPlan:{expected_bom_version:"v1",items:[
    {item_id:"cup",quantity_scaled:2},{item_id:"gel",quantity_scaled:325}]}} as DraftServiceLine;
  assert.deepEqual(consumption(service)?.items,[{item_id:"gel",quantity_scaled:325}]);
  assert.deepEqual(productRows([service,cup,{...cup,quantity:1}],[0,500,600]),[
    {item_id:"cup",unit_price_irr:16500,quantity:3,allow_shortfall:true,discount_amount:1100}]);
  assert.equal(service.stockPlan?.items.length,2);
});
test("one combined slip has one header, separate identities, one total",()=>{
  const receipt={clinic_name:"Clinic",patient_display:"A",invoice_number:"A1",jalali_date:"1405",lines:[],
    discount_irr:0,total_payable_irr:10000,paid_irr:5000,outstanding_irr:5000};
  const rows=combinedSlip([receipt,{...receipt,invoice_number:"B1",patient_display:"B"}]);
  assert.deepEqual(rows.filter(([k])=>k==="__patient__").map(r=>r[1]),["A","B"]);
  assert.equal(rows.filter(([k])=>k==="__header__").length,1);
  assert.equal(rows.find(([k])=>k==="مجموع قابل پرداخت")?.[1],"2,000 تومان");
});
test("retry keys are scoped to immutable payloads",()=>{
  const keys=new Map<string,string>();
  const first=requestKey(keys,{patient:"A"});
  assert.notEqual(first,requestKey(keys,{patient:"B"}));
  assert.equal(first,requestKey(keys,{patient:"A"}));
});
