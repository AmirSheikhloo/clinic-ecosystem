const valid = (devices, name, width) =>
  [58,80].includes(width) && !!name && devices.some(d => d.name === name && !/print to pdf|xps document|onenote|fax/i.test(name));

function render(rows, width) {
  if (![58,80].includes(width) || !Array.isArray(rows) || !rows.length || rows.length>600) throw Error("Invalid receipt");
  const escape = s => {
    if (typeof s !== "string" || s.length>512) throw Error("Invalid field");
    return s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
  };
  const kinds = {__header__:"header",__title__:"title",__service__:"service",__summary__:"summary",__footer__:"footer"};
  const sections=[];
  for(const item of rows){
    if(!Array.isArray(item)||item.length!==2)throw Error("Invalid row");
    const [label,value]=item;
    const k=escape(label),v=escape(value);
    if(Object.hasOwn(kinds,label))sections.push({kind:kinds[label],title:v,rows:[]});
    else {
      let last=sections.at(-1);
      if(!last||["header","title","footer"].includes(last.kind)){last={kind:"details",title:"",rows:[]};sections.push(last);}
      last.rows.push('<div><span>'+k+'</span><bdi>'+v+'</bdi></div>');
    }
  }
  const body=sections.map(s=>'<section class="'+s.kind+'">'+(s.title?'<h2>'+s.title+'</h2>':'')+s.rows.join("")+'</section>').join("");
  return '<!doctype html><html lang="fa" dir="rtl"><meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\'"><title>Receipt</title><style>@page{margin:0}body{font:12px/1.65 Tahoma,Arial,sans-serif;color:black;width:'+(width-9)+'mm;margin:3mm auto;padding-bottom:4mm;overflow-wrap:anywhere}section{border:1px solid;margin:2mm 0;padding:1mm 2mm;break-inside:avoid}h2{text-align:center;margin:0 0 2mm;font-size:13px}.header,.title,.footer{border:0;margin:0;padding:0}.header h2{font-size:18px}.title h2,.footer h2{font-size:10px;font-weight:normal}div{display:flex;justify-content:space-between;gap:5px;padding:2px 0}bdi{max-width:62%;text-align:left}.summary{font-weight:bold}</style>'+body+'</html>';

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
