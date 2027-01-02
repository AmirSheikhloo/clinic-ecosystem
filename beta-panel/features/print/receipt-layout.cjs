"use strict";
// Same compact HTML for station printing and the in-panel preview. All supplied text is escaped.
const moneyFields=["مبلغ","تخفیف","دریافتی","بدهی"];
const summaryFields=["مجموع تخفیف","مجموع قابل پرداخت","جمع دریافتی","مانده","اصلاح مالی"];
const escape=s=>{
  if(typeof s!=="string"||s.length>512)throw Error("Invalid receipt field");
  return s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
};
const amount=v=>v.replace(/\s+تومان$/u,"");
const pair=(k,v,financial=false)=>'<div class="slip-pair"><span>'+escape(k)+'</span><bdi>'+escape(financial?amount(v):v)+'</bdi></div>';
function parse(rows){
  if(!Array.isArray(rows)||!rows.length||rows.length>20000)throw Error("Invalid receipt");
  const result={header:"",title:"",details:[],services:[],summary:[]};
  let target=result.details;
  for(const item of rows){
    if(!Array.isArray(item)||item.length!==2)throw Error("Invalid row");
    const [key,value]=item;escape(key);escape(value);
    if(key==="__header__"){result.header=value;continue;}
    if(key==="__title__"){result.title=value;continue;}
    if(key==="__footer__")continue; // Older clients cannot reintroduce software branding.
    if(key==="__service__"||key==="__patient__"){const s={title:value,patient:key==="__patient__",rows:[]};result.services.push(s);target=s.rows;continue;}
    if(key==="__summary__"){target=result.summary;continue;}
    target.push([key,value]);
  }
  return result;
}
function renderContent(rows,width=80){
  if(![58,80].includes(width))throw Error("Invalid receipt width");
  const d=parse(rows);
  // Conservative fit at 11–12px: four columns only for short numeric values.
  // Missing payment data (preinvoice) or long amounts use labelled, wrapping pairs.
  const max=width===58?7:10;
  const columns=d.services.length>0&&d.services.every(s=>s.patient||moneyFields.every(k=>{
    const val=s.rows.find(r=>r[0]===k)?.[1];
    return val!=null&&/^-?[\d,.]+$/.test(amount(val))&&amount(val).length<=max;
  }));
  const details=d.details.slice().sort((a,b)=>Number(b[0]==="مراجعه‌کننده")-Number(a[0]==="مراجعه‌کننده"));
  const compactKeys={"شماره پرونده":"پرونده","شماره قبض":"قبض","تاریخ پذیرش":"پذیرش"};
  return '<section class="slip-header"><h3>'+escape(d.header)+'</h3></section>'+
    '<section class="slip-details">'+details.map(([k,v])=>'<div class="'+(k==="مراجعه‌کننده"||k==="یادداشت"?"slip-full":"")+'">'+escape(compactKeys[k]||k)+': <bdi>'+escape(v)+'</bdi></div>').join("")+'</section>'+
    '<div class="slip-title"><span>'+escape(d.title)+'</span><span>مبالغ به تومان</span></div>'+
    (columns?'<div class="slip-columns">'+moneyFields.map(k=>'<span>'+k+'</span>').join("")+'</div>':"")+
    d.services.map(s=>{
      if(s.patient)return '<section class="slip-service"><h3>'+escape(s.title)+'</h3><div>'+s.rows.map(([k,v])=>escape(k)+': <bdi>'+escape(v)+'</bdi>').join(" · ")+'</div></section>';
      const financial=s.rows.filter(([k])=>moneyFields.includes(k));
      const extra=s.rows.filter(([k])=>!moneyFields.includes(k)&&k!=="اصلاح مالی");
      const adjustment=s.rows.filter(([k])=>k==="اصلاح مالی");
      return '<section class="slip-service"><h3>'+escape(s.title)+'</h3>'+
        (extra.length?'<div class="slip-sub">'+extra.map(([k,v])=>escape(k)+': <bdi>'+escape(v)+'</bdi>').join(" · ")+'</div>':"")+
        (columns?'<div class="slip-values">'+moneyFields.map(k=>'<bdi aria-label="'+k+'">'+escape(amount(financial.find(r=>r[0]===k)[1]))+'</bdi>').join("")+'</div>':
          '<div class="slip-pairs">'+financial.map(([k,v])=>pair(k,v,true)).join("")+'</div>')+
        adjustment.map(([k,v])=>pair(k,v,true)).join("")+'</section>';
    }).join("")+
    '<section class="slip-summary">'+d.summary.map(([k,v])=>pair(k,v,summaryFields.includes(k))).join("")+'</section>';
}
const receiptCSS=`
.receipt-slip{box-sizing:border-box;width:var(--receipt-width,71mm);max-width:100%;margin:0 auto;padding:0;color:#000;background:#fff;font:12px/1.4 Tahoma,Arial,sans-serif;overflow-wrap:anywhere;direction:rtl}
.receipt-slip *{box-sizing:border-box}
.receipt-slip h3{margin:0;font-size:12px;font-weight:700;line-height:1.4}
.receipt-slip .slip-header h3{font-size:16px;text-align:center;margin:0 0 1mm}
.receipt-slip .slip-details{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.4mm 1.2mm;padding:1mm 0;border-block:1px solid #333}
.receipt-slip .slip-full{grid-column:1/-1}
.receipt-slip .slip-title{display:flex;justify-content:space-between;gap:1mm;font-size:10px;margin:.5mm 0}
.receipt-slip .slip-columns,.receipt-slip .slip-values{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:.3mm;text-align:center;font-size:11px}
.receipt-slip .slip-columns{font-size:10px;border-block:1px solid #444;padding:.8mm 0}
.receipt-slip .slip-service{border-bottom:1px dashed #777;padding:.9mm 0;break-inside:avoid}
.receipt-slip .slip-sub{font-size:11px;margin:.25mm 0}
.receipt-slip .slip-pairs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.4mm 2mm}
.receipt-slip .slip-pair{display:flex;justify-content:space-between;align-items:baseline;gap:1mm;flex-wrap:wrap}
.receipt-slip bdi{font-variant-numeric:tabular-nums;max-width:100%;overflow-wrap:anywhere}
.receipt-slip .slip-values bdi{font-weight:500}
.receipt-slip .slip-summary{padding-top:1mm;margin-top:.7mm}
.receipt-slip .slip-summary .slip-pair{margin:.25mm 0}
.receipt-slip .slip-summary .slip-pair:nth-child(2),.receipt-slip .slip-summary .slip-pair:last-child{font-weight:700}
.receipt-slip .slip-summary .slip-pair:last-child{border-top:1px solid #111;padding-top:.7mm}
.receipt-slip[data-width="58"] .slip-details,.receipt-slip[data-width="58"] .slip-pairs{font-size:11px}
`;
module.exports={renderContent,receiptCSS};
