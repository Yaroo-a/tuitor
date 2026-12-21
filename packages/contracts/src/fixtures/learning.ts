// Fixtures for the learning contract (`concepts.json`, `plan.json`, review items).
// All identifiers and paths are generic placeholders (no hardcoded courses, URLs, or subjects).
import type { ConceptsFile, CoursePlanFile, ReviewItem } from '../learning.js';

export const sampleConceptsFile: ConceptsFile = {
  schemaVersion: 1,
  courseId: 'course-1',
  version: 1,
  concepts: [
    {
      id: 'concept-a',
      title: 'Concept A',
      description: 'Foundational concept introduced in lecture 1.',
      sources: ['slides/lecture1.pdf'],
    },
    {
      id: 'concept-b',
      title: 'Concept B',
      description: 'Builds directly on Concept A.',
      sources: ['slides/lecture2.pdf', 'transcripts/lecture2.txt'],
    },
    {
      id: 'concept-c',
      title: 'Concept C',
      description: 'Applied concept linking A and B.',
      sources: ['assignments/hw1.pdf'],
    },
  ],
  edges: [
    { from: 'concept-a', to: 'concept-b', relation: 'prerequisite' },
    { from: 'concept-b', to: 'concept-c', relation: 'related' },
  ],
};

/**
 * Sample `plan.json` demonstrating:
 * - topic and lesson ordering (`order`)
 * - statuses: `done`, `skipped`, `pending`
 * - `locked: true` for completed items
 * - topic skipping with `skippedReason`
 * - deadline links (`moodle` and `manual` sources)
 */
export const samplePlanFile: CoursePlanFile = {
  schemaVersion: 1,
  courseId: 'course-1',
  version: 2,
  syllabusPath: 'syllabus.pdf',
  deadlines: [
    {
      id: 'dl-hw1',
      title: 'Assignment 1',
      kind: 'assignment',
      source: 'moodle',
      dueDate: '2027-01-10',
    },
    {
      id: 'dl-midterm',
      title: 'Midterm exam',
      kind: 'midterm',
      source: 'manual',
      dueDate: '2027-02-01',
    },
  ],
  topics: [
    {
      id: 'topic-1',
      title: 'Topic 1: Foundations',
      conceptIds: ['concept-a'],
      order: 0,
      status: 'done',
      locked: true,
      lessons: [
        {
          id: 'plan-lesson-1',
          title: 'Lesson 1: Introduction',
          conceptIds: ['concept-a'],
          order: 0,
          status: 'done',
          locked: true,
          materialRefs: ['slides/lecture1.pdf'],
          lessonId: 'lesson-1',
        },
      ],
    },
    {
      id: 'topic-2',
      title: 'Topic 2: Optional review',
      conceptIds: ['concept-a'],
      order: 1,
      status: 'skipped',
      locked: false,
      skippedReason: 'Already covered in prerequisite course.',
      lessons: [],
    },
    {
      id: 'topic-3',
      title: 'Topic 3: Core mechanisms',
      conceptIds: ['concept-b', 'concept-c'],
      order: 2,
      status: 'pending',
      locked: false,
      deadlineId: 'dl-midterm',
      lessons: [
        {
          id: 'plan-lesson-2',
          title: 'Lesson 2: Building Concept B',
          conceptIds: ['concept-b'],
          order: 0,
          status: 'pending',
          locked: false,
          deadlineId: 'dl-hw1',
          materialRefs: ['slides/lecture2.pdf'],
        },
        {
          id: 'plan-lesson-3',
          title: 'Lesson 3: Applying Concept C',
          conceptIds: ['concept-c'],
          order: 1,
          status: 'pending',
          locked: false,
          deadlineId: 'dl-midterm',
          materialRefs: ['assignments/hw1.pdf'],
        },
      ],
    },
  ],
};

