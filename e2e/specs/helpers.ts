// Moved from scripts/e2e/ (SHELL-03/08/09) by QA-02.
// Shared helpers of the desktop e2e: typed calls from the page, recorded pushes, process tree.
import { execFileSync } from 'node:child_process';
import type {
  AgentEventPayload,
  AgentTurnPayload,
  AppEvent,
  BoardCommandPushPayload,
  IpcInvokeChannelName,
  IpcRequest,
  IpcResponse,
  LessonViewState,
  PromptResult,
} from '@tutor/contracts';
import type { ScenarioInput } from '@tutor/testkit';
import type { TutorApp } from '@tutor/testkit/electron';

type Proc = { pid: number; ppid: number; args: string };

function processTable(): Proc[] {
  if (process.platform === 'win32') {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CommandLine)" }',
      ],
      { encoding: 'utf8' },
    );
    return parseTable(out);
  }
  return parseTable(execFileSync('ps', ['-A', '-o', 'pid=,ppid=,args='], { encoding: 'utf8' }));
}

/**
 * PowerShell ends lines with CRLF. An empty table is an error: with it `descendants` finds nothing
 * and `waitGone` reports every process as gone, so the checks would pass without checking.
 */
function parseTable(out: string): Proc[] {
  const table = out
    .split(/\r?\n/)
    .map((line) => /^\s*(\d+)\s+(\d+)\s?(.*)$/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), args: m[3] ?? '' }));
  if (table.length === 0) throw new Error('could not read the process table');
  return table;
}

/** Every process below `root` (children, grandchildren, ...). */
export function descendants(root: number): Proc[] {
  const table = processTable();
  const found: Proc[] = [];
  const queue = [root];
  while (queue.length) {
    const parent = queue.shift()!;
    for (const p of table) {
      if (p.ppid === parent && !found.some((f) => f.pid === p.pid)) {
        found.push(p);
        queue.push(p.pid);
      }
    }
  }
  return found;
}

function alive(pids: readonly number[]): number[] {
  const live = new Set(processTable().map((p) => p.pid));
  return pids.filter((pid) => live.has(pid));
}

export async function waitGone(pids: readonly number[], ms = 15_000): Promise<number[]> {
  const deadline = Date.now() + ms;
  let left = alive(pids);
  while (left.length && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
    left = alive(left);
  }
  return left;
}

/** Course of the e2e config; lessons start only for a configured course. */
export const COURSE = { id: 'e2e-course', title: 'Курс для e2e' };
export const courseConfig = { courses: [COURSE] };

/** Calls `window.tutor.invoke` in the page, like the UI does. */
export const invoke = <C extends IpcInvokeChannelName>(
  tutor: TutorApp,
  channel: C,
  request: IpcRequest<C>,
): Promise<IpcResponse<C>> =>
  tutor.page.evaluate(
    ({ channel, request }) =>
      (
        window as unknown as { tutor: { invoke(c: string, p: unknown): Promise<unknown> } }
      ).tutor.invoke(channel, request),
    { channel, request },
  ) as Promise<IpcResponse<C>>;

export const startLesson = (tutor: TutorApp, extra: { templateId?: string } = {}) =>
  invoke(tutor, 'lesson:start', { courseId: COURSE.id, ...extra });

export const prompt = (tutor: TutorApp, sessionId: string, text: string): Promise<PromptResult> =>
  invoke(tutor, 'agent:prompt', { sessionId, blocks: [{ type: 'text', text }] });

/**
 * Records every push in the page. With `answerBoard`, also answers `board:command` with a frame id
 * before the real <Board/> does.
 */
export async function recordPushes(tutor: TutorApp, answerBoard = false): Promise<void> {
  await tutor.page.evaluate((answerBoard) => {
    type Bridge = {
      on(channel: string, listener: (payload: unknown) => void): unknown;
      invoke(channel: string, payload: unknown): Promise<unknown>;
    };
    const w = window as unknown as {
      tutor: Bridge;
      __board: unknown[];
      __events: unknown[];
      __turns: unknown[];
      __app: unknown[];
      __lessons: unknown[];
    };
    w.__lessons = [];
    w.tutor.on('lesson:state', (payload) => w.__lessons.push(payload));
    w.__app = [];
    w.tutor.on('app:event', (payload) => w.__app.push(payload));
    w.__board = [];
    w.__events = [];
    w.__turns = [];
    w.tutor.on('agent:turn', (payload) => w.__turns.push(payload));
    w.tutor.on('agent:event', (payload) => w.__events.push(payload));
    w.tutor.on('board:command', (payload) => {
      w.__board.push(payload);
      if (!answerBoard) return;
      const { requestId } = payload as { requestId: string };
      void w.tutor.invoke('board:command-result', {
        requestId,
        result: { ok: true, data: { method: 'add', output: { id: 'frame-1' } } },
      });
    });
  }, answerBoard);
}

export const rendererState = (tutor: TutorApp) =>
  tutor.page.evaluate(() => {
    const w = window as unknown as {
      __board: unknown[];
      __events: unknown[];
      __turns: unknown[];
      __app: unknown[];
      __lessons: unknown[];
    };
    return {
      board: w.__board,
      events: w.__events,
      turns: w.__turns,
      app: w.__app,
      lessons: w.__lessons,
    };
  }) as Promise<{
    board: BoardCommandPushPayload[];
    events: AgentEventPayload[];
    turns: AgentTurnPayload[];
    app: AppEvent[];
    lessons: LessonViewState[];
  }>;

/**
 * The first turn of a lesson: the overview, without a task. It has to put text on the board, or the
 * lesson does not go on. Its frame is `t1` of a fresh board.
 */
export const overviewTurn: NonNullable<ScenarioInput['turns']>[number] = {
  steps: [
    {
      ...{ do: 'tool', server: 'tutor', name: 'board_add_frame' },
      input: { element: { frame: 'Загальна картина' } },
    },
    {
      ...{ do: 'tool', server: 'tutor', name: 'board_add_text' },
      input: {
        frameId: { $from: 'board_add_frame.id' },
        element: { text: 'Попит залежить від ціни' },
      },
    },
  ],
};

/** Starts a lesson and goes on to its first task; needs `recordPushes` and `overviewTurn`. */
export async function startCase(tutor: TutorApp) {
  const lesson = await startLesson(tutor);
  if (lesson.stageId !== 'overview') throw new Error('Expected the overview at lesson start');
  await tutor.page.waitForFunction((lessonId) => {
    const state = (window as unknown as { __lessons: LessonViewState[] }).__lessons.at(-1);
    return state?.lessonId === lessonId && state.controls?.includes('next');
  }, lesson.lessonId);
  const result = await invoke(tutor, 'lesson:next', {
    lessonId: lesson.lessonId,
    stageId: lesson.stageId,
    step: null,
  });
  if (!result.moved) throw new Error(`Cannot enter the case: ${result.reason}`);
  return lesson;
}
