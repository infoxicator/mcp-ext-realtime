import type { Client } from "@modelcontextprotocol/client";
import { now, spread } from "./util.js";

/** Independent readers for each polling rate or turn length, spread over one interval. */
export const PHASES = 10;
/** The contract asks servers to send at most about two observations a second. */
export const COALESCE_MS = 500;

/** A shared state whose every change has a number and a time. */
export interface Versions { version: number; changedAt: number[] }
/** One state that a host received. */
export interface Update { version: number; at: number; chars: number }

/** Sends the first change at once, then at most one state for each window, always ending on the latest. */
export function coalesced(source: { onChange: (listener: () => void) => () => void }, send: () => void, windowMs = COALESCE_MS): () => void {
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => { timer = undefined; last = now(); send(); };
  const stop = source.onChange(() => {
    if (timer) return;
    const wait = last + windowMs - now();
    if (wait <= 0) flush();
    else timer = setTimeout(flush, wait);
  });
  return () => { stop(); clearTimeout(timer); };
}

/**
 * Follows a resource with `subscriptions/listen`: one read for each notification. Reads can overlap on
 * a slow link, so a result is dropped when a read that started later has already returned.
 */
export async function followResource(client: Client, uri: string, onText: (text: string) => void) {
  const stats = { reads: 0, dropped: 0, failed: 0 };
  let newest = 0;
  const read = async () => {
    const order = (stats.reads += 1);
    const result = await client.readResource({ uri });
    if (order < newest) { stats.dropped += 1; return; }
    newest = order;
    onText((result.contents[0] as { text: string }).text);
  };
  client.setNotificationHandler("notifications/resources/updated", (notification) => {
    if (notification.params.uri === uri) void read().catch(() => { stats.failed += 1; });
  });
  const subscription = await client.listen({ resourceSubscriptions: [uri] });
  await read();
  return { stats, close: () => subscription.close() };
}

/** For each change, how long until a view at least that new was held; and how much of the time the view was stale. */
export function follow(views: Update[][], source: Versions, start: number, end: number) {
  const delays: number[] = [];
  let neverSeen = 0;
  let possible = 0;
  let notReached = 0;
  let staleMs = 0;
  let chars = 0;
  for (const view of views) {
    const updates = view.filter((update) => update.at >= start);
    const seen = new Set(updates.map((update) => update.version));
    chars += updates.reduce((sum, update) => sum + update.chars, 0);
    for (let version = 1; version <= source.version; version += 1) {
      possible += 1;
      if (!seen.has(version)) neverSeen += 1;
      const first = updates.find((update) => update.version >= version);
      if (first) delays.push(first.at - source.changedAt[version]!);
      else notReached += 1;
    }
    // Stale whenever the newest version held is older than the version that existed at that moment.
    for (let version = 1; version <= source.version; version += 1) {
      const from = source.changedAt[version]!;
      const until = source.changedAt[version + 1] ?? end;
      const first = updates.find((update) => update.version >= version);
      staleMs += Math.min(until, first?.at ?? Infinity) - from;
    }
  }
  return {
    delays, changes: possible, statesNeverSeen: neverSeen, changesNotReached: notReached,
    stalePercent: (staleMs / views.length / (end - start)) * 100, charsPerView: chars / views.length,
  };
}

/** What a model that takes turns of a fixed length would hold, given what its host had received. */
export function atTurns(updates: Update[], source: Versions, start: number, end: number, turnMs: number) {
  const views = Array.from({ length: PHASES }, (_, phase) => {
    const view: Update[] = [];
    for (let at = start + ((phase / PHASES) * turnMs + 37) % turnMs; at < end; at += turnMs) {
      const latest = updates.findLast((update) => update.at <= at);
      if (latest && latest.at >= start && latest.version !== view.at(-1)?.version) view.push({ ...latest, at });
    }
    return view;
  });
  return follow(views, source, start, end);
}

/** Combines the same arm from several runs. */
export function pool(items: Array<ReturnType<typeof follow>>) {
  const mean = (pick: (item: ReturnType<typeof follow>) => number) => Math.round(items.reduce((sum, item) => sum + pick(item), 0) / items.length * 10) / 10;
  const sum = (pick: (item: ReturnType<typeof follow>) => number) => items.reduce((total, item) => total + pick(item), 0);
  return {
    delayMs: spread(items.flatMap((item) => item.delays)),
    p95PerRunMs: items.map((item) => spread(item.delays)?.p95 ?? null),
    statesNeverSeenPercent: Math.round(sum((item) => item.statesNeverSeen) / sum((item) => item.changes) * 100),
    changesNotReachedPercent: Math.round(sum((item) => item.changesNotReached) / sum((item) => item.changes) * 100),
    stalePercent: mean((item) => item.stalePercent), charsPerRun: Math.round(mean((item) => item.charsPerView)),
  };
}
