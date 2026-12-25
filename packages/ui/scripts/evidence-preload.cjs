// Fake `window.tutor` for the evidence run: two made-up courses and a lesson that only starts.
// Not the product preload; used only by capture-evidence.mjs.
const { contextBridge } = require('electron');

// The layout check passes a long course title in the address.
const title = decodeURIComponent(globalThis.location?.hash.slice(1) ?? '') || 'Перший курс';
const config = {
  theme: 'light',
  provider: 'antigravity',
  hotkeys: { check: 'CommandOrControl+Enter' },
  courses: [
    { id: 'c1', title, manualDeadlines: [] },
    { id: 'c2', title: 'Другий курс', manualDeadlines: [] },
  ],
};
contextBridge.exposeInMainWorld('tutor', {
  platform: process.platform,
  invoke: (channel) =>
    Promise.resolve(
      channel === 'lesson:start' ? { lessonId: 'lesson', sessionId: 'session' } : config,
    ),
  on: () => () => {},
});