export const invalidConceptsFiles: Record<string, unknown> = {
  'duplicate concept id': {
    ...sampleConceptsFile,
    concepts: [
      { id: 'concept-a', title: 'First' },
      { id: 'concept-a', title: 'Duplicate' },
    ],
    edges: [],
  },
  'self-loop edge': {
    ...sampleConceptsFile,
    edges: [{ from: 'concept-a', to: 'concept-a', relation: 'prerequisite' }],
  },
  'unknown edge endpoint': {
    ...sampleConceptsFile,
    edges: [{ from: 'concept-a', to: 'missing-concept', relation: 'prerequisite' }],
  },
  'duplicate edge (default relation)': {
    ...sampleConceptsFile,
    edges: [
      { from: 'concept-a', to: 'concept-b' },
      { from: 'concept-a', to: 'concept-b' },
    ],
  },
  'duplicate edge (default vs explicit prerequisite)': {
    ...sampleConceptsFile,
    edges: [
      { from: 'concept-a', to: 'concept-b' },
      { from: 'concept-a', to: 'concept-b', relation: 'prerequisite' },
    ],
  },
  'duplicate edge (same explicit relation)': {
    ...sampleConceptsFile,
    edges: [
      { from: 'concept-a', to: 'concept-b', relation: 'related' },
      { from: 'concept-a', to: 'concept-b', relation: 'related' },
    ],
  },
  'duplicate edge (different relations)': {
    ...sampleConceptsFile,
    edges: [
      { from: 'concept-a', to: 'concept-b', relation: 'prerequisite' },
      { from: 'concept-a', to: 'concept-b', relation: 'related' },
    ],
  },
  'invalid edge relation': {
    ...sampleConceptsFile,
    edges: [{ from: 'concept-a', to: 'concept-b', relation: 'causes' }],
  },
  'path traversal in source': {
    ...sampleConceptsFile,
    concepts: [{ id: 'concept-a', title: 'A', sources: ['../secret.pdf'] }],
    edges: [],
  },
  'URL scheme in source': {
    ...sampleConceptsFile,
    concepts: [{ id: 'concept-a', title: 'A', sources: ['file:///etc/passwd'] }],
    edges: [],
  },
};

