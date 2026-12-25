// Sandboxed preload (contextIsolation + sandbox): exposes only the typed bridge as
// `window.tutor`. Bundled into one CommonJS file (zod and the contracts inlined), since a
// sandboxed preload can `require` nothing but `electron`.
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { createBridge } from './bridge.js';

export type { TutorBridge } from './bridge.js';

contextBridge.exposeInMainWorld(
  'tutor',
  createBridge(ipcRenderer, process.platform, (file) => webUtils.getPathForFile(file)),
);
