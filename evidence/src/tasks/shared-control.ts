import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { App } from "@modelcontextprotocol/ext-apps";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import WebSocket from "ws";
import { z } from "zod";
import { callTool, connect, startBaselineServer } from "../lib/mcp.js";
import { Link } from "../lib/net.js";
import { every, now, random, sleep, sleepUntil, spread, watchEventLoop } from "../lib/util.js";
import { openState, startRealtimeServer } from "../realtime-adapter.js";

export const RTTS_MS = [0, 80];
export const POLL_MS = [1000, 2000, 5000, 10_000];
/** How long one model turn takes. Nothing pushed to a host can reach the model before its next turn. */
export const TURNS_MS = [2000, 5000, 10_000];
const PHASES = 10;
/** The contract asks servers to send at most about two observations a second. */
const COALESCE_MS = 500;
const URI = "browser://shared/state";

/** A browser page that a person and a model share, described as text. */
class SharedBrowser {
  version = 0;
  /** When each version came into being. */
  readonly changedAt: number[] = [now()];
  private readonly listeners = new Set<() => void>();
  private page = { url: "https://rail.example/login", heading: "Sign in", user: "", dialog: "", from: "", to: "", train: "" };

  change(patch: Partial<SharedBrowser["page"]>): void {
    this.page = { ...this.page, ...patch };
    this.version += 1;
    this.changedAt.push(now());
    for (const listener of this.listeners) listener();
  }
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  describe(): string {
    const { url, heading, user, dialog, from, to, train } = this.page;
    return [`state ${this.version}`, `URL: ${url}`, `Page heading: ${heading}`, `Signed in as: ${user || "nobody"}`,
      `Open dialog: ${dialog || "none"}`, `From: ${from || "(empty)"}`, `To: ${to || "(empty)"}`, `Selected train: ${train || "none"}`,
      "Trains listed: 09:00 direct, 09:34 one change, 10:00 direct", "The person is in control."].join("\n");
  }
}
const versionIn = (text: string) => Number(/^state (\d+)/.exec(text)?.[1] ?? -1);

/** Sends the first change at once, then at most one state for each window, always ending on the latest. */
function coalesced(browser: SharedBrowser, send: () => void, windowMs = COALESCE_MS): () => void {
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => { timer = undefined; last = now(); send(); };
  const stop = browser.onChange(() => {
    if (timer) return;
    const wait = last + windowMs - now();
    if (wait <= 0) flush();
    else timer = setTimeout(flush, wait);
  });
  return () => { stop(); clearTimeout(timer); };
}

type Step = { at: number; patch: Parameters<SharedBrowser["change"]>[0] };

/** What the person does: separate actions, a burst of typing at 10 keys a second, and a brief dialog. */
function person(seed: number): Step[] {
  const next = random(seed);
  const steps: Step[] = [];
  let at = 1500;
  const then = (gap: number, patch: Step["patch"]) => { at += gap; steps.push({ at, patch }); };
  const pause = () => 700 + next() * 1800;
  then(0, { user: "person@example.com" });
  then(pause(), { url: "https://rail.example/search", heading: "Find a train" });
  const typed = "Manchester Piccadilly";
  then(pause(), { from: typed.slice(0, 1) });
  for (let i = 2; i <= typed.length; i += 1) then(90 + next() * 20, { from: typed.slice(0, i) });
  then(pause(), { to: "London Euston" });
  then(pause(), { dialog: "Railcard discount available" });
  then(300, { dialog: "" });
  for (const train of ["09:34", "10:00", "09:00"]) then(pause(), { train });
  then(pause(), { url: "https://rail.example/seats", heading: "Choose a seat" });
  then(pause(), { url: "https://rail.example/review", heading: "Review booking" });
  return steps;
}

interface Update { version: number; at: number; chars: number }
interface Arm {
  arm: string;
  app: boolean;
  rttMs: number;
  intervalMs: number | null;
  updates: Update[];
  link: Link;
  stop: () => Promise<void>;
}

