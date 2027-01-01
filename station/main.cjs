const {app,BrowserWindow,ipcMain,session}=require("electron");
const fs=require("node:fs"),path=require("node:path");
const {valid,send}=require("./printer.cjs");
const address=new URL(process.argv[2]);
if(address.protocol!=="http:" || !["127.0.0.1","localhost"].includes(address.hostname) || !address.port || address.pathname!=="/login" || address.username || address.password) throw Error("Invalid preview address");
const prefs={sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true};
app.whenReady().then(()=>{
  const configFile=path.join(app.getPath("userData"),"printer.json");
  const read=()=>{try{return JSON.parse(fs.readFileSync(configFile,"utf8"));}catch{return {};}};
  session.defaultSession.setPermissionRequestHandler((_w,_p,done)=>done(false));
  const main=new BrowserWindow({width:1500,height:940,autoHideMenuBar:true,webPreferences:{...prefs,preload:path.join(__dirname,"preload.cjs")}});
  const wc=main.webContents;
  const allowed=url=>new URL(url).origin===address.origin;
  wc.on("will-navigate",(e,url)=>{if(!allowed(url))e.preventDefault();});
  wc.on("will-redirect",(e,url)=>{if(!allowed(url))e.preventDefault();});
  wc.setWindowOpenHandler(({url})=>({action:allowed(url)?"allow":"deny",overrideBrowserWindowOptions:{webPreferences:{...prefs,preload:undefined}}}));
  let printing=false;
  ipcMain.handle("receipt",async(e,action,data)=>{
    if(e.sender!==wc || !e.senderFrame || e.senderFrame!==wc.mainFrame || !allowed(e.senderFrame.url))throw Error("Invalid source");
    const devices=await wc.getPrintersAsync();
    if(action==="list")return {names:devices.map(d=>d.name).filter(n=>valid(devices,n,80)),...read()};
    if(action==="select" && valid(devices,data.name,data.width)){
      fs.writeFileSync(configFile,JSON.stringify({name:data.name,width:data.width,autoPrint:data.autoPrint===true&&data.prompt!==true,prompt:data.prompt===true}),{mode:0o600});
      return true;
    }
    if(action!=="print" || printing)throw Error("Printer unavailable");
    const job=new BrowserWindow({show:false,webPreferences:{...prefs,javascript:false,partition:"receipt"}});
    printing=true;
    try{return await send(job.webContents,devices,read(),data);}
    finally{job.destroy();printing=false;}
  });
  main.on("closed",()=>app.quit());
  main.loadURL(address.href);
});
app.on("window-all-closed",()=>app.quit());
