// Course chat channels (CONTRACT-12). SHELL-11 replaces these with the chat host; until then every
// call is refused and no model session is started.
import { IpcError, type InvokeHandlers } from './ipc.js';

export function unimplementedChatHandlers(): Pick<
  InvokeHandlers,
  'chat:send' | 'chat:reset' | 'chat:cancel'
> {
  const refuse = (): never => {
    throw new IpcError('not_implemented', 'course chat is not implemented yet');
  };
  return { 'chat:send': refuse, 'chat:reset': refuse, 'chat:cancel': refuse };
}
