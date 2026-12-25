// Fake `window.tutor` for the evidence run: two made-up courses and a lesson that only starts.
// Not the product preload; used only by capture-evidence.mjs.
const { contextBridge } = require('electron');

const config = {
  theme: 'light',
  provider: 'antigravity',
  hotkeys: { check: 'CommandOrControl+Enter' },
  courses: [
    { id: 'c1', title: 'Перший курс', manualDeadlines: [] },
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