export async function runSharedControl(seed: number) {
  const browser = new SharedBrowser();
  const events = new EventsExtension();
  const payloadSchema = z.object({ state: z.string() });
  const stateEvent = events.registerEvent("browser.state", { emitOnly: true, payloadSchema });
  const changeEvent = events.registerEvent("browser.change", { emitOnly: true, payloadSchema });
  const inputAt: number[] = [];
  const baseline = await startBaselineServer({
    name: "shared-browser",
    extensions: [events],
    register: (server) => {
      server.registerTool("browser_state", { description: "The current state of the shared browser." },
        async () => ({ content: [{ type: "text", text: browser.describe() }] }));
      server.registerTool("browser_input", {
        description: "The person's input.", inputSchema: z.object({ n: z.number(), key: z.string() }),
      }, async ({ n }) => { inputAt[n] = now(); return { content: [] }; });
      server.registerResource("shared-browser", URI, { mimeType: "text/plain" },
        async () => ({ contents: [{ uri: URI, mimeType: "text/plain", text: browser.describe() }] }));
    },
    // The App's own connection. It is private to the App, so a host without Apps cannot use it.
    appSocket: (socket) => {
      socket.send(browser.describe());
      socket.on("close", coalesced(browser, () => socket.send(browser.describe())));
    },
  });
  const realtime = await startRealtimeServer({ state: [{
    id: "shared-browser", title: "Shared browser",
    observe: (send) => { send(browser.describe()); return coalesced(browser, () => send(browser.describe())); },
    onInput: (payload) => { inputAt[(payload as { n: number }).n] = now(); },
  }] });
  const stops = [
    coalesced(browser, () => { baseline.resourceUpdated(URI); void stateEvent.emit({ data: { state: browser.describe() } }); }),
    browser.onChange(() => void changeEvent.emit({ data: { state: browser.describe() } })),
  ];

  const arms: Arm[] = [];
  const begin = (arm: string, link: Link, options: { app?: boolean; intervalMs?: number } = {}) => {
    const updates: Update[] = [];
    const entry: Arm = {
      arm, app: options.app ?? false, rttMs: link.rttMs, intervalMs: options.intervalMs ?? null, updates, link, stop: async () => {},
    };
    arms.push(entry);
    return { entry, got: (text: string) => updates.push({ version: versionIn(text), at: now(), chars: text.length }) };
  };
  const pollers: Array<{ intervalMs: number; phase: number; work: () => Promise<void> }> = [];

  for (const rttMs of RTTS_MS) {
    for (const intervalMs of POLL_MS) {
      const link = await Link.create(baseline.port, rttMs);
      const { entry, got } = begin("state-tool", link, { intervalMs });
      const client = await connect(link.url());
      // Ten independent readers, so the result does not depend on where a poll happens to fall.
      for (let watcher = 0; watcher < PHASES; watcher += 1) {
        const own: Update[] = [];
        readers.set(entry, [...(readers.get(entry) ?? []), own]);
        pollers.push({ intervalMs, phase: ((watcher / PHASES) * intervalMs + 37) % intervalMs, work: async () => {
          const result = await callTool(client, "browser_state");
          got(result.content[0]!.text!);
          own.push(entry.updates.at(-1)!);
        } });
      }
      entry.stop = () => client.close();
    }

    for (const [arm, name] of [["events-state", "browser.state"], ["events-every-change", "browser.change"]] as const) {
      const { entry, got } = begin(arm, await Link.create(baseline.port, rttMs));
      const extension = new EventsClientExtension();
      const client = await connect(entry.link.url(), [extension]);
      const subscription = await extension.subscribe<{ state: string }>({ name, delivery: "push" });
      const reading = (async () => { for await (const event of subscription) got(event.data.state); })().catch(() => {});
      entry.stop = async () => { await subscription.cancel(); await reading; await client.close(); };
    }

    {
      const { entry, got } = begin("resource-subscription", await Link.create(baseline.port, rttMs));
      const client = await connect(entry.link.url());
      let busy = false;
      let again = false;
      const read = async () => {
        if (busy) { again = true; return; }
        busy = true;
        do {
          again = false;
          const result = await client.readResource({ uri: URI });
          got((result.contents[0] as { text: string }).text);
        } while (again);
        busy = false;
      };
      client.setNotificationHandler("notifications/resources/updated", () => { void read().catch(() => { busy = false; }); });
      const subscription = await client.listen({ resourceSubscriptions: [URI] });
      entry.stop = async () => { await subscription.close(); await client.close(); };
    }

    {
      // The real App and AppBridge classes, joined in memory in place of an iframe's postMessage.
      const { entry, got } = begin("app-update-model-context", await Link.create(baseline.port, rttMs), { app: true });
      const [appSide, hostSide] = InMemoryTransport.createLinkedPair();
      const bridge = new AppBridge(null, { name: "evidence-host", version: "0.1.0" }, { updateModelContext: { text: {} } });
      bridge.onupdatemodelcontext = async ({ content }) => { got((content?.[0] as { text: string }).text); return {}; };
      const app = new App({ name: "shared-browser-app", version: "0.1.0" }, {}, { autoResize: false });
      await bridge.connect(hostSide as never);
      await app.connect(appSide as never);
      const socket = new WebSocket(entry.link.url("/app").replace("http", "ws"));
      socket.on("message", (raw) => { void app.updateModelContext({ content: [{ type: "text", text: raw.toString() }] }); });
      await new Promise((resolve) => socket.once("open", resolve));
      entry.stop = async () => { socket.close(); await app.close(); await bridge.close(); };
    }

    {
      const { entry, got } = begin("realtime-observations", await Link.create(realtime.port, rttMs));
      const connection = await openState(entry.link.url(), "shared-browser", got);
      entry.stop = () => connection.close();
    }
  }

  await sleep(300);
  const before = arms.map((arm) => arm.link.bytes());
  const steps = person(seed);
  const start = now();
  const end = start + steps.at(-1)!.at + 1500;
  const eventLoop = watchEventLoop();
  const polling = pollers.map(({ intervalMs, phase, work }) => every(start, phase, intervalMs, end, work));
  for (const step of steps) {
    await sleepUntil(start + step.at);
    browser.change(step.patch);
  }
  await sleepUntil(end);
  await Promise.all(polling);
  const loop = eventLoop();
  await sleep(200);

  const minutes = (end - start) / 60_000;
  const rows = arms.map((arm, index) => {
    const bytes = arm.link.bytes();
    const own = readers.get(arm);
    const scale = own ? PHASES : 1;
    return {
      arm: arm.arm, app: arm.app, rttMs: arm.rttMs, intervalMs: arm.intervalMs,
      requestsPerMinute: (bytes.requests - before[index]!.requests) / scale / minutes,
      wireKBPerMinute: (bytes.up + bytes.down - before[index]!.up - before[index]!.down) / 1024 / scale / minutes,
      host: follow(own ?? [arm.updates], browser, start, end),
      model: own ? [] : TURNS_MS.map((turnMs) => ({ turnMs, ...atTurns(arm.updates, browser, start, end, turnMs) })),
    };
  });

  const input = await measureInput(baseline.port, realtime.port, inputAt);
  for (const stop of stops) stop();
  await Promise.all(arms.map(async (arm) => { await arm.stop(); await arm.link.close(); }));
  await Promise.all([baseline.close(), realtime.close()]);
  return { seed, seconds: (end - start) / 1000, changes: steps.length, eventLoop: loop, arms: rows, input };
}
const readers = new WeakMap<Arm, Update[][]>();

