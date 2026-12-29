// Fixtures for the MCP tool catalog contract. Consumers (mcp-server, testkit) may import them.
// All identifiers are generic placeholders (no real course names, URLs, or personal paths).
import type { McpToolName } from '../mcp.js';

export const validToolInputs: Record<McpToolName, unknown> = {
  board_add_frame: { element: { frame: 'Step 1: overview' } },
  board_add_text: { frameId: 'frame-1', element: { text: 'Y = C + I + G', latex: true } },
  board_add_curve: {
    frameId: 'frame-1',
    element: { curve: 'demand', shift: { from: 0, to: 10 } },
  },
  board_add_series: {
    frameId: 'frame-1',
    element: { series: 'inflation', country: 'UA', years: [2015, 2025] },
  },
  board_add_slide: { frameId: 'frame-1', element: { slide: 'lecture1.pdf', page: 3 } },
  board_add_image: { frameId: 'frame-1', element: { image: 'supply curve', license: 'free' } },
  board_add_diagram: {
    frameId: 'frame-1',
    element: {
      diagram: 'blocks',
      blocks: [
        { id: 'a', label: 'Shock' },
        { id: 'b', label: 'Response' },
      ],
      arrows: [{ from: 'a', to: 'b', label: 'causes' }],
    },
  },
  board_annotate: { annotate: 'el-1', kind: 'arrow', label: 'focus here' },
  board_correct_step: {
    id: 'text-1',
    element: { text: 'Y = C + I + G + NX', latex: true },
    affectedTaskId: 'task-1',
  },
  board_add_answer_frame: {
    frameId: 'frame-1',
    element: {
      answer: 'task-1',
      check: 'choice',
      options: [
        { id: 'a', label: 'Option A' },
        { id: 'b', label: 'Option B' },
      ],
    },
  },
  submit_verdict: {
    taskId: 'task-1',
    frameId: 'answer-1',
    status: 'partial',
    summary: 'Direction is right; explain why the slope stays constant.',
    comments: [
      {
        text: 'Check the label on the axis.',
        region: { x: 0.1, y: 0.2, width: 0.3, height: 0.25 },
      },
      {
        text: 'Good overall structure.',
      },
    ],
  },
  search_materials: {
    query: 'equilibrium shift',
    courseId: 'course-1',
    kinds: ['slide', 'transcript'],
    limit: 5,
  },
  read_material: {
    path: 'slides/lecture1.pdf',
    courseId: 'course-1',
    page: 2,
    offset: 0,
    maxChars: 4000,
  },
  get_slide_image: {
    slide: 'slides/lecture1.pdf',
    page: 2,
    courseId: 'course-1',
  },
  lesson_get_state: { lessonId: 'lesson-1' },
  lesson_set_stage: {
    lessonId: 'lesson-1',
    stageId: 'case',
    completedStageSummary: 'Student understood the main idea.',
  },
  lesson_save_summary: {
    lessonId: 'lesson-1',
    summary: 'Covered shifts vs movement along a curve.',
    keyTakeaways: ['Price moves along the curve', 'Non-price factors shift the curve'],
    nextLessonPreview: 'Next: equilibrium adjustments.',
    coveredConceptIds: ['concept-a', 'concept-b'],
  },
  lesson_set_micro_task: {
    lessonId: 'lesson-1',
    task: {
      id: 'task-num-1',
      conceptId: 'concept-a',
      prompt: 'Compute equilibrium quantity when P = 10.',
      check: 'number',
      unit: 'units',
      tolerance: 0.5,
      expectedAnswer: { check: 'number', value: 25 },
      hints: [
        { level: 'hint', text: 'Substitute P into demand.' },
        { level: 'direction', text: 'Solve for Q.' },
        { level: 'solved_step', text: 'Q = 45 - 2 * 10 = 25.' },
      ],
    },
  },
  learner_get_state: {
    courseId: 'course-1',
    conceptIds: ['concept-a'],
    includeMisconceptions: true,
  },
  learner_record_misconception: {
    courseId: 'course-1',
    conceptId: 'concept-a',
    description: 'Confused movement along a curve with a curve shift.',
    taskId: 'task-1',
  },
  concepts_save: {
    courseId: 'course-1',
    version: 1,
    concepts: [
      { id: 'concept-a', title: 'Concept A', sources: ['slides/lecture1.pdf'] },
      { id: 'concept-b', title: 'Concept B' },
    ],
    edges: [{ from: 'concept-a', to: 'concept-b' }],
  },
  plan_save: {
    courseId: 'course-1',
    version: 1,
    items: [
      {
        id: 'item-1',
        topic: 'Topic 1',
        conceptIds: ['concept-a'],
        lessonTitle: 'Lesson 1',
        order: 0,
      },
      {
        id: 'item-2',
        topic: 'Topic 2',
        conceptIds: ['concept-b'],
        order: 1,
        deadline: '2027-01-15',
      },
    ],
  },
  review_items_save: {
    courseId: 'course-1',
    items: [
      {
        id: 'rev-1',
        conceptId: 'concept-a',
        format: 'predict',
        check: 'direction',
        prompt: 'Which way does the curve shift?',
        estimatedSeconds: 45,
        directions: ['left', 'right', 'none'],
        expectedAnswer: { check: 'direction', value: 'right' },
      },
      {
        id: 'rev-2',
        conceptId: 'concept-b',
        format: 'quick_calc',
        check: 'number',
        prompt: 'Compute the equilibrium price.',
        estimatedSeconds: 60,
        unit: 'UAH',
        expectedAnswer: { check: 'number', value: 42 },
      },
      {
        id: 'rev-3',
        conceptId: 'concept-a',
        format: 'find_error',
        check: 'choice',
        prompt: 'Which statement is wrong?',
        estimatedSeconds: 45,
        options: [
          { id: 'a', label: 'Option A' },
          { id: 'b', label: 'Option B' },
        ],
        expectedAnswer: { check: 'choice', optionId: 'b' },
      },
      {
        id: 'rev-4',
        conceptId: 'concept-b',
        format: 'draw_from_memory',
        check: 'freehand',
        prompt: 'Sketch the diagram from memory.',
        estimatedSeconds: 180,
      },
    ],
  },
};

