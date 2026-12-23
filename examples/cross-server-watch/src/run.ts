/** Runs one incident once, with every way of delivery at the same time, and scores what each led to. */
import { setTimeout as sleep } from "node:timers/promises";
import { watchEventLoop } from "../../../evidence/src/lib/util.js";
import { runAgent, type Outcome } from "./host/agent.js";
import { onUnusual, type View } from "./host/history.js";
import { Host, type HostTool } from "./host/host.js";
import type { PollRecipe } from "./host/poll.js";
import { Network, type Lab } from "./lab.js";
import { question, watch, type Received } from "./question.js";
import { standIn } from "./stand-in.js";
import { HOST_KEEPS_MS, LENGTH_MS, type Flag, type Order, type Scenario, type Sound } from "./world.js";

export const SOURCES = { camera: "press-camera", sound: "press-microphone", vibration: "press-vibration" };
const POLL_EVERY_MS = 2000;
const RECIPES: Record<string, PollRecipe> = {
  [SOURCES.camera]: { tool: "camera_pictures", kind: "picture", everyMs: POLL_EVERY_MS, args: { max: 60 } },
  [SOURCES.sound]: { tool: "machine_sound", kind: "sound", everyMs: POLL_EVERY_MS },
  [SOURCES.vibration]: { tool: "vibration_history", kind: "samples", everyMs: POLL_EVERY_MS },
};

/** The two "watch" feeds are the same as the ones without it. They exist so that a watcher's traffic is counted apart. */
type Feed = "realtime" | "polled" | "subscribed" | "none" | "events" | "none, watch" | "events, watch";
const FEEDS = ["realtime", "polled", "subscribed", "none", "events", "none, watch", "events, watch"] as const;
interface Arm { name: string; feed: Feed; believeSilence?: boolean; view?: View; history: boolean; serverTools: boolean; group: "delivery" | "what the host keeps" | "clocks" }

/** The groups after the first use the very same data as "realtime", so only the named thing differs. */
export const ARMS: Arm[] = [
  { name: "realtime, host history", feed: "realtime", history: true, serverTools: false, group: "delivery" },
  { name: "polled tools, host history", feed: "polled", history: true, serverTools: false, group: "delivery" },
  { name: "subscribed state, host history", feed: "subscribed", history: true, serverTools: false, group: "delivery" },
  { name: "server history tools", feed: "none", history: false, serverTools: true, group: "delivery" },
  { name: "Events and server history tools", feed: "events", history: false, serverTools: true, group: "delivery" },
  { name: "Events believed, server history tools", feed: "events", believeSilence: true, history: false, serverTools: true, group: "delivery" },
  { name: "realtime, host and server history", feed: "realtime", history: true, serverTools: true, group: "delivery" },
  { name: "realtime, 1 picture a second", feed: "realtime", view: { pictureEveryMs: 1000 }, history: true, serverTools: false, group: "what the host keeps" },
  { name: "realtime, host keeps 4 s", feed: "realtime", view: { keepMs: 4000 }, history: true, serverTools: false, group: "what the host keeps" },
  { name: "realtime, newest only", feed: "realtime", view: { latestOnly: true }, history: true, serverTools: false, group: "what the host keeps" },
  { name: "realtime, arrival times", feed: "realtime", view: { clock: "arrival" }, history: true, serverTools: false, group: "clocks" },
  { name: "realtime, servers' times believed", feed: "realtime", view: { clock: "stated" }, history: true, serverTools: false, group: "clocks" },
];
interface Watcher { name: string; feed: Feed; wake: "every 3 s" | "host notices" | "Event"; history: boolean; serverTools: boolean }
export const WATCHERS: Watcher[] = [
  { name: "realtime, a turn every 3 s", feed: "realtime", wake: "every 3 s", history: true, serverTools: false },
  { name: "server history, a turn every 3 s", feed: "none, watch", wake: "every 3 s", history: false, serverTools: true },
  { name: "realtime, host notices", feed: "realtime", wake: "host notices", history: true, serverTools: false },
  { name: "polled tools, host notices", feed: "polled", wake: "host notices", history: true, serverTools: false },
  { name: "Events wake the model", feed: "events, watch", wake: "Event", history: false, serverTools: true },
];

export type Mark = "right" | "undecided" | "wrong";
export type Action = "right" | "right, none" | "cautious" | "missed" | "false alarm" | "wrong kind";
export interface AskRow { arm: string; order: string; sound: string; flag: Flag; marks: { order: Mark; sound: Mark }; action: Action; cost: Outcome["cost"]; askKB: number; tookMs: number }
/** `wokeMs`: from the first thing that happened to the turn that saw it. `delayMs`: from the last thing that happened to the report. */
export interface WatchRow { arm: string; flag: Flag; action: Action; delayMs?: number; wokeMs?: number; wakes: number; refusedStale: number; cost: Outcome["cost"] }
export interface FeedRow { feed: Feed; followKB: number; requests: number }
export interface RunResult {
  scenario: Pick<Scenario, "id" | "kind" | "condition" | "seed" | "truth" | "expected">;
  asks: AskRow[]; watches: WatchRow[]; feeds: FeedRow[]; eventLoopP99Ms: number;
}

