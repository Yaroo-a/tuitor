import { describe, expect, it } from 'vitest';
import { guardTutor, type GuardedElement } from './guard';

const tutor = (id: string, version = 3): GuardedElement => ({
  id,
  version,
  isDeleted: false,
  locked: true,
  customData: { author: 'tutor', boardId: id },
});
const ink = (id: string): GuardedElement => ({ id, version: 1, isDeleted: false, locked: false });

describe('guardTutor', () => {
  const canonical = new Map([tutor('t1'), tutor('t1-curve')].map((e) => [e.id, e]));

  it('leaves an untouched scene alone', () => {
    const r = guardTutor([tutor('t1'), tutor('t1-curve'), ink('s1')], canonical);
    expect(r.scene).toBeNull();
  });

  it('restores an unlocked or deleted tutor element with a higher version', () => {
    const r = guardTutor(
      [
        { ...tutor('t1', 4), locked: false },
        { ...tutor('t1-curve', 4), isDeleted: true },
        ink('s1'),
      ],
      canonical,
    );
    expect(r.restored.sort()).toEqual(['t1', 't1-curve']);
    expect(r.scene!.find((e) => e.id === 't1')).toMatchObject({
      locked: true,
      isDeleted: false,
      version: 5,
    });
    expect(r.scene!.find((e) => e.id === 's1')).toEqual(ink('s1'));
  });

  it('re-adds a tutor element missing from the scene', () => {
    const r = guardTutor([tutor('t1'), ink('s1')], canonical);
    expect(r.restored).toEqual(['t1-curve']);
    expect(r.scene!.map((e) => e.id)).toContain('t1-curve');
  });

  it('strips a forged tutor claim from a student element (e.g. a pasted copy)', () => {
    const forged = { ...ink('s2'), customData: { author: 'tutor' } };
    const r = guardTutor([tutor('t1'), tutor('t1-curve'), forged], canonical);
    expect(r.scene!.find((e) => e.id === 's2')!.customData).toMatchObject({ author: 'student' });
  });

  it('never touches student ink, even deleted ink (eraser/undo are the student’s)', () => {
    const r = guardTutor(
      [tutor('t1'), tutor('t1-curve'), { ...ink('s1'), isDeleted: true }],
      canonical,
    );
    expect(r.scene).toBeNull();
  });
});