export const validToolOutputs: Record<McpToolName, unknown> = {
  board_add_frame: { id: 'frame-1' },
  board_add_text: { id: 'text-1' },
  board_add_curve: { id: 'curve-1' },
  board_add_series: { id: 'series-1' },
  board_add_slide: { id: 'slide-1' },
  board_add_image: { id: 'img-1' },
  board_add_diagram: { id: 'diag-1' },
  board_annotate: { id: 'ann-1' },
  board_add_answer_frame: { id: 'answer-1' },
  board_correct_step: { id: 'text-1' },
  submit_verdict: {
    accepted: true,
    taskId: 'task-1',
    status: 'partial',
    recordedEvidence: true,
  },
  search_materials: {
    results: [
      {
        path: 'slides/lecture1.pdf',
        kind: 'slide',
        page: 2,
        title: 'Lecture 1',
        snippet: '...equilibrium shift...',
        score: 0.92,
      },
    ],
    total: 1,
  },
  read_material: {
    path: 'slides/lecture1.pdf',
    content: 'Slide text content.',
    page: 2,
    totalPages: 20,
    truncated: false,
  },
  get_slide_image: {
    material: 'slides/lecture1.pdf',
    page: 2,
    width: 1280,
    height: 720,
    mimeType: 'image/png',
  },
  lesson_get_state: {
    lessonId: 'lesson-1',
    courseId: 'course-1',
    templateId: 'default',
    status: 'active',
    currentStage: 'case',
    stages: [
      { id: 'recap', title: 'Recap', completed: true },
      { id: 'case', title: 'Case', completed: false },
    ],
    activeMicroTaskId: 'task-1',
    currentHintLevel: 'none',
    lastConfidence: 'unsure',
  },
  lesson_set_stage: {
    lessonId: 'lesson-1',
    previousStage: 'overview',
    currentStage: 'case',
    status: 'active',
  },
  lesson_save_summary: {
    lessonId: 'lesson-1',
    saved: true,
    status: 'completed',
  },
  lesson_set_micro_task: {
    taskId: 'task-num-1',
    check: 'number',
  },
  learner_get_state: {
    courseId: 'course-1',
    concepts: [
      {
        conceptId: 'concept-a',
        title: 'Concept A',
        state: 'learning',
        understanding: 65,
        retrievability: 0.88,
        nextReviewDate: '2026-12-25',
      },
    ],
    weakConceptIds: ['concept-a'],
    fadingConceptIds: [],
    misconceptions: [
      {
        id: 'mis-1',
        conceptId: 'concept-a',
        description: 'Confused movement with shift.',
        taskId: 'task-1',
        confidence: 'confident',
      },
    ],
  },
  learner_record_misconception: {
    id: 'mis-1',
    conceptId: 'concept-a',
    recorded: true,
  },
  concepts_save: {
    saved: true,
    courseId: 'course-1',
    conceptCount: 2,
    edgeCount: 1,
  },
  plan_save: {
    saved: true,
    courseId: 'course-1',
    itemCount: 2,
    lockedCount: 1,
    items: [
      {
        id: 'item-1',
        topic: 'Topic 1',
        conceptIds: ['concept-a'],
        lessonTitle: 'Lesson 1',
        order: 0,
        status: 'done',
        locked: true,
      },
      {
        id: 'item-2',
        topic: 'Topic 2',
        conceptIds: ['concept-b'],
        order: 1,
        status: 'pending',
        locked: false,
        deadline: '2027-01-15',
      },
    ],
  },
  review_items_save: {
    saved: true,
    courseId: 'course-1',
    savedCount: 4,
    codeCheckedCount: 3,
  },
};

