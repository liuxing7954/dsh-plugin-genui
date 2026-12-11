declare const __GENUI_MODULE_URL__: string | undefined;

const RPC_TIMEOUT_MS = 30_000;

/**
 * Browser HTTP/1.1 allows six connections per origin. Slow lookups
 * (Wikimedia, Photon, tiles, remote images) get their own two-slot channel so
 * they can never occupy the four slots local RPCs and the chat SSE stream need.
 */
export const SLOW_CHANNEL_LIMIT = 2;
export const FAST_CHANNEL_LIMIT = 4;

export interface RpcCallOptions {
  readonly signal?: AbortSignal;
}

export interface ConcurrencyLimiter {
  readonly limit: number;
  readonly active: number;
  readonly waiting: number;
  run<T>(task: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T>;
}

/** The rejection value for a call cancelled through its AbortSignal. */
export function abortError(message = "the request was cancelled"): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

/**
 * A FIFO concurrency gate. A caller aborted while queued leaves the queue
 * without the task ever running; one aborted while running gets its task's
 * own signal aborted, so the fetch below stops immediately.
 */
export function createLimiter(max: number): ConcurrencyLimiter {
  const limit = Math.max(1, Math.floor(max));
  let active = 0;
  const queue: Array<() => void> = [];

  const pump = (): void => {
    while (active < limit && queue.length > 0) {
      const begin = queue.shift();
      if (begin === undefined) break;
      active += 1;
      begin();
    }
  };

  const run = <T>(task: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (signal?.aborted === true) {
        reject(abortError());
        return;
      }
      const controller = new AbortController();
      let settled = false;
      let holdsSlot = false;
      let listener: (() => void) | null = null;

      const finish = (apply: () => void): void => {
        if (settled) return;
        settled = true;
        if (listener !== null) signal?.removeEventListener("abort", listener);
        if (holdsSlot) {
          holdsSlot = false;
          active -= 1;
        }
        apply();
        pump();
      };

      const begin = (): void => {
        holdsSlot = true;
        if (listener !== null) {
          signal?.removeEventListener("abort", listener);
          listener = null;
        }
        if (signal?.aborted === true) {
          finish(() => reject(abortError()));
          return;
        }
        if (signal !== undefined) {
          listener = () => controller.abort();
          signal.addEventListener("abort", listener, { once: true });
        }
        void Promise.resolve()
          .then(() => task(controller.signal))
          .then(
            (value) => finish(() => resolve(value)),
            (cause: unknown) => finish(() => reject(cause)),
          );
      };

      if (signal !== undefined) {
        listener = () => {
          const index = queue.indexOf(begin);
          if (index >= 0) queue.splice(index, 1);
          finish(() => reject(abortError()));
        };
        signal.addEventListener("abort", listener, { once: true });
      }
      queue.push(begin);
      pump();
    });

  return {
    limit,
    get active() {
      return active;
    },
    get waiting() {
      return queue.length;
    },
    run,
  };
}

const slowLimiter = createLimiter(SLOW_CHANNEL_LIMIT);
const fastLimiter = createLimiter(FAST_CHANNEL_LIMIT);

/** `genui.web_*` talks to the open internet; everything else is local. */
export function rpcChannel(method: string): "slow" | "fast" {
  return method.startsWith("genui.web_") ? "slow" : "fast";
}

/** Exposed for tests and diagnostics. */
export function channelLimiter(method: string): ConcurrencyLimiter {
  return rpcChannel(method) === "slow" ? slowLimiter : fastLimiter;
}

export function apiUrl(p: string): string {
  try {
    const loc =
      typeof window !== "undefined" && window.location?.href
        ? window.location.href
        : "http://localhost/";
    const page = new URL(loc);
    const modSrc =
      typeof __GENUI_MODULE_URL__ !== "undefined" && __GENUI_MODULE_URL__
        ? __GENUI_MODULE_URL__
        : page.href;
    const moduleUrl = new URL(modSrc, page);

    let base: URL;
    const marker = moduleUrl.pathname.indexOf("/plugins/");
    if (moduleUrl.origin === page.origin && marker >= 0) {
      base = new URL(moduleUrl.pathname.slice(0, marker + 1), page);
    } else {
      const declared = typeof document !== "undefined" ? document.baseURI : undefined;
      const candidate = declared ? new URL(declared, page) : null;
      base = candidate && candidate.origin === page.origin ? candidate : page;
      base = new URL(base.href);
      if (!base.pathname.endsWith("/")) base.pathname += "/";
    }
    base.search = "";
    base.hash = "";
    if (!p.startsWith("/") || p.startsWith("//")) return p;
    return new URL(p.slice(1), base).toString();
  } catch {
    return p;
  }
}

/** Links an outer signal to an inner one without depending on AbortSignal.any. */
function forwardAbort(from: AbortSignal | undefined, to: AbortController): () => void {
  if (from === undefined) return () => undefined;
  if (from.aborted) {
    to.abort();
    return () => undefined;
  }
  const forward = () => to.abort();
  from.addEventListener("abort", forward, { once: true });
  return () => from.removeEventListener("abort", forward);
}

export async function callGenUiRpc<TIn, TOut>(
  method: string,
  input: TIn,
  options?: RpcCallOptions,
): Promise<TOut> {
  const outer = options?.signal;
  if (outer?.aborted === true) throw abortError();
  const limiter = channelLimiter(method);
  return limiter.run(async (slotSignal) => {
    const controller = new AbortController();
    const unlinkOuter = forwardAbort(outer, controller);
    const unlinkSlot = forwardAbort(slotSignal, controller);
    const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
    try {
      const response = await fetch(apiUrl("/genui/api"), {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ method, input }),
        signal: controller.signal,
      });

      const text = await response.text().catch(() => "");
      let parsed: { ok?: boolean; data?: TOut; error?: string } | null = null;
      if (text) {
        try {
          parsed = JSON.parse(text) as { ok?: boolean; data?: TOut; error?: string };
        } catch {
          parsed = null;
        }
      }

      if (!response.ok || !parsed || parsed.ok !== true) {
        const message =
          parsed?.error ||
          (text && text.length < 240 ? text : "") ||
          `RPC ${method} failed with HTTP ${response.status}`;
        throw new Error(message);
      }

      return parsed.data as TOut;
    } finally {
      clearTimeout(timer);
      unlinkOuter();
      unlinkSlot();
    }
  }, outer);
}
