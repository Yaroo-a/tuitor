// What the app has actually learnt about its connections. Nothing is asked for or probed: the
// provider comes from the config, the rest from events main sends anyway and from the outcome of
// the student's own lesson start. Unknown is shown as unknown.
import type { AgentEventPayload, AppEvent, ProviderId } from '@tutor/contracts';
import type { TutorApi } from '../theme/bridge';

export type AgentStatus =
  'unknown' | 'connected' | 'auth_required' | 'limit' | 'exited' | 'start_failed';

export interface ConnectionState {
  provider: ProviderId | null;
  agent: AgentStatus;
  moodleLogin: boolean;
}

export class ConnectionStore {
  #state: ConnectionState = { provider: null, agent: 'unknown', moodleLogin: false };
  readonly #listeners = new Set<() => void>();
  readonly #api: TutorApi | undefined;

  constructor(api: TutorApi | undefined) {
    this.#api = api;
  }

  readonly getState = (): ConnectionState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  connect(): () => void {
    const api = this.#api;
    if (!api) return () => undefined;
    let cancelled = false;
    api
      .invoke('config:get', {})
      .then((config) => {
        if (!cancelled) this.#set({ provider: config.provider });
      })
      .catch((error: unknown) => console.error('config:get failed', error));
    const offAgent = api.on('agent:event', (payload) => this.#onAgent(payload));
    const offApp = api.on('app:event', (event) => this.#onApp(event));
    return () => {
      cancelled = true;
      offAgent();
      offApp();
    };
  }

  /** A lesson session was opened: the agent answered. */
  sessionOpened(): void {
    this.#set({ agent: 'connected' });
  }

  /** No session could be opened. Why is not known here, unless the agent said it. */
  startFailed(): void {
    if (this.#state.agent === 'unknown' || this.#state.agent === 'connected') {
      this.#set({ agent: 'start_failed' });
    }
  }

  /** The session was closed by the student; a problem that was reported stays. */
  sessionClosed(): void {
    if (this.#state.agent === 'connected') this.#set({ agent: 'unknown' });
  }

  #onAgent({ event }: AgentEventPayload): void {
    if (event.type === 'auth_required') this.#set({ agent: 'auth_required' });
    if (event.type === 'process_exit' && this.#state.agent === 'connected') {
      this.#set({ agent: 'exited' });
    }
  }

  #onApp(event: AppEvent): void {
    if (event.type === 'limit_reached') this.#set({ agent: 'limit' });
    if (event.type === 'moodle_relogin_required') this.#set({ moodleLogin: true });
    if (event.type === 'sync_done' && event.errorCount === 0) this.#set({ moodleLogin: false });
  }

  #set(patch: Partial<ConnectionState>): void {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }
}
