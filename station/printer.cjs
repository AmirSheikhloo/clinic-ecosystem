const valid = (devices, name, width) =>
  [58,80].includes(width) && !!name && devices.some(d => d.name === name && !/print to pdf|xps document|onenote|fax/i.test(name));

function render(rows, width) {
  if (![58,80].includes(width) || !Array.isArray(rows) || !rows.length || rows.length>600) throw Error("Invalid receipt");
  const escape = s => {
    if (typeof s !== "string" || s.length>512) throw Error("Invalid field");
    return s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
  };
  const body=rows.map(([label,value])=>'<div><span>'+escape(label)+'</span><bdi>'+escape(value)+'</bdi></div>').join("");
  return '<!doctype html><html lang="fa" dir="rtl"><meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\'"><title>AstraMed</title><style>@page{margin:0}body{font:12px/1.75 Tahoma,Arial,sans-serif;color:black;width:'+(width-9)+'mm;margin:3mm auto;padding-bottom:4mm}h2{text-align:center;margin:0}div{display:flex;justify-content:space-between;gap:5px;padding:4px 3px;border:1px solid;border-bottom:0;break-inside:avoid;overflow-wrap:anywhere}div:last-child{border-bottom:1px solid;font-weight:bold}bdi{max-width:60%}div:first-of-type bdi{white-space:nowrap}div:nth-of-type(3) bdi{font:10px/1.6 monospace}</style><h2>AstraMed</h2>'+body+'</html>';
}

async function send(contents, devices, config, rows) {
  const {name,width}=config;
  if (!valid(devices,name,width)) throw Error("Select a working printer");
  await contents.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent(render(rows,width)));
  return new Promise((resolve,reject)=>contents.print({
    deviceName:name,silent:true,printBackground:true,usePrinterDefaultPageSize:true,margins:{marginType:"none"}
  },ok=>ok?resolve(true):reject(Error("Print rejected"))));
}
module.exports={valid,send,render};
