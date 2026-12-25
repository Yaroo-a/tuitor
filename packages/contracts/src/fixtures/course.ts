// Fixtures for courses and sources (CONTRACT-11).
import type { CourseView } from '../course.js';

export const sampleCourseView: CourseView = {
  id: 'course-1',
  title: 'Course',
  color: '#3a7d44',
  archived: false,
  deadlines: [
    { id: 'd1', title: 'Midterm', kind: 'midterm', dueDate: '2026-03-01', source: 'manual' },
  ],
  sources: [
    { id: 'f', kind: 'folder', label: 'course', autosync: false, status: 'never' },
    {
      id: 'moodle',
      kind: 'moodle',
      label: '101',
      autosync: false,
      status: 'ok',
      lastSyncedAt: '2026-02-01T10:00:00.000Z',
      report: {
        finishedAt: '2026-02-01T10:00:00.000Z',
        added: [{ path: 'slides/week1.pdf', kind: 'slide' }],
        updated: [],
        removed: [],
        skipped: [{ name: 'deck.key', reason: 'unsupported_format' }],
        omitted: { added: 0, updated: 0, removed: 0, skipped: 0 },
      },
    },
  ],
};
