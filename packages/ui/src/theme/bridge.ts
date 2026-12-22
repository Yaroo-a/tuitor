import type {
  IpcInvokeChannelName,
  IpcPushChannelName,
  IpcRequest,
  IpcResponse,
} from '@tutor/contracts';

/** Renderer view of the preload bridge (`window.tutor`, apps/desktop/src/preload/bridge.ts). */
export interface TutorApi {
  invoke<C extends IpcInvokeChannelName>(
    channel: C,
    request: IpcRequest<C>,
  ): Promise<IpcResponse<C>>;
  on<C extends IpcPushChannelName>(
    channel: C,
    listener: (payload: IpcRequest<C>) => void,
  ): () => void;
}

declare global {
  interface Window {
    tutor?: TutorApi;
  }
}

export function getTutorApi(): TutorApi | undefined {
  return typeof window === 'undefined' ? undefined : window.tutor;
}
