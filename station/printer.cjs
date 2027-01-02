const valid = (devices, name, width) =>
  [58,80].includes(width) && !!name && devices.some(d => d.name === name && !/print to pdf|xps document|onenote|fax/i.test(name));

const {renderContent,receiptCSS}=require("../beta-panel/features/print/receipt-layout.cjs");
function render(rows,width){
  const body=renderContent(rows,width);
  return '<!doctype html><html lang="fa" dir="rtl"><meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\'"><title>Receipt</title><style>@page{margin:0}body{margin:2mm 0;padding-bottom:2mm}'+receiptCSS+'</style><main class="receipt-slip" data-width="'+width+'" style="--receipt-width:'+(width-9)+'mm">'+body+'</main></html>';
}

async function send(contents, devices, config, rows) {
  const {name,width}=config;
  if (!valid(devices,name,width)) throw Error("Select a working printer");
  await contents.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent(render(rows,width)));
  return new Promise((resolve,reject)=>contents.print({
    deviceName:name,silent:config.prompt!==true,printBackground:true,usePrinterDefaultPageSize:true,margins:{marginType:"none"}
  },ok=>ok?resolve(true):reject(Error("Print rejected"))));
}
module.exports={valid,send,render};
