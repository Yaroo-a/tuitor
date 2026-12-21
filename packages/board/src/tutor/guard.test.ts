import { describe, expect, it } from 'vitest';
import { guardTutor, semanticKey, type GuardedElement } from './guard';

type El = GuardedElement & Record<string, unknown>;

const tutorImage = (over: Partial<El> = {}): El => ({
  id: 't2',
  type: 'image',
  version: 3,
  versionNonce: 11,
  index: 'a0',
  updated: 1,
  isDeleted: false,
  locked: true,
  x: 64,
  y: 72,
  width: 200,
  height: 40,
  angle: 0,
  fileId: 'mj-1',
  status: 'saved',
  frameId: 't1',
  customData: { author: 'tutor', boardId: 't2', part: 'formula' },
  ...over,
});
const tutorText = (over: Partial<El> = {}): El => ({
  id: 't3',
  type: 'text',
  version: 2,
  isDeleted: false,
  locked: true,
  x: 64,
  y: 140,
  width: 180,
  height: 25,
  text: 'Попит падає',
  originalText: 'Попит падає',
  fontSize: 20,
  frameId: 't1',
  customData: { author: 'tutor', boardId: 't3', part: 'text' },
  ...over,
});
const ink = (id: string, over: Partial<El> = {}): El => ({
  id,
  type: 'freedraw',
  version: 1,
  isDeleted: false,
  locked: false,
  x: 70,
  y: 80,
  width: 50,
  height: 10,
  points: [
    [0, 0],
    [50, 10],
  ],
  ...over,
});

const canon = (...els: El[]) => new Map(els.map((e) => [e.id, structuredClone(e)]));

describe('guardTutor (semantic, not by version)', () => {
  const canonical = canon(tutorImage(), tutorText());

  it('leaves an untouched scene alone', () => {
    const r = guardTutor([tutorImage(), tutorText(), ink('s1')], canonical);
    expect(r.scene).toBeNull();
    expect(r.adopted).toEqual([]);
  });

  it('does not restore on a version bump without a semantic change; adopts it instead', () => {
    const bumped = tutorImage({
      version: 9,
      versionNonce: 99,
      index: 'a5',
      updated: 7,
      status: 'pending',
    });
    const r = guardTutor([bumped, tutorText(), ink('s1')], canonical);
    expect(r.scene).toBeNull();
    expect(r.adopted.map((e) => e.id)).toEqual(['t2']);
  });

  it('ignores the size of tutor text (Excalidraw re-measures it after a font load)', () => {
    const r = guardTutor(
      [tutorImage(), tutorText({ width: 191, height: 26, version: 5 }), ink('s1')],
      canonical,
    );
    expect(r.scene).toBeNull();
  });

  it.each([
    ['unlocked ("Unlock all")', { locked: false }],
    ['deleted (eraser, Clear canvas)', { isDeleted: true }],
    ['moved', { x: 300 }],
    ['resized', { width: 10 }],
    ['taken out of its frame', { frameId: null }],
    ['re-pointed to another file', { fileId: 'evil' }],
    ['author claim removed', { customData: { author: 'student', boardId: 't2', part: 'formula' } }],
  ])('restores a tutor element that was %s even with the SAME version', (_, change) => {
    const touched = tutorImage(change);
    const r = guardTutor([touched, tutorText(), ink('s1')], canonical);
    expect(r.restored).toEqual(['t2']);
    const back = r.scene!.find((e) => e.id === 't2')!;
    expect(semanticKey(back)).toBe(semanticKey(tutorImage()));
    expect(back.version).toBeGreaterThan(touched.version);
  });

  it('restores changed text content', () => {
    const r = guardTutor([tutorImage(), tutorText({ text: 'Попит росте', version: 3 })], canonical);
    expect(r.restored).toEqual(['t3']);
    expect(r.scene!.find((e) => e.id === 't3')).toMatchObject({ text: 'Попит падає' });
  });

  it('re-adds a tutor element missing from the scene', () => {
    const r = guardTutor([tutorImage(), ink('s1')], canonical);
    expect(r.restored).toEqual(['t3']);
    expect(r.scene!.map((e) => e.id)).toContain('t3');
  });

  it('strips a forged tutor claim from a student element (e.g. a pasted copy)', () => {
    const forged = ink('s2', { customData: { author: 'tutor' } });
    const r = guardTutor([tutorImage(), tutorText(), forged], canonical);
    expect(r.scene!.find((e) => e.id === 's2')!.customData).toMatchObject({ author: 'student' });
  });

  it('never touches student ink, even erased or undone ink drawn over a tutor element', () => {
    const over = { x: 64, y: 72, width: 200, height: 40 }; // exactly over the formula
    const r = guardTutor(
      [tutorImage(), tutorText(), ink('s1', { ...over, isDeleted: true }), ink('s3', over)],
      canonical,
    );
    expect(r.scene).toBeNull();
  });

  it('detects an in-place mutation of the scene element (canonical copies are clones)', () => {
    const live = tutorImage();
    const canonicalLive = canon(live, tutorText());
    live.locked = false; // what mutateElement would do
    const r = guardTutor([live, tutorText()], canonicalLive);
    expect(r.restored).toEqual(['t2']);
  });
});
