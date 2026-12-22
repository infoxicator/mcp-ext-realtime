import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import { z } from "zod";
import { callTool, connect, startBaselineServer } from "../lib/mcp.js";
import { Link } from "../lib/net.js";
import { every, now, random, sleepUntil, sleep, spread, watchEventLoop } from "../lib/util.js";
import { openState, startRealtimeServer, type StateConnection } from "../realtime-adapter.js";

export const POLL_MS = [1000, 5000, 10_000];
const LIMIT = 80;
const URI = "telemetry://pump/alert";
const DROP = { from: 15_000, to: 19_000 };
const END = 26_000;

/** Pressure above the limit. The fourth one starts and ends while the connection is down. */
function spikes(seed: number): Array<{ from: number; to: number }> {
  const next = random(seed);
  return [[1500, 600], [5000, 1500], [9500, 3000], [15_800, 1200], [21_000, 800], [23_000, 1500]]
    .map(([from, length]) => { const start = from! + next() * 800; return { from: start, to: start + length! }; });
}

export async function runAlert(seed: number) {
  const alerts = spikes(seed);
  const log: Array<{ id: number; at: number }> = [];
  let start = Infinity;
  let active: number | undefined;
  let value = 50;
  const noise = random(seed + 100);

  const events = new EventsExtension({ defaultNextPollMs: 1000 });
  const crossed = events.registerEvent("pump.pressure_high", {
    emitOnly: true, payloadSchema: z.object({ alert: z.number(), message: z.string() }),
  });
  const alertText = () => (active === undefined ? "No active alert." : `alert ${active}: pump pressure above ${LIMIT}`);
  const baseline = await startBaselineServer({ name: "telemetry", extensions: [events], register: (server) => {
    server.registerTool("telemetry_state", { description: "The current reading." },
      async () => ({ content: [{ type: "text", text: `Pressure ${value.toFixed(1)}. ${alertText()}` }] }));
    server.registerTool("alerts_since", {
      description: "Alerts after the given number.", inputSchema: z.object({ after: z.number().int() }),
    }, async ({ after }) => ({
      content: [{ type: "text", text: log.filter(({ id }) => id > after).map(({ id }) => `alert ${id}`).join("\n") || "No new alerts." }],
    }));
    server.registerResource("alert", URI, { mimeType: "text/plain" },
      async () => ({ contents: [{ uri: URI, mimeType: "text/plain", text: alertText() }] }));
  } });
  const stateWatchers = new Set<() => void>();
  const readingWatchers = new Set<() => void>();
  const realtime = await startRealtimeServer({ state: [
    { id: "alert", title: "Alert state", observe: (send) => {
      const push = () => send(alertText());
      push();
      stateWatchers.add(push);
      return () => stateWatchers.delete(push);
    } },
    { id: "alert-log", title: "Alert state with recent alerts", observe: (send) => {
      const push = () => send(`${alertText()} Recent: ${log.slice(-5).map(({ id }) => `alert ${id}`).join(", ") || "none"}.`);
      push();
      stateWatchers.add(push);
      return () => stateWatchers.delete(push);
    } },
    { id: "readings", title: "Every reading, two a second", observe: (send) => {
      const push = () => send(`Pressure ${value.toFixed(1)}. ${alertText()}`);
      push();
      readingWatchers.add(push);
      return () => readingWatchers.delete(push);
    } },
  ] });

  interface Arm { arm: string; intervalMs: number | null; link: Link; messages: number; chars: number; seen: Map<number, number>; stop: () => Promise<void> }
  const arms: Arm[] = [];
  const begin = async (arm: string, port: number, intervalMs: number | null = null) => {
    const entry: Arm = { arm, intervalMs, link: await Link.create(port), messages: 0, chars: 0, seen: new Map(), stop: async () => {} };
    arms.push(entry);
    return { entry, got: (text: string) => {
      entry.messages += 1;
      entry.chars += text.length;
      for (const [, id] of text.matchAll(/alert (\d+)/g)) if (!entry.seen.has(Number(id))) entry.seen.set(Number(id), now());
    } };
  };

  for (const delivery of ["push", "poll"] as const) {
    const { entry, got } = await begin(`events-${delivery}`, baseline.port);
    const extension = new EventsClientExtension();
    const client = await connect(entry.link.url(), [extension]);
    client.onerror = () => {};
    const subscription = await extension.subscribe<{ message: string }>({ name: "pump.pressure_high", delivery });
    const reading = (async () => { for await (const event of subscription) got(event.data.message); })().catch(() => {});
    entry.stop = async () => { await subscription.cancel(); await reading; await client.close(); };
  }

  let running = true;
  {
    const { entry, got } = await begin("resource-subscription", baseline.port);
    const client = await connect(entry.link.url());
    client.onerror = () => {};
    const read = async () => {
      const result = await client.readResource({ uri: URI });
      got((result.contents[0] as { text: string }).text);
    };
    client.setNotificationHandler("notifications/resources/updated", () => { void read().catch(() => {}); });
    let subscription: Awaited<ReturnType<typeof client.listen>> | undefined;
    const listen = async (again: boolean) => {
      subscription = await client.listen({ resourceSubscriptions: [URI] });
      void subscription.closed.then(() => { if (running) void retry(); });
      if (again) await read();
    };
    const retry = async (): Promise<void> => {
      await sleep(500);
      if (running) await listen(true).catch(retry);
    };
    await listen(false);
    entry.stop = async () => { await subscription?.close().catch(() => {}); await client.close(); };
  }

  for (const id of ["alert", "alert-log", "readings"] as const) {
    const { entry, got } = await begin(`realtime-${id}`, realtime.port);
    let connection: StateConnection | undefined;
    const open = async (): Promise<void> => {
      connection = await openState(entry.link.url(), id, got, () => { if (running) void retry(); });
    };
    const retry = async (): Promise<void> => {
      await sleep(500);
      if (running) await open().catch(retry);
    };
    await open();
    entry.stop = async () => { await connection?.close().catch(() => {}); };
  }

  const polls: Array<{ intervalMs: number; work: () => Promise<void> }> = [];
  for (const tool of ["telemetry_state", "alerts_since"] as const) {
    for (const intervalMs of POLL_MS) {
      const { entry, got } = await begin(tool === "telemetry_state" ? "state-tool" : "alert-log-tool", baseline.port, intervalMs);
      const client = await connect(entry.link.url());
      polls.push({ intervalMs, work: async () => {
        try {
          const args: Record<string, unknown> = tool === "alerts_since" ? { after: Math.max(-1, ...entry.seen.keys()) } : {};
          got((await callTool(client, tool, args)).content[0]!.text!);
        } catch { /* The link is down; the next poll tries again. */ }
      } });
      entry.stop = () => client.close();
    }
  }

  await sleep(300);
  const base = arms.map(({ link, messages, chars }) => ({ ...link.bytes(), messages, chars }));
  const eventLoop = watchEventLoop();
  start = now();
  const phase = random(seed + 200)();
  // The alert-log tool gets one last look, as every other arm keeps running to the end too.
  const polling = polls.map(({ intervalMs, work }) => every(start, phase * intervalMs, intervalMs, start + END + intervalMs, work));
  void sleepUntil(start + DROP.from).then(() => arms.forEach(({ link }) => link.cut()));
  void sleepUntil(start + DROP.to).then(() => arms.forEach(({ link }) => link.restore()));
  for (let tick = 0; tick * 100 < END; tick += 1) {
    await sleepUntil(start + tick * 100);
    const at = tick * 100;
    const current = alerts.findIndex(({ from, to }) => at >= from && at < to);
    value = (current < 0 ? 50 : 90) + (noise() - 0.5) * 10;
    const next = value > LIMIT ? current : undefined;
    if (next !== active) {
      active = next;
      if (active !== undefined) {
        log.push({ id: active, at: now() });
        void crossed.emit({ data: { alert: active, message: alertText() } });
      }
      baseline.resourceUpdated(URI);
      for (const push of stateWatchers) push();
    }
    if (tick % 5 === 0) for (const push of readingWatchers) push();
  }
  await Promise.all(polling);
  running = false;
  const loop = eventLoop();

  const down = log.find(({ at }) => at - start > DROP.from && at - start < DROP.to)!.id;
  const minutes = END / 60_000;
  const rows = arms.map((arm, index) => {
    const bytes = arm.link.bytes();
    return {
      arm: arm.arm, intervalMs: arm.intervalMs,
      raisedWhileConnected: log.length - 1, missedWhileConnected: log.filter(({ id }) => id !== down && !arm.seen.has(id)).length,
      gotAlertFromOutage: arm.seen.has(down),
      // Kept apart, because the first alert after an outage also waits for the client to reconnect.
      delays: log.filter(({ id }) => id < down && arm.seen.has(id)).map(({ id, at }) => arm.seen.get(id)! - at),
      delaysAfterOutage: log.filter(({ id }) => id > down && arm.seen.has(id)).map(({ id, at }) => arm.seen.get(id)! - at),
      requestsPerMinute: (bytes.requests - base[index]!.requests) / minutes,
      wireKBPerMinute: (bytes.up + bytes.down - base[index]!.up - base[index]!.down) / 1024 / minutes,
      messagesPerMinute: (arm.messages - base[index]!.messages) / minutes, charsPerMinute: (arm.chars - base[index]!.chars) / minutes,
    };
  });
  await Promise.all(arms.map(async (arm) => { await arm.stop().catch(() => {}); await arm.link.close(); }));
  await Promise.all([baseline.close(), realtime.close()]);
  return { seed, alerts: log.length, eventLoop: loop, arms: rows };
}