export const invalidToolInputs: Array<{ tool: McpToolName; caseName: string; input: unknown }> = [
  {
    tool: 'board_correct_step',
    caseName: 'rejects coordinates',
    input: { id: 'text-1', element: { text: 'Fixed' }, x: 10, y: 20 },
  },
  {
    tool: 'board_correct_step',
    caseName: 'rejects an answer frame',
    input: { id: 'answer-1', element: { answer: 'task-1', check: 'freehand' } },
  },
  {
    tool: 'lesson_set_stage',
    caseName: 'rejects skipping the target stage',
    input: { lessonId: 'l-1', stageId: 'case', skipped: [{ stageId: 'case', reason: 'x' }] },
  },
  {
    tool: 'board_add_frame',
    caseName: 'rejects extra coordinates',
    input: { element: { frame: 'Step 1', x: 10, y: 20 } },
  },
  {
    tool: 'board_add_text',
    caseName: 'requires frameId',
    input: { element: { text: 'Missing frame id' } },
  },
  {
    tool: 'board_add_series',
    caseName: 'rejects reversed years',
    input: {
      frameId: 'frame-1',
      element: { series: 'inflation', country: 'UA', years: [2025, 2015] },
    },
  },
  {
    tool: 'board_add_diagram',
    caseName: 'rejects unknown arrow target',
    input: {
      frameId: 'frame-1',
      element: {
        diagram: 'blocks',
        blocks: [{ id: 'a', label: 'A' }],
        arrows: [{ from: 'a', to: 'missing' }],
      },
    },
  },
  {
    tool: 'board_add_answer_frame',
    caseName: 'rejects leaking correct answer',
    input: {
      frameId: 'frame-1',
      element: { answer: 'task-1', check: 'number', correct: 42 },
    },
  },
  {
    tool: 'submit_verdict',
    caseName: 'rejects region outside [0, 1]',
    input: {
      taskId: 'task-1',
      status: 'wrong',
      summary: 'Check again.',
      comments: [{ text: 'Here', region: { x: 0.8, y: 0.2, width: 0.5, height: 0.2 } }],
    },
  },
  {
    tool: 'submit_verdict',
    caseName: 'rejects checkType (freehand only)',
    input: {
      taskId: 'task-1',
      checkType: 'number',
      status: 'wrong',
      summary: 'Wrong number.',
    },
  },
  {
    tool: 'submit_verdict',
    caseName: 'rejects structured answer',
    input: {
      taskId: 'task-1',
      status: 'correct',
      summary: 'Good.',
      answer: { check: 'number', value: 42 },
    },
  },
  {
    tool: 'submit_verdict',
    caseName: 'rejects nextHintAvailable',
    input: {
      taskId: 'task-1',
      status: 'wrong',
      summary: 'Try again.',
      nextHintAvailable: true,
    },
  },
  {
    tool: 'read_material',
    caseName: 'rejects path traversal',
    input: { path: '../other-course/secret.txt' },
  },
  {
    tool: 'read_material',
    caseName: 'rejects NUL byte in path',
    input: { path: 'slides/lecture1\0.pdf' },
  },
  {
    tool: 'read_material',
    caseName: 'rejects file: URL scheme',
    input: { path: 'file:///etc/passwd' },
  },
  {
    tool: 'read_material',
    caseName: 'rejects http: URL scheme',
    input: { path: 'http://127.0.0.1/slide.pdf' },
  },
  {
    tool: 'get_slide_image',
    caseName: 'rejects absolute path',
    input: { slide: '/etc/passwd', page: 1 },
  },
  {
    tool: 'get_slide_image',
    caseName: 'rejects file: scheme without slash',
    input: { slide: 'file:slides/lecture1.pdf', page: 1 },
  },
  {
    tool: 'learner_record_misconception',
    caseName: 'rejects app-owned confidence field',
    input: {
      courseId: 'course-1',
      conceptId: 'concept-a',
      description: 'Confused movement with shift.',
      confidence: 'confident',
    },
  },
  {
    tool: 'concepts_save',
    caseName: 'rejects self-loop edge',
    input: {
      courseId: 'course-1',
      version: 1,
      concepts: [{ id: 'concept-a', title: 'Concept A' }],
      edges: [{ from: 'concept-a', to: 'concept-a' }],
    },
  },
  {
    tool: 'concepts_save',
    caseName: 'rejects duplicate edges',
    input: {
      courseId: 'course-1',
      version: 1,
      concepts: [
        { id: 'concept-a', title: 'Concept A' },
        { id: 'concept-b', title: 'Concept B' },
      ],
      edges: [
        { from: 'concept-a', to: 'concept-b' },
        { from: 'concept-a', to: 'concept-b', relation: 'prerequisite' },
      ],
    },
  },
  {
    tool: 'concepts_save',
    caseName: 'rejects duplicate edges with different relations',
    input: {
      courseId: 'course-1',
      version: 1,
      concepts: [
        { id: 'concept-a', title: 'Concept A' },
        { id: 'concept-b', title: 'Concept B' },
      ],
      edges: [
        { from: 'concept-a', to: 'concept-b', relation: 'prerequisite' },
        { from: 'concept-a', to: 'concept-b', relation: 'related' },
      ],
    },
  },
  {
    tool: 'concepts_save',
    caseName: 'rejects duplicate concept ids',
    input: {
      courseId: 'course-1',
      version: 1,
      concepts: [
        { id: 'concept-a', title: 'First' },
        { id: 'concept-a', title: 'Second' },
      ],
      edges: [],
    },
  },
  {
    tool: 'concepts_save',
    caseName: 'rejects URL scheme in concept source',
    input: {
      courseId: 'course-1',
      version: 1,
      concepts: [{ id: 'concept-a', title: 'Concept A', sources: ['file:///etc/passwd'] }],
      edges: [],
    },
  },
  {
    tool: 'plan_save',
    caseName: 'rejects duplicate order values',
    input: {
      courseId: 'course-1',
      version: 1,
      items: [
        { id: 'item-1', topic: 'T1', conceptIds: [], order: 0 },
        { id: 'item-2', topic: 'T2', conceptIds: [], order: 0 },
      ],
    },
  },
  {
    tool: 'plan_save',
    caseName: 'rejects app-owned locked field',
    input: {
      courseId: 'course-1',
      version: 1,
      items: [{ id: 'item-1', topic: 'T1', conceptIds: [], order: 0, locked: false }],
    },
  },
  {
    tool: 'plan_save',
    caseName: 'rejects app-owned status field',
    input: {
      courseId: 'course-1',
      version: 1,
      items: [{ id: 'item-1', topic: 'T1', conceptIds: [], order: 0, status: 'done' }],
    },
  },
  {
    tool: 'review_items_save',
    caseName: 'rejects expectedAnswer on freehand item',
    input: {
      courseId: 'course-1',
      items: [
        {
          id: 'rev-1',
          conceptId: 'concept-a',
          format: 'draw_from_memory',
          check: 'freehand',
          prompt: 'Draw it.',
          estimatedSeconds: 120,
          expectedAnswer: { check: 'number', value: 1 },
        },
      ],
    },
  },
  {
    tool: 'review_items_save',
    caseName: 'rejects number item missing expectedAnswer',
    input: {
      courseId: 'course-1',
      items: [
        {
          id: 'rev-1',
          conceptId: 'concept-a',
          format: 'quick_calc',
          check: 'number',
          prompt: 'Calculate Y.',
          estimatedSeconds: 60,
        },
      ],
    },
  },
  {
    tool: 'review_items_save',
    caseName: 'rejects direction item missing directions',
    input: {
      courseId: 'course-1',
      items: [
        {
          id: 'rev-1',
          conceptId: 'concept-a',
          format: 'predict',
          check: 'direction',
          prompt: 'Which way?',
          estimatedSeconds: 45,
          expectedAnswer: { check: 'direction', value: 'left' },
        },
      ],
    },
  },
  {
    tool: 'review_items_save',
    caseName: 'rejects direction expectedAnswer not in directions',
    input: {
      courseId: 'course-1',
      items: [
        {
          id: 'rev-1',
          conceptId: 'concept-a',
          format: 'predict',
          check: 'direction',
          prompt: 'Which way?',
          estimatedSeconds: 45,
          directions: ['left', 'right'],
          expectedAnswer: { check: 'direction', value: 'none' },
        },
      ],
    },
  },
  {
    tool: 'review_items_save',
    caseName: 'rejects duplicate directions',
    input: {
      courseId: 'course-1',
      items: [
        {
          id: 'rev-1',
          conceptId: 'concept-a',
          format: 'predict',
          check: 'direction',
          prompt: 'Which way?',
          estimatedSeconds: 45,
          directions: ['left', 'left'],
          expectedAnswer: { check: 'direction', value: 'left' },
        },
      ],
    },
  },
  {
    tool: 'review_items_save',
    caseName: 'rejects choice item missing options',
    input: {
      courseId: 'course-1',
      items: [
        {
          id: 'rev-1',
          conceptId: 'concept-a',
          format: 'find_error',
          check: 'choice',
          prompt: 'Pick one.',
          estimatedSeconds: 60,
          expectedAnswer: { check: 'choice', optionId: 'a' },
        },
      ],
    },
  },
  {
    tool: 'review_items_save',
    caseName: 'rejects choice expectedAnswer missing from options',
    input: {
      courseId: 'course-1',
      items: [
        {
          id: 'rev-1',
          conceptId: 'concept-a',
          format: 'find_error',
          check: 'choice',
          prompt: 'Pick one.',
          estimatedSeconds: 60,
          options: [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' },
          ],
          expectedAnswer: { check: 'choice', optionId: 'z' },
        },
      ],
    },
  },
  {
    tool: 'review_items_save',
    caseName: 'rejects tolerance above 25% of |expected|',
    input: {
      courseId: 'course-1',
      items: [
        {
          id: 'rev-1',
          conceptId: 'concept-a',
          format: 'quick_calc',
          check: 'number',
          prompt: 'Compute X.',
          estimatedSeconds: 60,
          tolerance: 25.01,
          expectedAnswer: { check: 'number', value: 100 },
        },
      ],
    },
  },
  {
    tool: 'review_items_save',
    caseName: 'rejects tolerance above 0.5 when expected is 0',
    input: {
      courseId: 'course-1',
      items: [
        {
          id: 'rev-1',
          conceptId: 'concept-a',
          format: 'quick_calc',
          check: 'number',
          prompt: 'Compute X.',
          estimatedSeconds: 60,
          tolerance: 0.51,
          expectedAnswer: { check: 'number', value: 0 },
        },
      ],
    },
  },
  {
    tool: 'lesson_set_micro_task',
    caseName: 'rejects tolerance above 25% of |expected|',
    input: {
      task: {
        id: 'task-1',
        conceptId: 'concept-a',
        prompt: 'Compute X.',
        check: 'number',
        tolerance: 25.01,
        expectedAnswer: { check: 'number', value: -100 },
      },
    },
  },
  {
    tool: 'lesson_set_micro_task',
    caseName: 'rejects tolerance above 0.5 when expected is 0',
    input: {
      task: {
        id: 'task-1',
        conceptId: 'concept-a',
        prompt: 'Compute X.',
        check: 'number',
        tolerance: 0.51,
        expectedAnswer: { check: 'number', value: 0 },
      },
    },
  },
  {
    tool: 'lesson_set_micro_task',
    caseName: 'rejects expectedAnswer on freehand task',
    input: {
      task: {
        id: 'task-free-bad',
        conceptId: 'concept-a',
        prompt: 'Draw it.',
        check: 'freehand',
        expectedAnswer: { check: 'number', value: 1 },
      },
    },
  },
];
