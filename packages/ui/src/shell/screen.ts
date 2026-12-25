/** Where the student is. The lesson screen stays mounted underneath the other ones. */
export type Screen =
  | { name: 'lesson' }
  | { name: 'home' }
  | { name: 'course'; courseId: string }
  | { name: 'settings' };

export const APP_TITLE = 'Tutor AI';
