import type { z } from "zod";

class UpstreamError extends Error {
  constructor(status: number, readonly retryAfterMs: number) {
    super(`Upstream returned HTTP ${status}`);
  }
}

export async function fetchJson<S extends z.ZodType>(url: string | URL, schema: S): Promise<z.output<S>> {
  const response = await fetch(url, { signal: AbortSignal.timeout(4_500) });
  if (!response.ok) {
    const header = response.headers.get("retry-after") ?? "";
    const retryAfter = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
    throw new UpstreamError(response.status, Number.isFinite(retryAfter) ? retryAfter : 0);
  }
  return schema.parse(await response.json());
}

/** Shares requests in flight, keeps the last good value when a request fails, and waits before it tries again. */
export function cached<T>(load: () => Promise<T>, ttl: number, retryDelay: number) {
  let value: T | undefined;
  let nextRequestAt = 0;
  let pending: Promise<T | undefined> | undefined;
  return (): Promise<T | undefined> => {
    if (pending) return pending;
    if (Date.now() < nextRequestAt) return Promise.resolve(value);
    pending = load().then((result) => {
      value = result;
      nextRequestAt = Date.now() + ttl;
      return value;
    }, (error: unknown) => {
      nextRequestAt = Date.now() + Math.max(retryDelay, error instanceof UpstreamError ? error.retryAfterMs : 0);
      return value;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}
