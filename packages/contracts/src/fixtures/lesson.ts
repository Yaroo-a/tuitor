// Fixtures for the lesson contract. Consumers (lesson, checkers, board, testkit) may import them.
// Contains zero hardcoded course names, URLs, or personal paths.
import type { LessonTemplate, MicroTask, Verdict } from '../lesson.js';

/** Default 5-stage lesson template following docs/SPEC.md («Сценарій уроку і шаблони методу»). */
export const defaultLessonTemplate: LessonTemplate = {
  schemaVersion: 1,
  id: 'default',
  name: 'Дефолтний шаблон уроку',
  description:
    'Пʼять етапів: Recap понять, що згасають, загальна картина, наскрізний кейс із мікрозадачами, живі графіки та підсумок з анонсом наступного уроку.',
  mode: 'standard',
  allowQuestionsAnytime: true,
  stages: [
    {
      id: 'recap',
      title: 'Recap',
      goal: 'Коротко пригадати 2–3 поняття, що згасають, і зробити місток до нової теми.',
      actions: [
        {
          id: 'recap-tasks',
          kind: 'recap_tasks',
          instruction: 'Дай 2–3 мікрозадачі з понять, що згасають (вибраних кодом).',
          repeat: { min: 2, max: 3 },
        },
        {
          id: 'recap-bridge',
          kind: 'bridge_to_topic',
          instruction: 'Поясни звʼязок між повтореними поняттями та новою темою.',
        },
      ],
      questionMoments: [
        {
          id: 'recap-check',
          trigger: 'after_action',
          afterActionId: 'recap-tasks',
          promptHint: 'Переважно формати, що перевіряються кодом.',
          checkTypes: ['number', 'direction', 'choice'],
          count: { min: 2, max: 3 },
        },
      ],
    },
    {
      id: 'overview',
      title: 'Загальна картина',
      goal: 'Пояснити, що це за тема, як вона вписується в курс і навіщо потрібна.',
      actions: [
        {
          id: 'overview-explain',
          kind: 'explain_overview',
          instruction: 'Окресли ключову ідею теми й мотивацію на короткому прикладі.',
        },
      ],
      questionMoments: [
        {
          id: 'overview-questions',
          trigger: 'anytime',
          promptHint: 'Студент може перепитати про контекст або терміни у будь-який момент.',
        },
      ],
    },
    {
      id: 'case',
      title: 'Наскрізний кейс крок за кроком',
      goal: 'Провести студента через серію кроків: теорія, приклад, нюанси і мікрозадача після кожного кроку.',
      repeatable: true,
      actions: [
        {
          id: 'case-theory',
          kind: 'present_theory',
          instruction: 'Поясни теорію поточного кроку на дошці (текст, формула або схема).',
        },
        {
          id: 'case-example',
          kind: 'show_example',
          instruction: 'Покажи конкретний приклад для цього кроку.',
        },
        {
          id: 'case-nuances',
          kind: 'highlight_nuances',
          instruction: 'Зверни увагу на нюанси та типові пастки.',
        },
      ],
      questionMoments: [
        {
          id: 'case-check',
          trigger: 'after_nuances',
          promptHint:
            'Дай одну мікрозадачу одразу після розбору кроку і додай фрейм відповіді поруч із фреймом кроку.',
          checkTypes: ['number', 'direction', 'choice', 'freehand'],
          count: { min: 1, max: 1 },
        },
      ],
    },
    {
      id: 'live_graphs',
      title: 'Живі графіки',
      goal: 'Закріпити інтуїцію на реальних даних та анімованих зміщеннях кривих.',
      actions: [
        {
          id: 'graphs-data',
          kind: 'show_live_data',
          instruction: 'Додай ряд реальних даних через інструмент дошки (числа тягне застосунок).',
        },
        {
          id: 'graphs-animate',
          kind: 'animate_curve',
          instruction: 'Програй анімоване зміщення кривої для ілюстрації шоку або зміни параметра.',
        },
      ],
      questionMoments: [
        {
          id: 'graphs-predict',
          trigger: 'after_action',
          afterActionId: 'graphs-data',
          promptHint: 'Попроси передбачити напрямок зміни перед анімацією.',
          checkTypes: ['direction', 'choice'],
          count: { min: 1, max: 2 },
        },
      ],
    },
    {
      id: 'summary',
      title: 'Підсумок',
      goal: 'Підбити 3 ключові тези уроку і дати короткий анонс наступного.',
      actions: [
        {
          id: 'summary-points',
          kind: 'summarize',
          instruction: 'Сформулюй короткий підсумок («це, це і це») і збережи його.',
        },
        {
          id: 'summary-preview',
          kind: 'preview_next',
          instruction: 'Дай короткий анонс наступного уроку з плану курсу.',
        },
      ],
      questionMoments: [
        {
          id: 'summary-wrap',
          trigger: 'stage_end',
          promptHint: 'Перевір, чи залишилися питання перед завершенням уроку.',
        },
      ],
    },
  ],
};

