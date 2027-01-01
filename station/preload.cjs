const {contextBridge,ipcRenderer}=require("electron");
contextBridge.exposeInMainWorld("astraPrinter",{
 list:()=>ipcRenderer.invoke("receipt","list"),
 select:(name,width,autoPrint,prompt)=>ipcRenderer.invoke("receipt","select",{name,width,autoPrint,prompt}),
 print:rows=>ipcRenderer.invoke("receipt","print",rows)
});
