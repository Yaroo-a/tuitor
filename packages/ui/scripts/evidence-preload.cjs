// Fake `window.tutor` for the evidence run: two made-up courses, a lesson that only starts and a
// made-up answer to a message. The address chooses the courses: `#no-courses` or a long title.
// Not the product preload; used only by capture-evidence.mjs.
const { contextBridge } = require('electron');

const title = decodeURIComponent(globalThis.location?.hash.slice(1) ?? '') || 'Перший курс';
const listeners = [];
const config = {
  theme: 'light',
  effectiveLanguages: { app: 'uk', tutor: 'uk' },
  provider: 'antigravity',
  hotkeys: {
    check: 'CommandOrControl+Enter',
    hint: 'CommandOrControl+H',
    toggleChat: 'CommandOrControl+\\',
    undo: 'CommandOrControl+Z',
  },
  courses:
    title === 'no-courses'
      ? []
      : [
          { id: 'c1', title, manualDeadlines: [] },
          { id: 'c2', title: 'Другий курс', manualDeadlines: [] },
        ],
};
contextBridge.exposeInMainWorld('tutor', {
  platform: process.platform,
  invoke: (channel) => {
    if (channel === 'agent:prompt') {
      const text = 'Ні. Покупець дивиться лише на ціну, його готовність платити **не змінилась**.';
      const event = { type: 'text_delta', text };
      setTimeout(() => listeners.forEach((l) => l({ sessionId: 'session', event })), 100);
    }
    if (channel === 'course:list') return Promise.resolve({ courses: [] });
    return Promise.resolve(
      channel === 'lesson:start' ? { lessonId: 'lesson', sessionId: 'session' } : config,
    );
  },
  on: (channel, listener) => {
    if (channel === 'agent:event') listeners.push(listener);
    return () => {};
  },
});