export const validMicroTasks: Record<string, MicroTask> = {
  number: {
    id: 'task-num-1',
    conceptId: 'concept-a',
    prompt: 'Compute the equilibrium quantity when P = 10.',
    check: 'number',
    unit: 'units',
    tolerance: 0.01,
    expectedAnswer: { check: 'number', value: 25 },
    hints: [
      { level: 'hint', text: 'Substitute P into the demand equation.' },
      { level: 'direction', text: 'Solve the linear equation for Q.' },
      { level: 'solved_step', text: 'Q = 45 - 2 * 10 = 25.' },
    ],
  },
  direction: {
    id: 'task-dir-1',
    conceptId: 'concept-b',
    prompt: 'Which way does the curve shift after a positive shock?',
    check: 'direction',
    directions: ['left', 'right', 'none'],
    expectedAnswer: { check: 'direction', value: 'right' },
  },
  choice: {
    id: 'task-choice-1',
    conceptId: 'concept-a',
    prompt: 'Select the statement describing a shift.',
    check: 'choice',
    options: [
      { id: 'a', label: 'Movement along the curve' },
      { id: 'b', label: 'Shift of the entire curve' },
    ],
    expectedAnswer: { check: 'choice', optionId: 'b' },
  },
  freehand: {
    id: 'task-free-1',
    conceptId: 'concept-c',
    prompt: 'Sketch the adjustment diagram and label the new equilibrium.',
    check: 'freehand',
    rubric: 'Both curves labelled; shift direction and new equilibrium marked clearly.',
  },
};

export const invalidMicroTasks: Record<string, unknown> = {
  'number missing expectedAnswer': {
    id: 'task-bad-1',
    conceptId: 'concept-a',
    prompt: 'Compute X.',
    check: 'number',
  },
  'number negative tolerance': {
    id: 'task-bad-2',
    conceptId: 'concept-a',
    prompt: 'Compute X.',
    check: 'number',
    tolerance: -0.1,
    expectedAnswer: { check: 'number', value: 1 },
  },
  'direction duplicates': {
    id: 'task-bad-3',
    conceptId: 'concept-a',
    prompt: 'Pick direction.',
    check: 'direction',
    directions: ['left', 'left'],
    expectedAnswer: { check: 'direction', value: 'left' },
  },
  'direction answer not offered': {
    id: 'task-bad-4',
    conceptId: 'concept-a',
    prompt: 'Pick direction.',
    check: 'direction',
    directions: ['left', 'right'],
    expectedAnswer: { check: 'direction', value: 'up' },
  },
  'choice answer missing from options': {
    id: 'task-bad-5',
    conceptId: 'concept-a',
    prompt: 'Pick option.',
    check: 'choice',
    options: [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ],
    expectedAnswer: { check: 'choice', optionId: 'z' },
  },
  'choice duplicate option ids': {
    id: 'task-bad-6',
    conceptId: 'concept-a',
    prompt: 'Pick option.',
    check: 'choice',
    options: [
      { id: 'a', label: 'A' },
      { id: 'a', label: 'B' },
    ],
    expectedAnswer: { check: 'choice', optionId: 'a' },
  },
  'freehand forbids expectedAnswer': {
    id: 'task-bad-7',
    conceptId: 'concept-a',
    prompt: 'Draw the graph.',
    check: 'freehand',
    expectedAnswer: { check: 'number', value: 1 },
  },
  'hints out of order': {
    id: 'task-bad-8',
    conceptId: 'concept-a',
    prompt: 'Compute X.',
    check: 'number',
    expectedAnswer: { check: 'number', value: 5 },
    hints: [
      { level: 'direction', text: 'First step.' },
      { level: 'hint', text: 'Lighter hint after direction.' },
    ],
  },
  'duplicate hint level': {
    id: 'task-bad-9',
    conceptId: 'concept-a',
    prompt: 'Compute X.',
    check: 'number',
    expectedAnswer: { check: 'number', value: 5 },
    hints: [
      { level: 'hint', text: 'Hint 1.' },
      { level: 'hint', text: 'Hint 2.' },
    ],
  },
};

