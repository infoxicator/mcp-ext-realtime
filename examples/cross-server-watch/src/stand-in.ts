/**
 * NOT A MODEL. A script that takes the place of one, so that the comparison needs no key and gives the same answer to the same input.
 *
 * It gets only what a model would get: the text and images in the conversation. It finds the lights by decoding the pictures it was
 * given, and it does the clock arithmetic itself where the host did not. What it does not show is whether a real model would look as
 * carefully, or do that arithmetic correctly. It was written for this question, unlike the host.
 */
import type { Model } from "./host/agent.js";
import { jpegToPixels } from "./pictures.js";
import { FOLLOW } from "./question.js";
import { holes, iso } from "./timed.js";
import type { Flag, Order, Sound } from "./world.js";

interface Call { name: string; args: Record<string, unknown> }
interface Result { text: string; images: Buffer[]; isError?: boolean }
type Steps<T> = AsyncGenerator<Call[], T, Result[]>;
/** Something seen for a span of the host's time. `error` is null when the server's clock is unknown. */
interface Point { from: number; to: number; error: number | null }
interface Strength extends Point { peak: number }
interface Look extends Point { lit: boolean }
interface Tone extends Point { tone: number; knock: number }
interface Seen<P> { points: P[]; missing: Array<{ from: number; to: number }> }
/** When something started. Without `seen`, `sure` says whether it certainly did not. */
type Onset = { seen: true; low: number; high: number } | { seen: false; sure: boolean };

export interface Habits {
  /** Takes it that nothing happened when no Event came, without a look at the servers' history. */
  believeSilence?: boolean;
}

