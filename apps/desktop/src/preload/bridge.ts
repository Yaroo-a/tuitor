// Typed renderer API over the contract IPC registry (ADR 0010). No `electron` import here:
// `ipcRenderer` is injected, so the bridge is unit-tested without Electron.
//
// - Only registry channels of the right kind pass: `invoke` for invoke channels, `on` for push
//   channels. Requests are zod-validated before leaving the renderer, responses and push
//   payloads after arriving (main validates too — the boundary check that matters is in main).
// - The Electron event object is never handed to renderer code.
import {
  DROP_GRANT_CHANNEL,
  DropGrantResponse,
  ipcChannels,
  isIpcChannelName,
  parseIpcRequest,
  parseIpcResponse,
  type IpcInvokeChannelName,
  type IpcParseError,
  type IpcPushChannelName,
  type IpcRequest,
  type IpcResponse,
  type SourceGrant,
} from '@tutor/contracts';

export interface TutorBridge {
  readonly platform: string;
  invoke<C extends IpcInvokeChannelName>(
    channel: C,
    request: IpcRequest<C>,
  ): Promise<IpcResponse<C>>;
  /** Subscribes to a push channel; returns the unsubscribe function. */
  on<C extends IpcPushChannelName>(
    channel: C,
    listener: (payload: IpcRequest<C>) => void,
  ): () => void;
  /**
   * Grants for files or folders the student dropped on the page (ADR 0017). Takes the `File`
   * objects of the drop; the page never sees their paths.
   */
  grantDroppedFiles(files: readonly File[]): Promise<SourceGrant[]>;
}

/** Subset of `Electron.IpcRenderer` used by the bridge. */
export type IpcRendererLike = {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
  removeListener(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
};

export class BridgeError extends Error {
  constructor(error: IpcParseError) {
    const where = error.issues.map((i) => i.path || '(root)').join(', ');
    super(`[${error.code}] ${error.message}${where ? `: ${where}` : ''}`);
    this.name = 'BridgeError';
  }
}

function channelError(code: IpcParseError['code'], channel: string, message: string): BridgeError {
  return new BridgeError({ code, channel, message, issues: [] });
}

export function createBridge(
  ipc: IpcRendererLike,
  platform: string,
  /** `webUtils.getPathForFile`: empty for a `File` made by a script. */
  pathForFile: (file: File) => string = () => '',
): TutorBridge {
  return {
    platform,

    async invoke(channel, request) {
      const name = String(channel);
      if (!isIpcChannelName(name)) {
        throw channelError('unknown_channel', name, `Unknown IPC channel "${name}"`);
      }
      if (ipcChannels[name].kind !== 'invoke') {
        throw channelError('not_invoke_channel', name, `IPC channel "${name}" is push-only`);
      }
      const parsedRequest = parseIpcRequest(name, request);
      if (!parsedRequest.ok) throw new BridgeError(parsedRequest.error);
      const raw = await ipc.invoke(name, parsedRequest.data);
      const parsedResponse = parseIpcResponse(name, raw);
      if (!parsedResponse.ok) throw new BridgeError(parsedResponse.error);
      return parsedResponse.data as IpcResponse<typeof channel>;
    },

    on(channel, listener) {
      const name = String(channel);
      if (!isIpcChannelName(name) || ipcChannels[name].kind !== 'push') {
        throw channelError('unknown_channel', name, `"${name}" is not a push channel`);
      }
      const wrapped = (_event: unknown, payload: unknown): void => {
        const parsed = parseIpcRequest(name, payload);
        if (parsed.ok) listener(parsed.data as IpcRequest<typeof channel>);
        else console.error(new BridgeError(parsed.error).message);
      };
      ipc.on(name, wrapped);
      return () => {
        ipc.removeListener(name, wrapped);
      };
    },

    async grantDroppedFiles(files) {
      // The page is not trusted to pass `File` objects: anything else gives no path.
      const pathOf = (file: File): string => {
        try {
          return pathForFile(file);
        } catch {
          return '';
        }
      };
      const paths = (Array.isArray(files) ? (files as File[]) : [])
        .map(pathOf)
        .filter((path) => path !== '');
      if (paths.length === 0) return [];
      // All of them: main refuses a drop that is too large instead of losing files quietly.
      const raw = await ipc.invoke(DROP_GRANT_CHANNEL, { paths });
      return DropGrantResponse.parse(raw).grants;
    },
  };
}
