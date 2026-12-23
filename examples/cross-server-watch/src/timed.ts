/**
 * The only thing the servers and the host agree on beyond MCP and the realtime contract: how timed data says when it was
 * captured. It is an experiment, used through `interactions` as the terminal profile is. Nothing here is about machines.
 *
 * All times are the server's own clock, in milliseconds since 1970. `errorMs` is how wrong the server thinks that clock can
 * be, or null when it does not know.
 */
import { z } from "zod";

export const TIMED_DATA = "timed-data";

export const TimedMessageSchema = z.discriminatedUnion("type", [
  /** The answer to a ping. The host learns how far this clock is from its own. */
  z.object({ type: z.literal("timed/clock"), id: z.number(), now: z.number(), errorMs: z.number().nullable() }),
  /** Evenly spaced measurements. Batches can arrive late and out of order. */
  z.object({
    type: z.literal("timed/samples"), unit: z.string(), start: z.number(), intervalMs: z.number().positive(), values: z.array(z.number()),
  }),
  /** Which moment an RTP timestamp stands for, because RTP counts from an arbitrary number. */
  z.object({ type: z.literal("timed/media"), kind: z.enum(["audio", "video"]), rtp: z.number(), rate: z.number().positive(), capturedAt: z.number() }),
]);
export type TimedMessage = z.infer<typeof TimedMessageSchema>;
export const TimedPingSchema = z.object({ type: z.literal("timed/ping"), id: z.number() });

/** Where a run of timed items has holes. An item covers `from` to `to`. */
export function holes(items: Array<{ from: number; to: number }>, from: number, to: number, usualStep: number): Array<{ from: number; to: number }> {
  const found: Array<{ from: number; to: number }> = [];
  let covered = from;
  for (const item of [...items].sort((a, b) => a.from - b.from)) {
    if (item.to < from) continue;
    if (item.from > to) break;
    if (item.from - covered > 3 * usualStep) found.push({ from: covered, to: item.from });
    covered = Math.max(covered, item.to);
  }
  if (to - covered > 3 * usualStep) found.push({ from: covered, to });
  return found;
}

export const iso = (ms: number) => new Date(ms).toISOString();

/** At most `max` items, evenly spread, with the first and the last. */
export function spreadOut<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  if (max === 1) return items.slice(-1);
  return Array.from({ length: max }, (_, i) => items[Math.round(i * (items.length - 1) / (max - 1))]!);
}

/** Peak and mean of samples in equal parts of time. A part with no samples is left out, so a hole stays visible. */
export function buckets(samples: Array<{ at: number; value: number }>, from: number, to: number, count: number, intervalMs: number) {
  const width = Math.max(intervalMs, (to - from) / count);
  const parts = new Map<number, number[]>();
  for (const { at, value } of samples) {
    if (at < from || at >= to) continue;
    const index = Math.floor((at - from) / width + 1e-6);
    parts.set(index, [...parts.get(index) ?? [], value]);
  }
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    width,
    rows: [...parts].sort(([a], [b]) => a - b).map(([index, values]) => ({
      from: from + index * width, peak: round(Math.max(...values)), mean: round(values.reduce((sum, value) => sum + value, 0) / values.length),
    })),
  };
}
