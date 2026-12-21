// Fixtures for the board contract. Consumers (board, mcp-server, testkit) may import them too.

/**
 * JSON examples from the primitives table in docs/SPEC.md («Дошка: примітиви і layout-рушій»),
 * copied verbatim. The only substitution: the `"<id>"` placeholder of the annotation example
 * becomes a real element id (`frame-1`), since `<`/`>` are not valid id characters.
 */
export const specExamples = {
  frame: '{"frame":"Крок 2: зсув попиту"}',
  text: '{"text":"Y = C + I + G","latex":true}',
  curve: '{"curve":"demand","shift":{"from":0,"to":20}}',
  series: '{"series":"inflation","country":"UA","years":[2015,2025]}',
  slide: '{"slide":"lecture5.pdf","page":12}',
  image: '{"image":"query","license":"free"}',
  diagram: '{"diagram":"mermaid","src":"..."}',
  annotation: '{"annotate":"frame-1","kind":"arrow"}',
} as const;

/** Further valid primitives covering optional fields and the answer frame. */
export const validPrimitives: Record<string, unknown> = {
  'text without latex': { text: 'Попит падає, коли ціна росте' },
  'curve without shift': { curve: 'supply' },
  'curve with micro id and negative shift': {
    curve: 'marginal-cost',
    shift: { from: 10, to: -5.5 },
  },
  'series single year': { series: 'policy_rate', country: 'EU', years: [2020, 2020] },
  'slide in subfolder': { slide: 'week3/lecture5.pdf', page: 1 },
  'blocks diagram': {
    diagram: 'blocks',
    blocks: [
      { id: 'g', label: 'G ↑' },
      { id: 'ad', label: 'AD → вправо' },
    ],
    arrows: [{ from: 'g', to: 'ad', label: 'мультиплікатор' }],
  },
  'blocks diagram without arrows': { diagram: 'blocks', blocks: [{ id: 'a', label: 'A' }] },
  'highlight with label': { annotate: 'el_42', kind: 'highlight', label: 'ось тут' },
  'answer: number': { answer: 'task-1', check: 'number', unit: '%' },
  'answer: direction': {
    answer: 'task-2',
    check: 'direction',
    directions: ['left', 'right', 'none'],
  },
  'answer: choice': {
    answer: 'lesson-3:task-4',
    check: 'choice',
    options: [
      { id: 'a', label: 'Рух уздовж кривої' },
      { id: 'b', label: 'Зсув кривої' },
    ],
  },
  'answer: freehand': { answer: 'task-5', check: 'freehand' },
};

/** Invalid primitives that every boundary must reject. */
export const invalidPrimitives: Record<string, unknown> = {
  'empty object': {},
  'not an object': 'frame',
  'unknown primitive key': { circle: 'x' },
  'two primitive keys': { frame: 'A', text: 'B' },
  'coordinates smuggled in': { frame: 'A', x: 10, y: 20 },
  'empty frame title': { frame: '   ' },
  'latex not boolean': { text: 'Y', latex: 'yes' },
  'curve id with spaces': { curve: 'Demand Curve' },
  'curve shift missing to': { curve: 'demand', shift: { from: 0 } },
  'curve shift infinite': { curve: 'demand', shift: { from: 0, to: Infinity } },
  'series lowercase country': { series: 'inflation', country: 'ua', years: [2015, 2025] },
  'series reversed years': { series: 'inflation', country: 'UA', years: [2025, 2015] },
  'series fractional year': { series: 'inflation', country: 'UA', years: [2015.5, 2025] },
  'series one year': { series: 'inflation', country: 'UA', years: [2015] },
  'slide page zero': { slide: 'lecture5.pdf', page: 0 },
  'slide absolute path': { slide: '/etc/passwd', page: 1 },
  'slide windows path': { slide: 'C:\\Users\\me\\a.pdf', page: 1 },
  'slide path traversal': { slide: '../other-course/lecture.pdf', page: 1 },
  'image non-free license': { image: 'query', license: 'cc-by-nc' },
  'image without license': { image: 'query' },
  'diagram unknown format': { diagram: 'plantuml', src: '@startuml' },
  'mermaid empty src': { diagram: 'mermaid', src: '' },
  'blocks arrow to unknown block': {
    diagram: 'blocks',
    blocks: [{ id: 'a', label: 'A' }],
    arrows: [{ from: 'a', to: 'b' }],
  },
  'blocks duplicate ids': {
    diagram: 'blocks',
    blocks: [
      { id: 'a', label: 'A' },
      { id: 'a', label: 'B' },
    ],
  },
  'annotation placeholder id': { annotate: '<id>', kind: 'arrow' },
  'annotation unknown kind': { annotate: 'frame-1', kind: 'circle' },
  'answer unknown check': { answer: 'task-1', check: 'essay' },
  'answer choice single option': {
    answer: 'task-1',
    check: 'choice',
    options: [{ id: 'a', label: 'A' }],
  },
  'answer choice duplicate options': {
    answer: 'task-1',
    check: 'choice',
    options: [
      { id: 'a', label: 'A' },
      { id: 'a', label: 'B' },
    ],
  },
  'answer direction duplicates': {
    answer: 'task-1',
    check: 'direction',
    directions: ['left', 'left'],
  },
  'answer leaks correct value': { answer: 'task-1', check: 'number', correct: 42 },
};
