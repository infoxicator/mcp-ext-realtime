/** Milliseconds on the kernel's monotonic clock. Both containers share a kernel, so they share this clock. */
export const clock = (): number => Number(process.hrtime.bigint()) / 1e6;
export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
export const until = (at: number): Promise<void> => sleep(at - clock());

/** Calls `work(k)` at `start + k * every` until `end`. A late tick is caught up, not skipped. */
export async function ticks(start: number, every: number, end: number, work: (k: number) => void): Promise<void> {
  for (let k = 0; start + k * every < end; k += 1) {
    if (start + k * every > clock()) await until(start + k * every);
    work(k);
  }
}