/** For each change, how long until a view at least that new was held; and how much of the time the view was stale. */
function follow(views: Update[][], browser: SharedBrowser, start: number, end: number) {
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
    for (let version = 1; version <= browser.version; version += 1) {
      possible += 1;
      if (!seen.has(version)) neverSeen += 1;
      const first = updates.find((update) => update.version >= version);
      if (first) delays.push(first.at - browser.changedAt[version]!);
      else notReached += 1;
    }
    // Stale whenever the newest version held is older than the version that existed at that moment.
    for (let version = 1; version <= browser.version; version += 1) {
      const from = browser.changedAt[version]!;
      const until = browser.changedAt[version + 1] ?? end;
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
function atTurns(updates: Update[], browser: SharedBrowser, start: number, end: number, turnMs: number) {
  const views = Array.from({ length: PHASES }, (_, phase) => {
    const view: Update[] = [];
    for (let at = start + ((phase / PHASES) * turnMs + 37) % turnMs; at < end; at += turnMs) {
      const latest = updates.findLast((update) => update.at <= at);
      if (latest && latest.at >= start && latest.version !== view.at(-1)?.version) view.push({ ...latest, at });
    }
    return view;
  });
  return follow(views, browser, start, end);
}

/** The other direction: how long the person's key presses take to reach the server. */
async function measureInput(toolPort: number, realtimePort: number, inputAt: number[]) {
  const KEYS = 100;
  const rows = [];
  for (const rttMs of RTTS_MS) {
    for (const via of ["tool-call", "realtime-app-message"] as const) {
      const link = await Link.create(via === "tool-call" ? toolPort : realtimePort, rttMs);
      const client = via === "tool-call" ? await connect(link.url()) : undefined;
      const connection = client ? undefined : await openState(link.url(), "shared-browser", () => {});
      if (client) await callTool(client, "browser_state");
      await sleep(200);
      inputAt.length = 0;
      const before = link.bytes();
      const sent: number[] = [];
      const replies: Array<Promise<unknown>> = [];
      const start = now();
      for (let n = 0; n < KEYS; n += 1) {
        await sleepUntil(start + n * 20);
        sent.push(now());
        if (client) replies.push(callTool(client, "browser_input", { n, key: "a" }));
        else connection!.input({ n, key: "a" });
      }
      await Promise.all(replies);
      await sleep(rttMs + 100);
      const bytes = link.bytes();
      const arrivals = sent.map((at, n) => ({ at, arrived: inputAt[n] })).filter((item) => item.arrived !== undefined);
      const outOfOrder = arrivals.filter((item, n) => n > 0 && item.arrived! < arrivals[n - 1]!.arrived!).length;
      rows.push({
        via, rttMs, sent: KEYS, arrived: arrivals.length, outOfOrder,
        delayMs: spread(arrivals.map((item) => item.arrived! - item.at)),
        bytesPerKey: Math.round((bytes.up + bytes.down - before.up - before.down) / KEYS),
      });
      await client?.close();
      await connection?.close();
      await link.close();
    }
  }
  return rows;
}

type Follow = ReturnType<typeof follow>;
export function summariseSharedControl(runs: Array<Awaited<ReturnType<typeof runSharedControl>>>) {
  const pool = (items: Follow[]) => {
    const mean = (pick: (item: Follow) => number) => Math.round(items.reduce((sum, item) => sum + pick(item), 0) / items.length * 10) / 10;
    const sum = (pick: (item: Follow) => number) => items.reduce((total, item) => total + pick(item), 0);
    return {
      delayMs: spread(items.flatMap((item) => item.delays)),
      p95PerRunMs: items.map((item) => spread(item.delays)?.p95 ?? null),
      statesNeverSeenPercent: Math.round(sum((item) => item.statesNeverSeen) / sum((item) => item.changes) * 100),
      changesNotReachedPercent: Math.round(sum((item) => item.changesNotReached) / sum((item) => item.changes) * 100),
      stalePercent: mean((item) => item.stalePercent), charsPerRun: Math.round(mean((item) => item.charsPerView)),
    };
  };
  return {
    arms: runs[0]!.arms.map((first, index) => {
      const same = runs.map((run) => run.arms[index]!);
      const mean = (pick: (arm: typeof first) => number) => Math.round(same.reduce((sum, arm) => sum + pick(arm), 0) / same.length * 10) / 10;
      return {
        arm: first.arm, needsApp: first.app, rttMs: first.rttMs, intervalMs: first.intervalMs,
        requestsPerMinute: mean((arm) => arm.requestsPerMinute), wireKBPerMinute: mean((arm) => arm.wireKBPerMinute),
        host: pool(same.map((arm) => arm.host)),
        modelAtTurns: first.model.map(({ turnMs }, turn) => ({ turnMs, ...pool(same.map((arm) => arm.model[turn]!)) })),
      };
    }),
    input: runs[0]!.input.map((first, index) => ({
      via: first.via, rttMs: first.rttMs, bytesPerKey: first.bytesPerKey,
      p50MsPerRun: runs.map((run) => run.input[index]!.delayMs?.p50), p95MsPerRun: runs.map((run) => run.input[index]!.delayMs?.p95),
      lost: runs.reduce((sum, run) => sum + run.input[index]!.sent - run.input[index]!.arrived, 0),
      outOfOrder: runs.reduce((sum, run) => sum + run.input[index]!.outOfOrder, 0),
    })),
  };
}
