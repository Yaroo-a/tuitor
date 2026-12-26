// `window:text-scale` (SHELL-22). Refused until main measures the scale; the board then uses 1.
import { IpcError, type InvokeHandlers } from './ipc.js';

export function unimplementedWindowHandlers(): Pick<InvokeHandlers, 'window:text-scale'> {
  return {
    'window:text-scale': () => {
      throw new IpcError('not_implemented', 'the text scale is not measured yet');
    },
  };
}
