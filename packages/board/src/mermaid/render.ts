// Mermaid itself (BOARD-11): a lazy chunk, loaded with the first Mermaid diagram of a session.
import mermaid, { type MermaidConfig } from 'mermaid';
import { diagramFontCss, DIAGRAM_FONT, loadDiagramFont } from './fonts';
import { MAX_MERMAID_CHARS, MAX_MERMAID_EDGES, mermaidError } from './source';
import { sealSvg, type MermaidSvg } from './svg';

/** Mermaid's name of the type → what the model writes. Only types the self-test draws. */
const MERMAID_TYPES: Readonly<Record<string, string>> = {
  'flowchart-v2': 'flowchart',
  flowchart: 'graph',
  sequence: 'sequenceDiagram',
  gantt: 'gantt',
  er: 'erDiagram',
  stateDiagram: 'stateDiagram-v2',
  state: 'stateDiagram',
  pie: 'pie',
};
const TYPE_NAMES = Object.values(MERMAID_TYPES).join(', ');

const INK = '#1e1e1e';
/** Light enough for dark labels; neighbours differ in hue. */
const PIE = [
  '#b2d8a8',
  '#ffd8a8',
  '#a5d8ff',
  '#fcc2d7',
  '#ffec99',
  '#d0bfff',
  '#96f2d7',
  '#ffc9c9',
  '#bac8ff',
  '#d8f5a2',
  '#eebefa',
  '#dee2e6',
];
const size = { useMaxWidth: false } as const;
const SETTINGS: MermaidConfig = {
  startOnLoad: false,
  securityLevel: 'strict',
  suppressErrorRendering: true,
  htmlLabels: false,
  maxTextSize: MAX_MERMAID_CHARS + 100,
  maxEdges: MAX_MERMAID_EDGES,
  deterministicIds: true,
  deterministicIDSeed: 'tutor',
  handDrawnSeed: 1,
  look: 'classic',
  layout: 'dagre',
  logLevel: 'fatal',
  // One light picture: Excalidraw's dark theme inverts it, the snapshot stays light.
  theme: 'base',
  fontFamily: `"${DIAGRAM_FONT}", sans-serif`,
  themeVariables: {
    darkMode: false,
    background: '#ffffff',
    primaryColor: '#eef3ea',
    primaryTextColor: INK,
    primaryBorderColor: INK,
    lineColor: INK,
    textColor: INK,
    fontSize: '16px',
    clusterBkg: '#ffffff',
    clusterBorder: '#868e96',
    pieOpacity: '1',
    pieStrokeWidth: '1.5px',
    pieOuterStrokeWidth: '1.5px',
    ...Object.fromEntries(PIE.map((colour, i) => [`pie${i + 1}`, colour])),
  },
  flowchart: { ...size, htmlLabels: false, subGraphTitleMargin: { top: 4, bottom: 20 } },
  sequence: size,
  gantt: { ...size, useWidth: 640, fontSize: 14, sectionFontSize: 14, barHeight: 26, barGap: 6 },
  er: size,
  state: size,
  pie: size,
};

/** Set again for every picture: Excalidraw has a Mermaid dialog that shares this instance. */
const configure = () =>
  mermaid.initialize({
    ...SETTINGS,
    // Nothing in a text may change a setting, even if a configuration block slipped through.
    secure: Object.keys({ ...mermaid.mermaidAPI.defaultConfig, ...SETTINGS, themeCSS: '' }),
  });

interface GanttTask {
  readonly raw?: {
    readonly startTime?: { readonly startData?: string };
    readonly endTime?: { readonly data?: string };
  };
  readonly id?: string;
}

const relativeDate = () =>
  mermaidError(
    'relative_date',
    'give the first Gantt task a start date and refer only to tasks that exist.',
  );

/** Without a date of its own a Gantt task starts "today": another picture every day. */
async function checkGanttDates(code: string): Promise<void> {
  let tasks: GanttTask[];
  try {
    const diagram = await mermaid.mermaidAPI.getDiagramFromText(code);
    tasks = (diagram.db as unknown as { getTasks(): GanttTask[] }).getTasks();
  } catch (error) {
    // Mermaid reads the end of a task before the first one.
    throw error instanceof TypeError ? relativeDate() : syntaxError(error);
  }
  const ids = new Set(tasks.map((t) => t.id));
  const dangling = (ref: string | undefined) => {
    const list = /^(?:after|until)\s+(.+)$/.exec(ref?.trim() ?? '')?.[1];
    return list !== undefined && !list.split(/\s+/).some((id) => ids.has(id));
  };
  const relative = tasks.some(
    ({ raw }) => dangling(raw?.startTime?.startData) || dangling(raw?.endTime?.data),
  );
  if (relative) throw relativeDate();
}

/** Line of a parse error; the parser's own words quote the text and are not passed on. */
function syntaxError(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  if (text.startsWith('Invalid date')) {
    return mermaidError('syntax', 'a date does not match dateFormat.');
  }
  if (text.startsWith('Edge limit')) {
    return mermaidError('too_large', `more than ${MAX_MERMAID_EDGES} arrows; split the diagram.`);
  }
  const found = /line\s*:?\s*(\d+)/i.exec(text)?.[1];
  const line = found === undefined ? undefined : Number(found);
  return mermaidError(
    'syntax',
    line === undefined ? 'the text does not parse.' : `the text does not parse near line ${line}.`,
    line === undefined ? {} : { line },
  );
}

export async function renderMermaid(code: string, id: string): Promise<MermaidSvg> {
  await loadDiagramFont();
  configure();
  let type: string;
  try {
    type = mermaid.detectType(code);
  } catch {
    throw mermaidError('type', `the first line must name the type: ${TYPE_NAMES}.`);
  }
  if (!Object.hasOwn(MERMAID_TYPES, type)) {
    throw mermaidError('type', `this type is not supported; use one of: ${TYPE_NAMES}.`);
  }
  try {
    await mermaid.parse(code);
  } catch (error) {
    throw syntaxError(error);
  }
  let source = code;
  if (type === 'gantt') {
    await checkGanttDates(code);
    // The line of today would move every day.
    source = `${code}\ntodayMarker off`;
  }

  // Mermaid measures in the page: out of sight, but laid out.
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText =
    'position:fixed;left:-10000px;top:0;width:1200px;visibility:hidden;pointer-events:none';
  const tooltips = new Set(document.querySelectorAll('.mermaidTooltip'));
  document.body.append(host);
  try {
    let raw: string;
    try {
      raw = (await mermaid.render(id, source, host)).svg;
    } catch (error) {
      throw syntaxError(error);
    }
    return sealSvg(raw, diagramFontCss(code));
  } finally {
    host.remove();
    for (const tip of document.querySelectorAll('.mermaidTooltip')) {
      if (!tooltips.has(tip)) tip.remove();
    }
  }
}