export function markOf<T extends string>(answer: string, expected: T): Mark {
  return answer === expected ? "right" : answer === "unknown" ? "undecided" : "wrong";
}
export function actionOf(flag: Flag, expected: Flag): Action {
  if (flag === expected) return flag === "none" ? "right, none" : "right";
  if (flag === "none") return "missed";
  if (expected === "none") return "false alarm";
  return flag === "inspection" ? "cautious" : "wrong kind";
}
export function answerOf(text: string): { order: string; sound: string } {
  const line = text.split("\n").findLast((part) => part.trim().startsWith("{"));
  try {
    const { order, sound } = JSON.parse(line ?? "{}") as Record<string, unknown>;
    return { order: String(order ?? "no answer"), sound: String(sound ?? "no answer") };
  } catch {
    return { order: "no answer", sound: "no answer" };
  }
}

/** What the maintenance server really has, not what the model says. */
export async function reportedBy(host: Host): Promise<Flag> {
  const tool = host.tools({ history: false }).find(({ name }) => name === "list_incidents")!;
  const { incidents } = JSON.parse((await tool.call({})).text.split("\n")[0]!) as { incidents: Array<{ category: Flag }> };
  return incidents[0]?.category ?? "none";
}

export async function runScenario(lab: Lab, scenario: Scenario): Promise<RunResult> {
  const ports = await lab.prepare(scenario);
  const closers: Array<() => Promise<void>> = [];
  const stopWatchingLoop = watchEventLoop();
  try {
    const approve = () => true;
    /** A session's own connection to the maintenance server, so that each has its own incidents. */
    const desk = async (account: string) => {
      const host = new Host({ keepMs: 0, consent: () => false, approve });
      closers.push(() => host.close());
      await host.connect(`http://127.0.0.1:${ports.maintenance}/mcp`, account);
      return host;
    };
    const feeds = new Map<Feed, { host: Host; network: Network; types?: string[] }>();
    for (const feed of FEEDS) {
      const network = await Network.create(ports);
      const host = new Host({
        keepMs: HOST_KEEPS_MS, approve, offline: () => network.down, consent: (asked) => !(scenario.refuseCamera && asked.includes("Camera")),
      });
      closers.push(async () => { await host.close(); await network.close(); });
      await host.connect(network.url("camera"));
      await host.connect(network.url("telemetry"));
      if (scenario.refuseCamera) host.block("camera_pictures");
      feeds.set(feed, { host, network });
    }
    const hostOf = (feed: Feed) => feeds.get(feed)!.host;
    const names = Object.values(SOURCES);
    await Promise.all([
      ...names.map((name) => hostOf("realtime").follow(name)),
      ...names.map((name) => hostOf("subscribed").subscribe(name)),
      ...names.map((name) => hostOf("polled").poll(name, RECIPES[name]!)),
      ...(["events", "events, watch"] as const).map(async (feed) => {
        feeds.get(feed)!.types = await hostOf(feed).listen(scenario.refuseCamera ? ["warning_lamp_changed"] : []);
      }),
    ]);
    const toolsFor = (arm: Pick<Arm, "feed" | "history" | "serverTools" | "view">, own: Host): HostTool[] => [
      ...hostOf(arm.feed).tools({ view: arm.view, history: arm.history, only: () => arm.serverTools }),
      ...own.tools({ history: false }).filter(({ from }) => from !== "host"),
    ];
    const eventsFor = (feed: Feed): Received | undefined => feed.startsWith("events") ? { types: feeds.get(feed)!.types!, events: [...hostOf(feed).events], gaps: [...hostOf(feed).eventGaps] } : undefined;
    const desks = new Map(await Promise.all([...ARMS, ...WATCHERS].map(async ({ name }) => [name, await desk(name)] as const)));

    const startAt = Date.now() + 300;
    lab.begin(startAt);
    const until = (ms: number) => sleep(Math.max(0, startAt + ms - Date.now()));
    if (scenario.outage) {
      void until(scenario.outage.from).then(() => { for (const { network } of feeds.values()) network.cut(); });
      void until(scenario.outage.to).then(() => { for (const { network } of feeds.values()) network.restore(); });
    }

    const watches = WATCHERS.map(async (watcher): Promise<WatchRow> => {
      const own = desks.get(watcher.name)!;
      const log = (await own.tools({ history: false }).find(({ name }) => name === "maintenance_log")!.call({})).text.split("\n")[0]!;
      const total = { turns: 0, toolCalls: 0, textChars: 0, images: 0 };
      let [wakes, refusedStale] = [0, 0];
      let reportedAt: number | undefined;
      let wokeAt: number | undefined;
      let done = false;
      let busy: Promise<void> | undefined;
      const wake = (why: string) => {
        if (done || busy) return;
        wakes += 1;
        const began = Date.now();
        busy = (async () => {
          const { answer, messages, cost } = await runAgent({ model: standIn(), tools: toolsFor(watcher, own), user: watch(log, why, eventsFor(watcher.feed)) });
          for (const key of Object.keys(total) as Array<keyof typeof total>) total[key] += cost[key];
          for (const message of messages) {
            if (message.role !== "tool" || message.name !== "report_incident") continue;
            if (message.isError) refusedStale += 1;
            else reportedAt = Date.parse((JSON.parse(message.content.split("\n")[0]!) as { incident: { at: string } }).incident.at);
          }
          const { order, sound } = answerOf(answer);
          // Something happened and the model decided. One decision for each watch is enough here.
          if (order !== "neither" || sound !== "unchanged") {
            done = true;
            wokeAt = began;
          }
        })().finally(() => { busy = undefined; });
      };
      if (watcher.wake === "Event") hostOf(watcher.feed).onEvent(({ name, data }) => { if ((data as { on?: boolean }).on !== false) wake(`the Event ${name}`); });
      else if (watcher.wake === "host notices") for (const history of hostOf(watcher.feed).histories.values()) onUnusual(history, wake);
      else for (let at = 3000; at < LENGTH_MS; at += 3000) void until(at).then(() => wake("three seconds passed"));
      await until(LENGTH_MS + 500);
      await busy;
      const flag = await reportedBy(own);
      // Nobody can decide before the last thing began.
      const decidable = startAt + Math.max(...[scenario.truth.vibrationAt, scenario.truth.lightAt, scenario.truth.soundAt].map((at) => at ?? 0));
      const first = startAt + Math.min(...[scenario.truth.vibrationAt, scenario.truth.lightAt].map((at) => at ?? Infinity));
      return { arm: watcher.name, flag, action: actionOf(flag, scenario.expected.flag), ...(reportedAt && { delayMs: Math.round(reportedAt - decidable) }), ...(wokeAt && Number.isFinite(first) && { wokeMs: Math.round(wokeAt - first) }), wakes, refusedStale, cost: total };
    });

    await until(LENGTH_MS);
    const before = new Map([...feeds].map(([feed, { host, network }]) => [feed, { bytes: network.used.bytes + host.mediaBytes, requests: network.used.requests }]));
    /** Every way is asked at the same moment. Otherwise the last 10 seconds would be other seconds for those that run later. */
    const askedAt = Date.now();
    const ask = async (arm: Arm, counted: boolean): Promise<AskRow> => {
      const own = desks.get(arm.name)!;
      const { network } = feeds.get(arm.feed)!;
      const [bytes, began] = [network.used.bytes, Date.now()];
      const outcome = await runAgent({ model: standIn(arm), tools: toolsFor(arm, own), user: question(eventsFor(arm.feed), askedAt) });
      const tookMs = Date.now() - began;
      const { order, sound } = answerOf(outcome.answer);
      const flag = await reportedBy(own);
      return {
        arm: arm.name, order, sound, flag, marks: { order: markOf<Order>(order, scenario.expected.order), sound: markOf<Sound>(sound, scenario.expected.sound) },
        action: actionOf(flag, scenario.expected.flag), cost: outcome.cost, tookMs,
        // Realtime and polling go on meanwhile, so only what the model itself asked for is counted. Looking back at the host costs no network.
        askKB: counted ? Math.round((network.used.bytes - bytes) / 1024) : 0,
      };
    };
    // The ways of delivery first. The others only look at the host's history in another way, as it was when the question came.
    const separate = ARMS.filter(({ group }) => group === "delivery");
    const asks = [
      ...await Promise.all(separate.map((arm) => ask(arm, arm.serverTools))),
      ...await Promise.all(ARMS.filter((arm) => !separate.includes(arm)).map((arm) => ask({ ...arm, view: { ...arm.view, asOf: askedAt } }, false))),
    ];
    const { id, kind, condition, seed, truth, expected } = scenario;
    return {
      scenario: { id, kind, condition, seed, truth, expected }, asks, watches: await Promise.all(watches),
      feeds: [...before].map(([feed, { bytes, requests }]) => ({ feed, followKB: Math.round(bytes / 1024), requests })),
      eventLoopP99Ms: stopWatchingLoop().p99Ms,
    };
  } finally {
    await Promise.all(closers.map((close) => close().catch(() => {})));
    await lab.reset();
  }
}
