/**
 * The question that decides whether sources without media need observations at all: with no App, no
 * media and no input from a person, does an observation on a realtime connection give the model
 * anything that a resource subscription does not?
 */
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import { z } from "zod";
import { atTurns, COALESCE_MS, coalesced, follow, followResource, pool, type Update } from "../lib/live-state.js";
import { connect, startBaselineServer } from "../lib/mcp.js";
import { Link } from "../lib/net.js";
import { now, random, sleep, sleepUntil, watchEventLoop } from "../lib/util.js";
import { openState, startRealtimeServer } from "../realtime-adapter.js";

export const RATES = [0.2, 1, 2, 5, 20];
export const RTTS_MS = [0, 80, 200];
/**
 * The contract's limit of two updates a second, and no limit at all. Observations always have the limit,
 * so without it the realtime arm sends plain application data to show what the connection could do.
 */
export const WINDOWS_MS = [COALESCE_MS, 0];
const TURNS_MS = [2000, 5000];
const SECONDS = 40;

/** About the size of a short page or terminal description. */
const FILLER = "Row: 09:00 direct, seats available, on time.\n".repeat(12);

class ChangingState {
  version = 0;
  readonly changedAt = [now()];
  private readonly listeners = new Set<() => void>();
  constructor(readonly rate: number) {}
  change(): void {
    this.version += 1;
    this.changedAt.push(now());
    for (const listener of this.listeners) listener();
  }
  onChange = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  describe = (): string => `state ${this.version}\n${FILLER}`;
}
const versionIn = (text: string) => Number(/^state (\d+)/.exec(text)![1]);