export function standIn({ believeSilence = false }: Habits = {}): Model {
  let steps: Steps<string> | undefined;
  return {
    label: "scripted stand-in, not a model",
    async next({ messages, tools }) {
      const last = messages.findLastIndex(({ role }) => role === "assistant");
      const results = messages.slice(last + 1).flatMap((message): Result[] => message.role === "tool"
        ? [{ text: message.content, images: message.images?.map(({ data }) => Buffer.from(data, "base64")) ?? [], isError: message.isError }] : []);
      const user = messages[0]!.role === "user" ? messages[0]!.content : "";
      if (last < 0) steps = work(user, new Set(tools.map(({ name }) => name)), believeSilence);
      const step = await steps!.next(results);
      return step.done ? { text: step.value, toolCalls: [] }
        : { text: "", toolCalls: step.value.map(({ name, args }, i) => ({ id: `call_${messages.length}_${i}`, name, arguments: args })) };
    },
  };
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
const json = (text: string) => JSON.parse(text.split("\n")[0]!) as Record<string, any>;

// ---- Reading what the host and the servers give ----------------------------------------------------

type What = "vibration" | "light" | "sound";
interface Range { from?: number; to?: number; max?: number }
interface Evidence { vibration(range: Range): Steps<Seen<Strength>>; light(range: Range): Steps<Seen<Look>>; sound(range: Range): Steps<Seen<Tone>> }

/** The host's history. Its times are already on one clock. */
class FromHost implements Evidence {
  constructor(private readonly names: Record<What, string | undefined>, private readonly since: number) {}

  private async *look(what: What, { from, to, max }: Range): Steps<{ data?: Record<string, any>; images: Buffer[]; missing: Array<{ from: number; to: number }> }> {
    const source = this.names[what];
    const nothing = { images: [], missing: [{ from: this.since, to: Date.now() }] };
    if (!source) return nothing;
    const [result] = yield [{ name: "look_back", args: { source, from: iso(from ?? this.since), ...(to && { to: iso(to) }), ...(max && { max }) } }];
    const data = result!.isError ? undefined : json(result!.text);
    if (!data?.kept) return nothing;
    const missing = ((data.missing ?? []) as Array<{ from: string; to: string }>).map((hole) => ({ from: Date.parse(hole.from) || this.since, to: Date.parse(hole.to) }));
    const start = Date.parse(data.kept.from);
    if (from === undefined && start - this.since > 500) missing.unshift({ from: this.since, to: start });
    return { data, images: result!.images, missing };
  }
  async *vibration(range: Range): Steps<Seen<Strength>> {
    const { data, missing } = yield* this.look("vibration", range);
    const error = data?.plusMinusMs ?? null;
    if (data?.states) return { missing, points: states(data).flatMap(([to, state, length]) => state.peak === undefined ? [] : [{ from: to - length, to, error, peak: state.peak }]) };
    return { missing, points: ((data?.parts ?? []) as Array<[string, number]>).map(([at, peak]) => ({ from: Date.parse(at), to: Date.parse(at) + data!.partMs, error, peak })) };
  }
  async *light(range: Range): Steps<Seen<Look>> {
    const { data, images, missing } = yield* this.look("light", range);
    const lit = await findLights(images);
    return { missing, points: ((data?.pictures ?? []) as string[]).map((at, i) => ({ from: Date.parse(at), to: Date.parse(at), error: data!.plusMinusMs, lit: lit[i]! })) };
  }
  async *sound(range: Range): Steps<Seen<Tone>> {
    const { data, missing } = yield* this.look("sound", { max: 100, ...range });
    const error = data?.plusMinusMs ?? null;
    if (data?.states) return { missing, points: states(data).flatMap(([to, state, length]) => state.sound?.toneHz === undefined ? [] : [{ from: to - length, to, error, tone: state.sound.toneHz, knock: state.sound.peakToAverage }]) };
    return { missing, points: ((data?.parts ?? []) as Array<[string, number, number, number]>).map(([at, , tone, knock]) => ({ from: Date.parse(at), to: Date.parse(at) + data!.partMs, error, tone, knock })) };
  }
}

/** [time, what the state says, how much time it is about] */
const states = (data: Record<string, any>) => (data.states as Array<[string, string]>).map(([at, text]): [number, Record<string, any>, number] => {
  const state = JSON.parse(text) as Record<string, any>;
  return [Date.parse(at), state, state.from ? Date.parse(state.capturedAt) - Date.parse(state.from) : 0];
});

/** The servers' own recordings. Each has its own clock, so their times first have to be moved to the host's. */
class FromServers implements Evidence {
  private readonly clocks = new Map<string, { low: number; high: number }>();
  /** Nothing after this can be in the last answer. */
  private asked = 0;
  constructor(private readonly tools: Set<string>, private readonly since: number) {}

  /** The server read its clock (`asOf`) between the two times that the host noted. */
  private learn(server: string, text: string) {
    const [asked, answered] = [...text.matchAll(/(?:asked|answered) ([\dT:.Z-]+)/g)].map(([, at]) => Date.parse(at!));
    this.asked = asked!;
    const now = Date.parse(json(text).asOf);
    const clock = this.clocks.get(server) ?? { low: -Infinity, high: Infinity };
    this.clocks.set(server, { low: Math.max(clock.low, now - answered! - 1), high: Math.min(clock.high, now - asked! + 1) });
  }
  private ahead(server: string) { const { low, high } = this.clocks.get(server)!; return { by: (low + high) / 2, error: Math.ceil((high - low) / 2) }; }
  knows(server: string) { return this.clocks.has(server); }
  toHost(server: string, time: string) { const { by, error } = this.ahead(server); return { at: Date.parse(time) - by, error }; }

  private async *ask(server: string, name: string, { from, to }: Range, args: Record<string, unknown> = {}): Steps<{ data: Record<string, any>; result: Result; time: (text: string) => number; error: number } | undefined> {
    if (!this.tools.has(name)) return undefined;
    // The first time, the clock is unknown, so ask for more than needed.
    const by = this.clocks.has(server) ? this.ahead(server).by : undefined;
    const range = by === undefined ? {} : { from: iso((from ?? this.since) + by), ...(to && { to: iso(to + by) }) };
    const [result] = yield [{ name, args: { ...range, ...args } }];
    if (result!.isError) return undefined;
    this.learn(server, result!.text);
    const { error } = this.ahead(server);
    return { data: json(result!.text), result: result!, time: (text) => this.toHost(server, text).at, error };
  }
  private gaps(points: Point[], oldest: number | undefined, { from, to }: Range, step: number) {
    return holes(points, Math.max(from ?? this.since, this.since), to ?? this.asked - 500, step)
      .concat(from === undefined && (oldest === undefined || oldest - this.since > 500) ? [{ from: this.since, to: oldest ?? Date.now() }] : []);
  }
  async *vibration(range: Range): Steps<Seen<Strength>> {
    const answer = yield* this.ask("vibration", "vibration_history", range, { parts: range.max ?? 100 });
    if (!answer) return { points: [], missing: [{ from: this.since, to: Date.now() }] };
    const { data, time, error } = answer;
    const points = (data.parts as Array<[string, number]>).map(([at, peak]) => ({ from: time(at), to: time(at) + data.partMs, error, peak }));
    return { points, missing: this.gaps(points, data.oldest && time(data.oldest), range, 100) };
  }
  async *light(range: Range): Steps<Seen<Look>> {
    const answer = yield* this.ask("camera", "camera_pictures", range, { max: range.max ?? 10 });
    if (!answer) return { points: [], missing: [{ from: this.since, to: Date.now() }] };
    const { data, result, time, error } = answer;
    const lit = await findLights(result.images);
    return {
      points: (data.pictures as string[]).map((at, i) => ({ from: time(at), to: time(at), error, lit: lit[i]! })),
      missing: range.from === undefined && data.oldest && time(data.oldest) - this.since > 500 ? [{ from: this.since, to: time(data.oldest) }] : [],
    };
  }
  async *sound(range: Range): Steps<Seen<Tone>> {
    const answer = yield* this.ask("camera", "machine_sound", range);
    if (!answer) return { points: [], missing: [{ from: this.since, to: Date.now() }] };
    const { data, result, time, error } = answer;
    const described = result.text.split("\n").slice(1).find((line) => line.startsWith("{"));
    if (!described) return { points: [], missing: [{ from: this.since, to: Date.now() }] };
    const { parts, partMs } = JSON.parse(described) as { parts: number[][]; partMs: number };
    const points = parts.map(([at, , tone, knock]) => ({ from: time(data.from) + at!, to: time(data.from) + at! + partMs, error, tone: tone!, knock: knock! }));
    return { points, missing: this.gaps(points, data.oldest && time(data.oldest), range, 250) };
  }
}

/** The host's history, and the servers' recordings for the times that it lacks. */
class FromBoth implements Evidence {
  constructor(private readonly host: Evidence, private readonly servers: Evidence) {}
  private async *fill<K extends What>(what: K, range: Range): Steps<Awaited<ReturnType<Evidence[K]> extends Steps<infer S> ? S : never>> {
    const own = (yield* this.host[what](range) as Steps<Seen<Point>>);
    if (!own.missing.length && own.points.length) return own as never;
    const other = (yield* this.servers[what](range) as Steps<Seen<Point>>);
    const inside = other.points.filter((point) => !own.points.length || own.missing.some((hole) => point.to >= hole.from - 200 && point.from <= hole.to + 200));
    return { points: [...own.points, ...inside].sort((a, b) => a.from - b.from), missing: other.missing } as never;
  }
  vibration(range: Range) { return this.fill("vibration", range); }
  light(range: Range) { return this.fill("light", range); }
  sound(range: Range) { return this.fill("sound", range); }
}

/** Looks at the pictures themselves: is there a bright spot of colour? Everything else in this scene is grey. */
async function findLights(images: Buffer[]): Promise<boolean[]> {
  if (!images.length) return [];
  return (await jpegToPixels(images)).map((pixels) => {
    let bright = 0;
    for (let at = 0; at < pixels.length; at += 3) {
      const [r, g, b] = [pixels[at]!, pixels[at + 1]!, pixels[at + 2]!];
      if (Math.max(r, g, b) > 150 && Math.max(r, g, b) - Math.min(r, g, b) > 90) bright += 1;
    }
    return bright >= 20;
  });
}

// ---- Working it out --------------------------------------------------------------------------------

const widen = (point: Point) => point.error ?? Infinity;

async function* whenVibrationBegan(evidence: Evidence): Steps<Onset> {
  let { points, missing } = yield* evidence.vibration({ max: 60 });
  const usual = median(points.map(({ peak }) => peak));
  const find = () => {
    const loud = points.findIndex(({ peak }) => peak > 4 * usual);
    return loud < 0 ? undefined : { before: points[loud - 1], first: points[loud]! };
  };
  let found = find();
  if (!found) return { seen: false, sure: points.length > 0 && !missing.length };
  for (let i = 0; i < 2 && found.before && found.first.to - found.before.to > 25; i++) {
    const closer = (yield* evidence.vibration({ from: found.before.to - 60, to: found.first.to + 20, max: 60 })).points;
    points = [...points.filter((point) => point.to <= found!.before!.to - 60), ...closer].sort((a, b) => a.from - b.from);
    const next = find();
    if (!next?.before || next.first.to - next.before.to >= found.first.to - found.before.to) break;
    found = next;
  }
  // The last quiet sample was up to one interval before the quiet part ended.
  return { seen: true, low: found.before ? found.before.to - 10 - widen(found.before) : -Infinity, high: found.first.to + widen(found.first) };
}

async function* whenLightCame(evidence: Evidence): Steps<Onset> {
  let { points, missing } = yield* evidence.light({ max: 10 });
  const find = () => {
    const on = points.findIndex(({ lit }) => lit);
    return on < 0 ? undefined : { before: points[on - 1], first: points[on]! };
  };
  let found = find();
  if (!found) return { seen: false, sure: points.length > 1 && !missing.length };
  for (let i = 0; i < 3 && found.before && found.first.from - found.before.from > 110; i++) {
    const { before, first }: { before: Look; first: Look } = { before: found.before, first: found.first };
    const closer = (yield* evidence.light({ from: before.from + 5, to: first.from - 5, max: 8 })).points.filter(({ from }) => from > before.from + 5 && from < first.from - 5);
    if (!closer.length) break;
    points = [before, ...closer, first].sort((a, b) => a.from - b.from);
    found = find()!;
  }
  return { seen: true, low: found.before ? found.before.from - widen(found.before) : -Infinity, high: found.first.from + widen(found.first) };
}

function compareSound({ points }: Seen<Tone>, began: number | undefined, lastsMs: number): Sound | "unknown" {
  const until = began ?? points.at(0)!?.from + 3000;
  const before = points.filter(({ to }) => to <= until);
  const after = points.filter(({ from }) => from >= until && from < until + lastsMs).slice(-6);
  if (before.length < 2 || after.length < 2) return "unknown";
  const [tone, knock] = [median(before.map((part) => part.tone)), median(before.map((part) => part.knock))];
  if (median(after.map((part) => part.knock)) > 1.6 * knock) return "knocking";
  if (median(after.map((part) => part.tone)) < 0.88 * tone) return "lower tone";
  return "unchanged";
}

function inOrder(vibration: Onset, light: Onset): Order {
  if (vibration.seen && light.seen) return vibration.high < light.low ? "vibration first" : light.high < vibration.low ? "light first" : "unknown";
  if (vibration.seen) return !light.seen && light.sure ? "only vibration" : "unknown";
  if (light.seen) return vibration.sure ? "only light" : "unknown";
  return vibration.sure && light.sure ? "neither" : "unknown";
}

/** The guide in the maintenance log, as this script understands it. */
function whatToReport(order: Order, sound: Sound | "unknown", quiet: boolean, plannedWork: boolean): Flag {
  if (plannedWork) return "none";
  if (sound === "unchanged" && (quiet || order === "only vibration")) return "none";
  if (order === "vibration first" && sound === "knocking") return "bearing";
  if (order === "light first" && sound === "lower tone") return "drive";
  return "inspection";
}

async function* work(user: string, tools: Set<string>, believeSilence: boolean): Steps<string> {
  if (user === FOLLOW) {
    const [listed] = yield [{ name: "live_sources", args: {} }];
    const sources = JSON.parse(listed!.text) as Array<{ name: string }>;
    const answers = yield sources.map(({ name }) => ({ name: "follow_source", args: { source: name } }));
    return answers.map(({ text }) => text).join(" ");
  }
  const watching = user.startsWith("Keep watch");
  const began = Date.parse(user.match(/It is now ([\dT:.Z-]+Z)/)![1]!);
  const window = Number(user.match(/^Look at the last (\d+) seconds/)?.[1] ?? 8) * 1000;
  let since = began - window;
  const given = watching ? user.match(/when the watch began[^\n]*\n([^\n]+)/)?.[1] : undefined;
  let log = given ? json(given) : undefined;

  const events = user.includes("Events that the host received") ? user.split("Events that the host received")[1]!.split("\n").filter((line) => line.startsWith("{")).map(json) : undefined;
  const listensFor = user.match(/listens for these Events: ([^\n]*)\./)?.[1] ?? "";
  const names: Record<What, string | undefined> = { vibration: undefined, light: undefined, sound: undefined };
  const opening: Call[] = [...(log ? [] : [{ name: "maintenance_log", args: {} }]), ...(tools.has("live_sources") ? [{ name: "live_sources", args: {} }] : [])];
  const opened = opening.length ? yield opening : [];
  if (!log) log = json(opened[0]!.text);
  if (tools.has("live_sources")) {
    for (const { name, title, status } of JSON.parse(opened.at(-1)!.text.split("\n")[0]!) as Array<{ name: string; title: string; status: string }>) {
      if (!/live|connection lost/.test(status)) continue;
      if (/vibration/i.test(title)) names.vibration = name;
      else if (/camera/i.test(title)) names.light = name;
      else if (/microphone|sound/i.test(title)) names.sound = name;
    }
  }
  const make = (): Evidence => {
    const servers = new FromServers(tools, since);
    if (!tools.has("look_back")) return servers;
    const host = new FromHost(names, since);
    return tools.has("camera_pictures") || tools.has("vibration_history") ? new FromBoth(host, servers) : host;
  };

  if (watching) {
    // Something new can still be going on. Look for its first sign, then give it time to show the rest.
    const firstSign = async function* (): Steps<number | undefined> {
      const evidence = make();
      const vibration = yield* whenVibrationBegan(evidence);
      const heard = (yield* evidence.sound({})).points;
      const [tone, knock] = [median(heard.slice(0, 8).map((part) => part.tone)), median(heard.slice(0, 8).map((part) => part.knock))];
      const odd = heard.find((part) => part.knock > 1.6 * knock || part.tone < 0.88 * tone);
      const signs = [...(vibration.seen ? [vibration.high] : []), ...(odd ? [odd.from] : [])];
      return signs.length ? Math.min(...signs) : undefined;
    };
    /** An Event can arrive long after what it is about, so go by its own time. That is the server's, so first ask that server for its clock. */
    const firstEvent = async function* (): Steps<number> {
      const servers = new FromServers(tools, since);
      const times: number[] = [];
      for (const { name, receivedAt, data } of events!) {
        const server = name === "vibration_above_limit" ? "vibration" : "camera";
        if (!servers.knows(server)) yield* server === "vibration" ? servers.vibration({ max: 1 }) : servers.light({ max: 1 });
        times.push(Math.min(Date.parse(receivedAt), servers.knows(server) ? servers.toHost(server, data.capturedAt).at : Infinity));
      }
      return Math.min(...times);
    };
    const sign = events?.length ? yield* firstEvent() : yield* firstSign();
    if (sign === undefined) return finish("neither", "unchanged", "none", "Nothing happened.");
    const wait = sign + 3000 - Date.now();
    if (wait > 0) {
      const [result] = yield [{ name: "wait", args: { seconds: wait / 1000 } }];
      events?.push(...result!.text.split("\n").filter((line) => line.startsWith("{")).map(json));
    }
    // What was before that is only needed to know what is usual.
    since = sign - 2500;
  }

  let order: Order = "unknown";
  let sound: Sound | "unknown" = "unknown";
  let quiet = false;
  let newest = Date.now();
  for (let attempt = 0; attempt < (watching ? 3 : 1); attempt++) {
    if (attempt) yield [{ name: "wait", args: { seconds: 1 } }];
    const evidence = make();
    newest = Date.now();
    // An Event says when something began, so there is no need to search for it. No Event proves nothing: it can be late, or the server may not know
    // what to look for. So then look, unless this script is told to believe it.
    let vibration: Onset;
    let light: Onset;
    if (events && !tools.has("look_back")) {
      const servers = evidence as FromServers;
      const at = (name: string, test: (data: Record<string, any>) => boolean = () => true) => events.find((event) => event.name === name && test(event.data))?.data.capturedAt as string | undefined;
      const [shook, lamp] = [at("vibration_above_limit"), at("warning_lamp_changed", ({ on }) => on)];
      // One small request to each server tells how its clock relates to the host's.
      if (shook) yield* servers.vibration({ max: 1 });
      const unknown: Onset = { seen: false, sure: false };
      vibration = shook ? servers.knows("vibration") ? around(servers.toHost("vibration", shook), 10) : unknown
        : believeSilence ? { seen: false, sure: listensFor.includes("vibration_above_limit") } : yield* whenVibrationBegan(servers);
      if (lamp) yield* servers.light({ max: 1 });
      light = lamp ? servers.knows("camera") ? around(servers.toHost("camera", lamp), 100) : unknown
        : believeSilence ? { seen: false, sure: listensFor.includes("warning_lamp_changed") } : yield* whenLightCame(servers);
    } else {
      vibration = yield* whenVibrationBegan(evidence);
      light = yield* whenLightCame(evidence);
    }
    const start = Math.min(...[vibration, light].flatMap((onset) => onset.seen && Number.isFinite(onset.low) ? [onset.low] : []));
    const heard = yield* evidence.sound({});
    // In a longer time, the machine can sound as usual again before the end.
    sound = compareSound(heard, Number.isFinite(start) ? start : undefined, window > 10_000 ? 5000 : Infinity);
    if (sound === "unchanged" && heard.missing.length) sound = "unknown";
    order = inOrder(vibration, light);
    quiet = !vibration.seen && vibration.sure;
    // Only data that is still on its way can settle more.
    if ([vibration, light].every((onset) => onset.seen || onset.sure) && sound !== "unknown") break;
  }

  let report = whatToReport(order, sound, quiet, log.plannedWorkInProgress);
  let note = "";
  for (let attempt = 0; report !== "none" && attempt < 2; attempt++) {
    const [result] = yield [{ name: "report_incident", args: { category: report, reason: `Order: ${order}. Sound: ${sound}.`, revision: log.revision, observedAt: iso(newest) } }];
    if (!result!.isError) { note = "Reported."; break; }
    const answer = json(result!.text);
    if (answer.revision === undefined) { note = answer.why; break; }
    log = answer;
    note = "The log had changed, so the decision was made again.";
    report = whatToReport(order, sound, quiet, answer.plannedWorkInProgress);
  }
  return finish(order, sound, report, note);
}

/** The first picture or sample that showed it, so it began up to one step earlier. */
const around = ({ at, error }: { at: number; error: number }, step: number): Onset => ({ seen: true, low: at - step - error, high: at + error });

const finish = (order: Order, sound: Sound | "unknown", reported: Flag, note: string) =>
  `Order: ${order}. Sound: ${sound}. Reported: ${reported}. ${note}\n${JSON.stringify({ order, sound, reported })}`;