export function summariseAlert(runs: Array<Awaited<ReturnType<typeof runAlert>>>) {
  return runs[0]!.arms.map((first, index) => {
    const same = runs.map((run) => run.arms[index]!);
    const mean = (pick: (arm: typeof first) => number) => Math.round(same.reduce((sum, arm) => sum + pick(arm), 0) / same.length * 10) / 10;
    const total = (pick: (arm: typeof first) => number) => same.reduce((sum, arm) => sum + pick(arm), 0);
    return {
      arm: first.arm, intervalMs: first.intervalMs,
      missedWhileConnected: `${total((arm) => arm.missedWhileConnected)}/${total((arm) => arm.raisedWhileConnected)}`,
      recoveredFromOutage: `${total((arm) => Number(arm.gotAlertFromOutage))}/${same.length}`,
      delayMs: spread(same.flatMap((arm) => arm.delays)),
      delayAfterOutageMs: spread(same.flatMap((arm) => arm.delaysAfterOutage)), requestsPerMinute: mean((arm) => arm.requestsPerMinute),
      wireKBPerMinute: mean((arm) => arm.wireKBPerMinute), messagesPerMinute: mean((arm) => arm.messagesPerMinute),
      charsPerMinute: Math.round(mean((arm) => arm.charsPerMinute)),
    };
  });
}
