// Fake `window.tutor` for the evidence run: config:get answers with the theme from the
// environment. Not the product preload; used only by capture-evidence.mjs.
const { contextBridge } = require('electron');

const theme = process.env.TUTOR_EVIDENCE_THEME || 'system';
contextBridge.exposeInMainWorld('tutor', {
  platform: process.platform,
  invoke: () => Promise.resolve({ theme }),
  on: () => () => {},
});
