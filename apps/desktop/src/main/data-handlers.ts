// `data:*` (CONTRACT-14, ADR 0027). Refused until main runs `@tutor/data-sources`: a made-up series
// would be worse than none.
import { IpcError, type InvokeHandlers } from './ipc.js';

type DataChannel = Extract<keyof InvokeHandlers, `data:${string}`>;

export function unimplementedDataHandlers(): Pick<InvokeHandlers, DataChannel> {
  const refuse = (): never => {
    throw new IpcError('not_implemented', 'external data is not implemented yet');
  };
  return { 'data:series': refuse, 'data:image-search': refuse, 'data:image': refuse };
}
