import { monitorEventLoopDelay } from "node:perf_hooks";

export const now = (): number => performance.now();
export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
export const sleepUntil = (at: number): Promise<void> => sleep(at - now());

/** Small seeded generator, so every run is repeatable. */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Spread { n: number; min: number; p50: number; p95: number; max: number }

/** Nearest-rank percentiles. `null` when there is nothing to summarise. */
export function spread(values: number[]): Spread | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)]!;
  const round = (value: number) => Math.round(value * 10) / 10;
  return { n: sorted.length, min: round(sorted[0]!), p50: round(at(0.5)), p95: round(at(0.95)), max: round(sorted.at(-1)!) };
}

/** Runs `work` at `start + phase + k * every` until `end`. A tick that would overlap waits its turn. */
export async function every(start: number, phase: number, interval: number, end: number, work: () => Promise<void>): Promise<void> {
  for (let k = 0; ; k += 1) {
    const at = start + phase + k * interval;
    if (at >= end) return;
    if (at < now() - interval) continue;
    await sleepUntil(at);
    await work();
  }
}

/** Reports how late the process itself ran, which bounds how far millisecond numbers can be trusted. */
export function watchEventLoop(): () => { p50Ms: number; p99Ms: number; maxMs: number } {
  const resolution = 5;
  const histogram = monitorEventLoopDelay({ resolution });
  histogram.enable();
  return () => {
    histogram.disable();
    const ms = (ns: number) => Math.round(Math.max(0, ns / 1e6 - resolution) * 10) / 10;
    return { p50Ms: ms(histogram.percentile(50)), p99Ms: ms(histogram.percentile(99)), maxMs: ms(histogram.max) };
  };
}
