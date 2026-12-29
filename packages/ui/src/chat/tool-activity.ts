// What the student is told about the tools of the tutor: never a name, only what the tutor is
// doing now and, if the turn ended without something, what is missing.
import { isMcpToolName, type McpToolName, type ToolIdentity } from '@tutor/contracts';

export type Activity = 'working' | 'board' | 'materials';
/** What the lesson lacks when a tool did not do its work. */
export type Loss = 'board' | 'materials' | 'saving';

/** A failed task or verdict is told by the lesson itself, so it has no loss here. */
const TOOLS: Record<McpToolName, { activity?: Activity; loss?: Loss }> = {
  board_add_frame: { activity: 'board', loss: 'board' },
  board_add_text: { activity: 'board', loss: 'board' },
  board_add_curve: { activity: 'board', loss: 'board' },
  board_add_series: { activity: 'board', loss: 'board' },
  board_add_slide: { activity: 'board', loss: 'board' },
  board_add_image: { activity: 'board', loss: 'board' },
  board_add_diagram: { activity: 'board', loss: 'board' },
  board_annotate: { activity: 'board', loss: 'board' },
  board_correct_step: { activity: 'board', loss: 'board' },
  board_add_answer_frame: { activity: 'board' },
  search_materials: { activity: 'materials', loss: 'materials' },
  read_material: { activity: 'materials', loss: 'materials' },
  get_slide_image: { activity: 'materials', loss: 'materials' },
  submit_verdict: {},
  lesson_get_state: {},
  lesson_set_stage: {},
  lesson_save_summary: { loss: 'saving' },
  lesson_set_micro_task: {},
  learner_get_state: {},
  learner_record_misconception: {},
  concepts_save: { loss: 'saving' },
  plan_save: { loss: 'saving' },
  review_items_save: { loss: 'saving' },
};

/** The tool calls of one turn. */
export class TurnTools {
  readonly #names = new Map<string, McpToolName>();
  /** Tools whose last finished call failed: a tutor that tries again and succeeds lost nothing. */
  readonly #failed = new Set<McpToolName>();

  started(callId: string, identity: ToolIdentity | null): Activity {
    const name = identity?.toolName;
    if (name === undefined || !isMcpToolName(name)) return 'working';
    this.#names.set(callId, name);
    return TOOLS[name].activity ?? 'working';
  }

  finished(callId: string, ok: boolean): void {
    const name = this.#names.get(callId);
    if (name === undefined) return;
    if (ok) this.#failed.delete(name);
    else this.#failed.add(name);
  }

  /** What the turn ended without, each once; the next turn starts anew. */
  takeLosses(): Loss[] {
    const losses = new Set([...this.#failed].flatMap((name) => TOOLS[name].loss ?? []));
    this.clear();
    return [...losses];
  }

  clear(): void {
    this.#names.clear();
    this.#failed.clear();
  }
}
