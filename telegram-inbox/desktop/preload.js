const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("ailisDesktop", {
  showWindow: () => ipcRenderer.send("ailis:show-window")
});
