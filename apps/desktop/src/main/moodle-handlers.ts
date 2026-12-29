// `moodle:*` (CONTRACT-14, ADR 0027). Refused until SHELL-17 signs in: no state is made up here.
import { IpcError, type InvokeHandlers } from './ipc.js';

type MoodleChannel = Extract<keyof InvokeHandlers, `moodle:${string}`>;

export function unimplementedMoodleHandlers(): Pick<InvokeHandlers, MoodleChannel> {
  const refuse = (): never => {
    throw new IpcError('not_implemented', 'Moodle sign-in is not implemented yet');
  };
  return {
    'moodle:status': refuse,
    'moodle:sign-in': refuse,
    'moodle:paste-link': refuse,
    'moodle:cancel': refuse,
    'moodle:sign-out': refuse,
    'moodle:courses': refuse,
  };
}
