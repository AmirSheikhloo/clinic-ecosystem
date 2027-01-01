const {contextBridge,ipcRenderer}=require("electron");
contextBridge.exposeInMainWorld("astraPrinter",{
 list:()=>ipcRenderer.invoke("receipt","list"),
 select:(name,width,autoPrint)=>ipcRenderer.invoke("receipt","select",{name,width,autoPrint}),
 print:rows=>ipcRenderer.invoke("receipt","print",rows)
});
