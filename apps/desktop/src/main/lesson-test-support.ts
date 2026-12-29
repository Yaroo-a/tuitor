// Test-only: a `LessonHost` on a real `ServiceHost` with a fake agent session and a fake board.
import {
  AppConfig,
  AppEvent,
  LessonViewState,
  type LessonStartResponse,
  type AgentSession,
  type AgentTurnPayload,
  type BoardCommand,
  type BoardCommandResult,
  type PromptContentBlock,
  type PromptResult,
  type SessionEventListener,
} from '@tutor/contracts';
import { DEFAULT_PROMPTS_DIR, DEFAULT_TEMPLATES_DIR } from '@tutor/lesson';
import { vi } from 'vitest';
import { LessonHost, type LessonHostDeps } from './lesson-host.js';
import { createMemoryLogger } from './logger.js';
import { ServiceHost } from './service-host.js';

export const COURSE = { id: 'course-a', title: 'Курс А' };
export const config = AppConfig.parse({ courses: [COURSE] });

/** One turn at a time; the test ends each turn. `cancel` and `kill` end it too. */
export class FakeSession implements AgentSession {
  readonly providerId = 'antigravity' as const;
  capabilities = { imagePrompts: true } as AgentSession['capabilities'];
  readonly prompts: string[] = [];
  readonly blocks: (readonly PromptContentBlock[])[] = [];
  readonly listeners = new Set<SessionEventListener>();
  #end: ((result: PromptResult) => void) | null = null;
  constructor(readonly sessionId: string) {}
  prompt = (blocks: readonly PromptContentBlock[]): Promise<PromptResult> => {
    this.blocks.push(blocks);
    this.prompts.push(blocks.map((b) => (b.type === 'text' ? b.text : '[image]')).join('\n'));
    return new Promise((resolve) => (this.#end = resolve));
  };
  end(stopReason: PromptResult['stopReason'] = 'end_turn'): void {
    this.#end?.({ stopReason });
    this.#end = null;
  }
  cancel = vi.fn(() => {
    this.end('cancelled');
    return Promise.resolve();
  });
  kill = vi.fn(() => {
    this.end('killed');
    return Promise.resolve();
  });
  onEvent(listener: SessionEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  crash(): void {
    for (const l of [...this.listeners]) l({ type: 'process_exit', code: 1, signal: null });
    this.end('error');
  }
}

/** The explanation of the overview; drawn apart from the elements a test counts. */
const OVERVIEW_TEXT: BoardCommand = {
  method: 'add',
  input: { frameId: 'overview-frame', element: { text: 'Попит і пропозиція' } },
};

type Draw = { command: BoardCommand; timeoutMs: number | undefined };

export function createLessons(dir: string, overrides: Partial<LessonHostDeps> = {}) {
  const logger = createMemoryLogger();
  const sessions: FakeSession[] = [];
  const turns: AgentTurnPayload[] = [];
  const events: AppEvent[] = [];
  const states: LessonViewState[] = [];
  const drawn: Draw[] = [];
  const spawn = vi.fn(() => {
    const session = new FakeSession(`s${sessions.length + 1}`);
    sessions.push(session);
    return Promise.resolve(session);
  });
  const host = new ServiceHost({
    userDataDir: dir,
    getConfig: () => config,
    logger,
    openStorage: () => ({ close: () => undefined }),
    boardChannel: {
      listen: () => Promise.resolve('address'),
      openSession: () => 'token',
      revokeSession: () => undefined,
      close: () => Promise.resolve(),
    },
    mcpLaunch: { command: 'node', args: [] },
    createProvider: () => ({
      id: 'antigravity',
      capabilities: {} as never,
      getAuthStatus: () => Promise.resolve({ status: 'ok' }),
      spawn,
    }),
    createPermissionHandler: () => () => Promise.resolve('deny'),
    pushAgentEvent: () => undefined,
    pushAgentTurn: (p) => turns.push(p),
    cancelWaitMs: 20,
  });
  let ids = 0;
  const drawOnBoard: LessonHostDeps['drawOnBoard'] =
    overrides.drawOnBoard ??
    ((command, options) => {
      drawn.push({ command, timeoutMs: options?.timeoutMs });
      return Promise.resolve(added(`t${++ids}`));
    });
  const lessons = new LessonHost({
    host,
    getConfig: () => config,
    getTutorLanguage: () => 'uk',
    templatesDir: DEFAULT_TEMPLATES_DIR,
    promptsDir: DEFAULT_PROMPTS_DIR,
    pushState: (state) => states.push(LessonViewState.parse(state)),
    emitEvent: (event) => events.push(AppEvent.parse(event)),
    logger,
    ...overrides,
    drawOnBoard: (command, options) =>
      command === OVERVIEW_TEXT
        ? Promise.resolve(added('overview'))
        : drawOnBoard(command, options),
  });
  return { host, lessons, logger, sessions, spawn, turns, drawn, events, states };
}

export const added = (id: string): BoardCommandResult => ({
  ok: true,
  data: { method: 'add', output: { id } },
});
export const frame: BoardCommand = { method: 'add', input: { element: { frame: 'Крок 1' } } };
export const OPTIONS = [
  { id: 'a', label: 'Зросте' },
  { id: 'b', label: 'Впаде' },
];
export const answerFrame = (options = OPTIONS, taskId = 'task-1'): BoardCommand => ({
  method: 'add',
  input: { frameId: 't1', element: { answer: taskId, check: 'choice', options } },
});
export const choiceTask = (id = 'task-1') => ({
  task: {
    id,
    conceptId: 'demand',
    prompt: 'Що станеться з ціною?',
    check: 'choice',
    options: OPTIONS,
    expectedAnswer: { check: 'choice', optionId: 'a' },
    hints: [{ level: 'hint', text: 'Secret hint 7f3' }],
  },
});
export const setTask = (lessons: LessonHost, id?: string) =>
  lessons.handleTool('lesson_set_micro_task', choiceTask(id));
export const failure = (promise: Promise<unknown>): Promise<Error> =>
  promise.then(
    () => new Error('resolved'),
    (error: unknown) => error as Error,
  );
export const blocks = (text: string): PromptContentBlock[] => [{ type: 'text', text }];

/** The tutor explains the overview on the board and stops. */
export async function endOverview(made: ReturnType<typeof createLessons>): Promise<void> {
  const drawn = await made.lessons.handleBoardCommand(OVERVIEW_TEXT);
  if (!drawn.ok) throw new Error('the overview was not drawn');
  made.sessions.at(-1)!.end();
}

/** End the overview and ask for the first case step, as the student does. */
export async function beginCase(
  made: ReturnType<typeof createLessons>,
  lesson: LessonStartResponse,
): Promise<void> {
  await endOverview(made);
  await vi.waitFor(() => {
    if (made.states.at(-1)?.now !== 'read_step') throw new Error('Waiting for overview');
  });
  const { lessonId, stageId } = lesson;
  if (!made.lessons.next({ lessonId, stageId, step: null }).moved)
    throw new Error('Cannot start case');
}
