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
