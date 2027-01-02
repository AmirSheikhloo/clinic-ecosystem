const test=require("node:test"),assert=require("node:assert/strict");
const {send,render}=require("./printer.cjs");
const devices=[{name:"Thermal 1"}],rows=[["خدمت","<script>"],["مانده","1,200 تومان"]];
for(const width of [58,80])test("Silent receipt "+width,async()=>{
 let count=0;
 const wc={loadURL:url=>{const html=decodeURIComponent(url);assert.ok(html.includes("&lt;script&gt;"));assert.ok(html.includes((width-9)+"mm"));},print:(options,done)=>{count++;assert.equal(options.deviceName,"Thermal 1");assert.equal(options.silent,true);done(true);}};
 await send(wc,devices,{name:"Thermal 1",width},rows);
 await assert.rejects(send(wc,devices,{name:"Missing",width},rows));
 assert.equal(count,1);
 await assert.rejects(send({...wc,print:(_,done)=>done(false)},devices,{name:"Thermal 1",width},rows));
});
test("reject invalid payload",()=>{assert.throws(()=>render(rows,200));assert.throws(()=>render([[null,33]],80));});
test("clinic branding is independent of software name and groups are escaped",()=>{
 const slip=[["__header__","مرکز <درمان>"],["__service__","ماساژ"],["مبلغ","48,000"],["__summary__","جمع"],["مانده","0"]];
 for(const w of [58,80]){
  const html=render(slip,w);
  assert.match(html,/<section class="slip-header"><h3>مرکز &lt;درمان&gt;<\/h3>/);
  assert.match(html,/<section class="slip-service">/);
  assert.doesNotMatch(html,/AstraMed/);
  assert.doesNotMatch(render([...slip,["__footer__","AstraMed"]],w),/AstraMed/);
 }
});

test("shared columns are compact and oversized/estimate values use labelled pairs",()=>{
 const p=(value)=>[["__header__","درمانگاه"],["__title__","صورتحساب"],["__service__","ماساژ"],["مبلغ",value+" تومان"],["تخفیف","0 تومان"],["دریافتی","0 تومان"],["بدهی",value+" تومان"],["__summary__","جمع"],["مانده",value+" تومان"]];
 for(const w of [58,80]){
  const short=render(p("480,000"),w);
  assert.match(short,/<div class="slip-columns">/);assert.match(short,/<div class="slip-values">/);
  assert.equal((short.match(/تومان/g)||[]).length,1);
  const long=render(p("999,999,999,999"),w);
  assert.doesNotMatch(long,/<div class="slip-columns">/);assert.match(long,/<div class="slip-pairs">/);
  assert.ok(long.includes("999,999,999,999"));
 }
 assert.doesNotMatch(render(p("48,000").filter(r=>r[0]!=="دریافتی"),80),/<div class="slip-columns">/);
});

test("station can request an explicit device dialog",async()=>{
 const wc={loadURL:async()=>{},print:(options,done)=>{assert.equal(options.silent,false);done(true)}};
 await send(wc,devices,{name:"Thermal 1",width:80,prompt:true},rows);
});

test("receipt notes use the entire paper width and stay escaped",()=>{
  for(const width of [58,80]){
    const value="یادداشت نوبت باید از تمام عرض کاغذ استفاده کند و در انتهای خط بشکند";
    const output=render([["پرونده","10001"],["یادداشت",value+" <b>"]],width);
    assert.ok(output.includes('<div class="slip-full">یادداشت: <bdi>'+value+' &lt;b&gt;'));
    assert.match(output,/\.slip-full\{grid-column:1\/-1/);
  }
});