export const validVerdicts: Record<string, Verdict> = {
  'code checked correct': {
    taskId: 'task-num-1',
    status: 'correct',
    summary: 'Exact value matches.',
    checkedBy: 'code',
    nextHintAvailable: false,
  },
  'model checked partial with region and whole-frame comment': {
    taskId: 'task-free-1',
    frameId: 'answer-1',
    status: 'partial',
    summary: 'Direction is right; fix the axis label.',
    comments: [
      {
        text: 'Swap these two labels.',
        region: { x: 0.1, y: 0.2, width: 0.3, height: 0.2 },
      },
      {
        text: 'Overall layout is clear.',
      },
    ],
    checkedBy: 'model',
    nextHintAvailable: true,
  },
};

export const invalidVerdicts: Record<string, unknown> = {
  'region exceeds right edge': {
    taskId: 'task-free-1',
    status: 'wrong',
    summary: 'Check the graph.',
    checkedBy: 'model',
    comments: [{ text: 'Here', region: { x: 0.8, y: 0.1, width: 0.4, height: 0.2 } }],
  },
  'region zero width': {
    taskId: 'task-free-1',
    status: 'wrong',
    summary: 'Check the graph.',
    checkedBy: 'model',
    comments: [{ text: 'Here', region: { x: 0.2, y: 0.2, width: 0, height: 0.2 } }],
  },
  'unknown status': {
    taskId: 'task-num-1',
    status: 'maybe',
    summary: 'Not sure.',
    checkedBy: 'code',
  },
  'extra coordinate field': {
    taskId: 'task-free-1',
    status: 'wrong',
    summary: 'Wrong.',
    checkedBy: 'model',
    x: 100,
  },
};

export const invalidLessonTemplates: Record<string, unknown> = {
  'allowQuestionsAnytime false': {
    ...defaultLessonTemplate,
    allowQuestionsAnytime: false,
  },
  'duplicate stage ids': {
    ...defaultLessonTemplate,
    stages: [defaultLessonTemplate.stages[0], defaultLessonTemplate.stages[0]],
  },
  'after_action missing afterActionId': {
    ...defaultLessonTemplate,
    stages: [
      {
        id: 'recap',
        title: 'Recap',
        goal: 'Goal',
        actions: [{ id: 'a1', kind: 'recap_tasks', instruction: 'Do recap' }],
        questionMoments: [{ id: 'q1', trigger: 'after_action' }],
      },
    ],
  },
  'unknown afterActionId': {
    ...defaultLessonTemplate,
    stages: [
      {
        id: 'recap',
        title: 'Recap',
        goal: 'Goal',
        actions: [{ id: 'a1', kind: 'recap_tasks', instruction: 'Do recap' }],
        questionMoments: [{ id: 'q1', trigger: 'after_action', afterActionId: 'missing' }],
      },
    ],
  },
  'duplicate checkTypes in moment': {
    ...defaultLessonTemplate,
    stages: [
      {
        id: 'recap',
        title: 'Recap',
        goal: 'Goal',
        actions: [{ id: 'a1', kind: 'recap_tasks', instruction: 'Do recap' }],
        questionMoments: [{ id: 'q1', trigger: 'stage_end', checkTypes: ['number', 'number'] }],
      },
    ],
  },
  'reversed repeat range': {
    ...defaultLessonTemplate,
    stages: [
      {
        id: 'recap',
        title: 'Recap',
        goal: 'Goal',
        actions: [
          {
            id: 'a1',
            kind: 'recap_tasks',
            instruction: 'Do recap',
            repeat: { min: 4, max: 2 },
          },
        ],
        questionMoments: [],
      },
    ],
  },
  'empty stages': {
    ...defaultLessonTemplate,
    stages: [],
  },
};
