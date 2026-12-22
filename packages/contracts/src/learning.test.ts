import { describe, expect, it } from 'vitest';
import { NumberTolerance } from './board.js';
import {
  invalidConceptsFiles,
  invalidPlanFiles,
  sampleConceptsFile,
  samplePlanFile,
  sampleReviewItems,
} from './fixtures/learning.js';
import {
  CONCEPT_EDGE_RELATIONS,
  CONCEPT_STATES,
  ConceptEdge,
  ConceptEdgeRelation,
  ConceptState,
  ConceptsFile,
  Confidence,
  CoursePlanFile,
  NumberReviewItem,
  PLAN_ITEM_STATUSES,
  PlanItemStatus,
  ReviewItem,
} from './learning.js';
import { NumberMicroTask } from './lesson.js';

describe('ConceptsFile (concepts.json)', () => {
  it('accepts a valid concept graph with sources and dependencies', () => {
    const parsed = ConceptsFile.parse(sampleConceptsFile);
    expect(parsed.concepts).toHaveLength(3);
    expect(parsed.edges).toHaveLength(2);
    expect(parsed.edges.map((e) => e.relation)).toEqual(['prerequisite', 'related']);
  });

  it('defaults ConceptEdge.relation to "prerequisite"', () => {
    const edge = ConceptEdge.parse({ from: 'concept-a', to: 'concept-b' });
    expect(edge.relation).toBe('prerequisite');
  });

  it('rejects duplicate edges between the same endpoints even when relation differs', () => {
    const result = ConceptsFile.safeParse({
      ...sampleConceptsFile,
      edges: [
        { from: 'concept-a', to: 'concept-b', relation: 'prerequisite' },
        { from: 'concept-a', to: 'concept-b', relation: 'related' },
      ],
    });
    expect(result.success).toBe(false);
  });

  for (const [name, graph] of Object.entries(invalidConceptsFiles)) {
    it(`rejects invalid concept graph: ${name}`, () => {
      expect(ConceptsFile.safeParse(graph).success).toBe(false);
    });
  }
});

describe('CoursePlanFile (plan.json)', () => {
  it('supports ordering, skip, status, locked passed items, and deadline links', () => {
    const parsed = CoursePlanFile.parse(samplePlanFile);
    expect(parsed.topics).toHaveLength(3);
    expect(parsed.topics.map((t) => t.order)).toEqual([0, 1, 2]);
    expect(parsed.topics.map((t) => t.status)).toEqual(['done', 'skipped', 'pending']);
    expect(parsed.topics[0]?.locked).toBe(true);
    expect(parsed.topics[0]?.lessons[0]?.locked).toBe(true);
    expect(parsed.topics[1]?.skippedReason).toBeDefined();
    expect(parsed.topics[2]?.deadlineId).toBe('dl-midterm');
    expect(parsed.topics[2]?.lessons[0]?.deadlineId).toBe('dl-hw1');
    expect(parsed.deadlines.map((d) => d.source)).toEqual(['moodle', 'manual']);
  });

  for (const [name, plan] of Object.entries(invalidPlanFiles)) {
    it(`rejects invalid plan: ${name}`, () => {
      expect(CoursePlanFile.safeParse(plan).success).toBe(false);
    });
  }
});

describe('learning vocabulary enums', () => {
  it('matches SPEC and CONTRACT-04 enum values', () => {
    expect(ConceptState.options).toEqual(['new', 'learning', 'mastered', 'fading']);
    expect([...CONCEPT_STATES]).toEqual(['new', 'learning', 'mastered', 'fading']);
    expect(ConceptEdgeRelation.options).toEqual(['prerequisite', 'related']);
    expect([...CONCEPT_EDGE_RELATIONS]).toEqual(['prerequisite', 'related']);
    expect(Confidence.options).toEqual(['confident', 'unsure', 'guessing']);
    expect(PlanItemStatus.options).toEqual(['pending', 'done', 'skipped']);
    expect([...PLAN_ITEM_STATUSES]).toEqual(['pending', 'done', 'skipped']);
  });
});

describe('ReviewItem', () => {
  it('accepts all four check types', () => {
    for (const item of sampleReviewItems) {
      expect(ReviewItem.safeParse(item).success).toBe(true);
    }
  });

  it('supports optional tolerance sharing NumberTolerance with NumberMicroTask', () => {
    const numberItem = sampleReviewItems.find((item) => item.check === 'number');
    expect(numberItem).toBeDefined();
    if (!numberItem || numberItem.check !== 'number') return;

    // Legacy payloads without tolerance still parse.
    expect(NumberReviewItem.parse(numberItem).tolerance).toBeUndefined();
    expect(NumberReviewItem.parse({ ...numberItem, tolerance: 0 }).tolerance).toBe(0);
    expect(NumberReviewItem.parse({ ...numberItem, tolerance: 0.05 }).tolerance).toBe(0.05);
    expect(ReviewItem.safeParse({ ...numberItem, tolerance: 0.1 }).success).toBe(true);

    // Invalid tolerance values are rejected.
    for (const badTolerance of [-0.01, Number.NaN, Number.POSITIVE_INFINITY, '0.1']) {
      expect(NumberReviewItem.safeParse({ ...numberItem, tolerance: badTolerance }).success).toBe(
        false,
      );
    }

    // Both schemas reuse the exact same shared NumberTolerance atom.
    expect(NumberReviewItem.shape.tolerance.unwrap()).toBe(NumberTolerance);
    expect(NumberMicroTask.shape.tolerance.unwrap()).toBe(NumberTolerance);

    // Stored schema has no model tolerance cap (cap is enforced on MCP input schemas only).
    expect(
      NumberReviewItem.safeParse({
        ...numberItem,
        tolerance: 100,
        expectedAnswer: { check: 'number', value: 10 },
      }).success,
    ).toBe(true);
    expect(
      NumberReviewItem.safeParse({
        ...numberItem,
        tolerance: 5,
        expectedAnswer: { check: 'number', value: 0 },
      }).success,
    ).toBe(true);
  });
});
