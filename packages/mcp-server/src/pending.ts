// Shared one-shot request/response correlation and timeout tracker for stdio-to-host bridges.
export interface EnqueuePendingOptions<TError extends Error> {
  readonly requestId: string;
  readonly send: () => void | Promise<void>;
  readonly onDisposed: () => TError;
  readonly onDuplicate: () => TError;
  readonly onTimeout: () => TError;
  readonly onSendError: (cause: unknown) => TError;
}

export interface PendingRequests<TResult, TError extends Error> {
  enqueue(options: EnqueuePendingOptions<TError>): Promise<TResult>;
  resolve(requestId: string, result: TResult): boolean;
  pendingCount(): number;
  dispose(createError: (requestId: string) => TError): void;
  readonly isDisposed: boolean;
}

interface PendingEntry<TResult, TError extends Error> {
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: TResult) => void;
  reject: (error: TError) => void;
}

export function assertPositiveFiniteTimeout(label: string, timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError(`${label} timeoutMs must be a positive finite number, got ${timeoutMs}`);
  }
  return timeoutMs;
}

export function createPendingRequests<TResult, TError extends Error>(
  label: string,
  timeoutMs: number,
): PendingRequests<TResult, TError> {
  const validTimeoutMs = assertPositiveFiniteTimeout(label, timeoutMs);
  const pending = new Map<string, PendingEntry<TResult, TError>>();
  let disposed = false;

  const takePending = (requestId: string): PendingEntry<TResult, TError> | undefined => {
    const entry = pending.get(requestId);
    if (!entry) return undefined;
    clearTimeout(entry.timer);
    pending.delete(requestId);
    return entry;
  };

  const settleError = (requestId: string, error: TError): void => {
    const entry = takePending(requestId);
    entry?.reject(error);
  };

  return {
    get isDisposed(): boolean {
      return disposed;
    },

    enqueue(options: EnqueuePendingOptions<TError>): Promise<TResult> {
      if (disposed) return Promise.reject(options.onDisposed());
      if (pending.has(options.requestId)) return Promise.reject(options.onDuplicate());

      return new Promise<TResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          settleError(options.requestId, options.onTimeout());
        }, validTimeoutMs);

        pending.set(options.requestId, { timer, resolve, reject });

        try {
          const sendResult = options.send();
          if (sendResult instanceof Promise) {
            void sendResult.catch((cause: unknown) => {
              settleError(options.requestId, options.onSendError(cause));
            });
          }
        } catch (cause: unknown) {
          settleError(options.requestId, options.onSendError(cause));
        }
      });
    },

    resolve(requestId: string, result: TResult): boolean {
      const entry = takePending(requestId);
      if (!entry) return false;
      entry.resolve(result);
      return true;
    },

    pendingCount(): number {
      return pending.size;
    },

    dispose(createError: (requestId: string) => TError): void {
      if (disposed) return;
      disposed = true;
      const entries = [...pending.entries()];
      pending.clear();
      for (const [requestId, entry] of entries) {
        clearTimeout(entry.timer);
        entry.reject(createError(requestId));
      }
    },
  };
}
