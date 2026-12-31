const {contextBridge,ipcRenderer}=require("electron");
contextBridge.exposeInMainWorld("astraPrinter",{
 list:()=>ipcRenderer.invoke("receipt","list"),
 select:(name,width)=>ipcRenderer.invoke("receipt","select",{name,width}),
 print:rows=>ipcRenderer.invoke("receipt","print",rows)
});
