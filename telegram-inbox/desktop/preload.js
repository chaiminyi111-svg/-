const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("ailisDesktop", {
  showWindow: () => ipcRenderer.send("ailis:show-window"),
  flashFrame: () => ipcRenderer.send("ailis:flash-frame"),
  setUnreadCount: count => ipcRenderer.send("ailis:unread-count", count)
});