export const invalidPlanFiles: Record<string, unknown> = {
  'duplicate topic order': {
    ...samplePlanFile,
    topics: [
      {
        id: 'topic-a',
        title: 'A',
        conceptIds: [],
        order: 0,
        status: 'pending',
        locked: false,
        lessons: [],
      },
      {
        id: 'topic-b',
        title: 'B',
        conceptIds: [],
        order: 0,
        status: 'pending',
        locked: false,
        lessons: [],
      },
    ],
  },
  'duplicate lesson order inside topic': {
    ...samplePlanFile,
    topics: [
      {
        id: 'topic-a',
        title: 'A',
        conceptIds: ['concept-a'],
        order: 0,
        status: 'pending',
        locked: false,
        lessons: [
          {
            id: 'l-1',
            title: 'L1',
            conceptIds: ['concept-a'],
            order: 0,
            status: 'pending',
            locked: false,
          },
          {
            id: 'l-2',
            title: 'L2',
            conceptIds: ['concept-a'],
            order: 0,
            status: 'pending',
            locked: false,
          },
        ],
      },
    ],
  },
  'duplicate lesson id across topics': {
    ...samplePlanFile,
    topics: [
      {
        id: 'topic-a',
        title: 'A',
        conceptIds: [],
        order: 0,
        status: 'pending',
        locked: false,
        lessons: [
          {
            id: 'shared-lesson',
            title: 'L1',
            conceptIds: [],
            order: 0,
            status: 'pending',
            locked: false,
          },
        ],
      },
      {
        id: 'topic-b',
        title: 'B',
        conceptIds: [],
        order: 1,
        status: 'pending',
        locked: false,
        lessons: [
          {
            id: 'shared-lesson',
            title: 'L2',
            conceptIds: [],
            order: 0,
            status: 'pending',
            locked: false,
          },
        ],
      },
    ],
  },
  'unknown deadlineId on topic': {
    ...samplePlanFile,
    topics: [
      {
        id: 'topic-a',
        title: 'A',
        conceptIds: [],
        order: 0,
        status: 'pending',
        locked: false,
        deadlineId: 'missing-dl',
        lessons: [],
      },
    ],
  },
  'unknown deadlineId on lesson': {
    ...samplePlanFile,
    topics: [
      {
        id: 'topic-a',
        title: 'A',
        conceptIds: [],
        order: 0,
        status: 'pending',
        locked: false,
        lessons: [
          {
            id: 'l-1',
            title: 'L1',
            conceptIds: [],
            order: 0,
            status: 'pending',
            locked: false,
            deadlineId: 'missing-dl',
          },
        ],
      },
    ],
  },
  'skippedReason on non-skipped topic': {
    ...samplePlanFile,
    topics: [
      {
        id: 'topic-a',
        title: 'A',
        conceptIds: [],
        order: 0,
        status: 'pending',
        locked: false,
        skippedReason: 'Should fail.',
        lessons: [],
      },
    ],
  },
  'invalid status': {
    ...samplePlanFile,
    topics: [
      {
        id: 'topic-a',
        title: 'A',
        conceptIds: [],
        order: 0,
        status: 'in_progress',
        locked: false,
        lessons: [],
      },
    ],
  },
  'duplicate topic id': {
    ...samplePlanFile,
    topics: [
      {
        id: 'shared-topic',
        title: 'A',
        conceptIds: [],
        order: 0,
        status: 'pending',
        locked: false,
        lessons: [],
      },
      {
        id: 'shared-topic',
        title: 'B',
        conceptIds: [],
        order: 1,
        status: 'pending',
        locked: false,
        lessons: [],
      },
    ],
  },
  'lesson id collides with own topic id': {
    ...samplePlanFile,
    topics: [
      {
        id: 'shared-id',
        title: 'A',
        conceptIds: [],
        order: 0,
        status: 'pending',
        locked: false,
        lessons: [
          {
            id: 'shared-id',
            title: 'L1',
            conceptIds: [],
            order: 0,
            status: 'pending',
            locked: false,
          },
        ],
      },
    ],
  },
  'lesson id collides with another topic id': {
    ...samplePlanFile,
    topics: [
      {
        id: 'topic-a',
        title: 'A',
        conceptIds: [],
        order: 0,
        status: 'pending',
        locked: false,
        lessons: [],
      },
      {
        id: 'topic-b',
        title: 'B',
        conceptIds: [],
        order: 1,
        status: 'pending',
        locked: false,
        lessons: [
          {
            id: 'topic-a',
            title: 'L1',
            conceptIds: [],
            order: 0,
            status: 'pending',
            locked: false,
          },
        ],
      },
    ],
  },
  'topic id collides with earlier lesson id': {
    ...samplePlanFile,
    topics: [
      {
        id: 'topic-a',
        title: 'A',
        conceptIds: [],
        order: 0,
        status: 'pending',
        locked: false,
        lessons: [
          {
            id: 'shared-id',
            title: 'L1',
            conceptIds: [],
            order: 0,
            status: 'pending',
            locked: false,
          },
        ],
      },
      {
        id: 'shared-id',
        title: 'B',
        conceptIds: [],
        order: 1,
        status: 'pending',
        locked: false,
        lessons: [],
      },
    ],
  },
  'deadlineDate rejected on topic': {
    ...samplePlanFile,
    topics: [
      {
        id: 'topic-a',
        title: 'A',
        conceptIds: [],
        order: 0,
        status: 'pending',
        locked: false,
        deadlineId: 'dl-midterm',
        deadlineDate: '2027-02-01',
        lessons: [],
      },
    ],
  },
  'deadlineDate rejected on lesson': {
    ...samplePlanFile,
    topics: [
      {
        id: 'topic-a',
        title: 'A',
        conceptIds: [],
        order: 0,
        status: 'pending',
        locked: false,
        lessons: [
          {
            id: 'l-1',
            title: 'L1',
            conceptIds: [],
            order: 0,
            status: 'pending',
            locked: false,
            deadlineId: 'dl-hw1',
            deadlineDate: '2027-01-10',
          },
        ],
      },
    ],
  },
  'unknown field on plan root': {
    ...samplePlanFile,
    extra: true,
  },
};

export const sampleReviewItems: ReviewItem[] = [
  {
    id: 'rev-1',
    conceptId: 'concept-a',
    format: 'quick_calc',
    check: 'number',
    prompt: 'Compute the value.',
    estimatedSeconds: 45,
    unit: '%',
    expectedAnswer: { check: 'number', value: 12.5 },
  },
  {
    id: 'rev-2',
    conceptId: 'concept-b',
    format: 'predict',
    check: 'direction',
    prompt: 'Predict the shift.',
    estimatedSeconds: 30,
    directions: ['left', 'right'],
    expectedAnswer: { check: 'direction', value: 'left' },
  },
  {
    id: 'rev-3',
    conceptId: 'concept-b',
    format: 'find_error',
    check: 'choice',
    prompt: 'Select the error.',
    estimatedSeconds: 60,
    options: [
      { id: 'a', label: 'Label A' },
      { id: 'b', label: 'Label B' },
    ],
    expectedAnswer: { check: 'choice', optionId: 'a' },
  },
  {
    id: 'rev-4',
    conceptId: 'concept-c',
    format: 'draw_from_memory',
    check: 'freehand',
    prompt: 'Draw the diagram from memory.',
    estimatedSeconds: 180,
  },
];
