// Sandboxed preload: only two IPC calls are exposed to the renderer.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('penHost', {
  environment: () => ipcRenderer.invoke('pen:environment'),
  saveLog: (payload) => ipcRenderer.invoke('pen:save-log', payload),
});