export async function runLiveState(seed: number) {
  const states = RATES.map((rate) => new ChangingState(rate));
  const variants = states.flatMap((state) => WINDOWS_MS.map((windowMs) => ({
    state, windowMs, name: `state-${state.rate}-${windowMs}`, uri: `state://${state.rate}/${windowMs}`,
  })));
  const events = new EventsExtension({ maxSubscriptions: 1000 });
  const emitters = variants.map(({ name }) => events.registerEvent(name, { emitOnly: true, payloadSchema: z.object({ state: z.string() }) }));
  const baseline = await startBaselineServer({ name: "live-state", extensions: [events], register: (server) => {
    for (const { state, name, uri } of variants) {
      server.registerResource(name, uri, { mimeType: "text/plain" },
        async () => ({ contents: [{ uri, mimeType: "text/plain", text: state.describe() }] }));
    }
  } });
  const realtime = await startRealtimeServer({ state: variants.map(({ state, windowMs, name }) => ({
    id: name, title: name, send: windowMs ? "observation" : "app",
    observe: (send) => { send(state.describe()); return state.onChange(() => send(state.describe())); },
  })) });
  // Every arm uses the same rule for when to send, on its own copy, so none waits for another.
  const stops = variants.map(({ state, windowMs, uri }, index) => coalesced(state, () => {
    baseline.resourceUpdated(uri);
    void emitters[index]!.emit({ data: { state: state.describe() } });
  }, windowMs));

  const arms: Array<{
    arm: string; rttMs: number; rate: number; windowMs: number; state: ChangingState; updates: Update[]; link: Link;
    dropped: () => number; stop: () => Promise<void>;
  }> = [];
  await Promise.all(RTTS_MS.flatMap((rttMs) => variants.map(async ({ state, windowMs, name, uri }) => {
    const begin = async (arm: string, port: number) => {
      const updates: Update[] = [];
      const link = await Link.create(port, rttMs);
      const entry = { arm, rttMs, rate: state.rate, windowMs, state, updates, link, dropped: () => 0, stop: async () => {} };
      arms.push(entry);
      return { entry, got: (text: string) => { updates.push({ version: versionIn(text), at: now(), chars: text.length }); } };
    };
    {
      const { entry, got } = await begin("resource-subscription", baseline.port);
      const client = await connect(entry.link.url());
      const following = await followResource(client, uri, got);
      entry.dropped = () => following.stats.dropped + following.stats.failed;
      entry.stop = async () => { await following.close(); await client.close(); };
    }
    {
      const { entry, got } = await begin("event-with-state", baseline.port);
      const extension = new EventsClientExtension();
      const client = await connect(entry.link.url(), [extension]);
      const subscription = await extension.subscribe<{ state: string }>({ name, delivery: "push" });
      const reading = (async () => { for await (const event of subscription) got(event.data.state); })().catch(() => {});
      entry.stop = async () => { await subscription.cancel(); await reading; await client.close(); };
    }
    {
      const { entry, got } = await begin(windowMs ? "realtime-observation" : "live-socket-unpaced", realtime.port);
      const connection = await openState(entry.link.url(), name, got);
      entry.stop = () => connection.close();
    }
  })));
  arms.sort((a, b) => a.windowMs - b.windowMs || a.rttMs - b.rttMs || a.rate - b.rate || a.arm.localeCompare(b.arm));

  await sleep(500);
  const before = arms.map(({ link }) => link.bytes());
  const eventLoop = watchEventLoop();
  const start = now();
  const end = start + SECONDS * 1000;
  await Promise.all(states.map(async (state, index) => {
    const next = random(seed * 100 + index);
    const gap = 1000 / state.rate;
    for (let at = start + next() * gap; at < end; at += gap * (0.5 + next())) {
      await sleepUntil(at);
      state.change();
    }
  }));
  // Let the last updates land, so that a slow link is not counted as a missed change.
  await sleepUntil(end + 1500);
  const loop = eventLoop();
  const rows = arms.map((arm, index) => {
    const bytes = arm.link.bytes();
    const wire = bytes.up + bytes.down - before[index]!.up - before[index]!.down;
    const updates = arm.updates.filter(({ at }) => at >= start);
    return {
      arm: arm.arm, rttMs: arm.rttMs, rate: arm.rate, windowMs: arm.windowMs,
      requestsPerMinute: (bytes.requests - before[index]!.requests) / (SECONDS / 60),
      newConnections: bytes.connections - before[index]!.connections,
      wireKBPerMinute: wire / 1024 / (SECONDS / 60), wireBytesPerUpdate: wire / Math.max(1, updates.length),
      updates: updates.length, droppedReads: arm.dropped(),
      host: follow([arm.updates], arm.state, start, end),
      model: TURNS_MS.map((turnMs) => ({ turnMs, ...atTurns(arm.updates, arm.state, start, end + 1500, turnMs) })),
    };
  });
  for (const stop of stops) stop();
  await Promise.all(arms.map(async (arm) => { await arm.stop(); await arm.link.close(); }));
  await Promise.all([baseline.close(), realtime.close()]);
  return { seed, seconds: SECONDS, stateChars: states[0]!.describe().length, eventLoop: loop, arms: rows };
}

export function summariseLiveState(runs: Array<Awaited<ReturnType<typeof runLiveState>>>) {
  return runs[0]!.arms.map((first, index) => {
    const same = runs.map((run) => run.arms[index]!);
    const mean = (pick: (arm: typeof first) => number) => Math.round(same.reduce((sum, arm) => sum + pick(arm), 0) / same.length * 10) / 10;
    return {
      arm: first.arm, rttMs: first.rttMs, changesPerSecond: first.rate, windowMs: first.windowMs,
      requestsPerMinute: mean((arm) => arm.requestsPerMinute), newConnectionsPerRun: mean((arm) => arm.newConnections),
      wireKBPerMinute: mean((arm) => arm.wireKBPerMinute), wireBytesPerUpdate: Math.round(mean((arm) => arm.wireBytesPerUpdate)),
      updatesPerRun: mean((arm) => arm.updates), droppedReads: same.reduce((sum, arm) => sum + arm.droppedReads, 0),
      host: pool(same.map((arm) => arm.host)),
      modelAtTurns: first.model.map(({ turnMs }, turn) => ({ turnMs, ...pool(same.map((arm) => arm.model[turn]!)) })),
    };
  });
}
