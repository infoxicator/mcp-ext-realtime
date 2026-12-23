/** A short, bounded memory of one source, on the host. Older data is deleted, and everything is when the user stops the source. */
import { describeSound } from "../sound.js";
import { buckets, holes, iso, spreadOut } from "../timed.js";
import { type ClockEstimate, type ClockMode } from "./clock.js";

type Content<Picture> =
  | { kind: "picture"; jpeg: Picture }
  | { kind: "picture"; vp8: Buffer; keyframe: boolean }
  | { kind: "samples"; unit: string; intervalMs: number; values: number[] }
  | { kind: "sound"; rate: number; pcm: Int16Array }
  | { kind: "state"; text: string };
/** `from` and `to` are the server's times when `timed`, and otherwise the host's time of arrival. */
export type Item<Picture = Buffer> = Content<Picture> & {
  from: number; to: number; arrived: number; timed: boolean;
  /** How far the host itself can be off with these times, on top of the clocks. */
  offByMs?: number;
};
export type Kind = Content<unknown>["kind"];
export type Status = "live" | "connection lost" | "stopped by the user" | "refused by the user";

export interface View {
  clock?: ClockMode;
  /** Keep only pictures at least this far apart. */
  pictureEveryMs?: number;
  /** Remember nothing: only the newest picture, or the last moment of sound and samples. */
  latestOnly?: boolean;
  /** Look back no further than this. */
  keepMs?: number;
  /** For tests: show what there was at this time, so that views that are tried one after another see the same. */
  asOf?: number;
}
export interface Looked<Picture> { data: Record<string, unknown>; images: Picture[] }
/** Decodes a run of encoded pictures, which starts with a complete one, and returns those at the given places. */
export type Decode<Picture> = (run: Buffer[], places: number[]) => Promise<Picture[]>;

const USUAL_STEP: Record<Kind, number> = { picture: 100, samples: 100, sound: 20, state: 500 };
const SOUND_PART_MS = 250;

/** `Picture` is whatever the host shows its model: bytes in Node, base64 in a browser. */
export class SourceHistory<Picture = Buffer> {
  status: Status = "live";
  private items: Array<Item<Picture>> = [];
  private readonly listeners = new Set<(item: Item<Picture>) => void>();
  /** Gets what is new before the model looks, for a source that does not send it by itself. */
  refresh?: () => Promise<void>;

  constructor(
    readonly name: string, readonly server: string, readonly title: string, readonly description: string,
    readonly clock: ClockEstimate, private readonly keepMs: number,
    private readonly decode?: Decode<Picture>,
  ) {}

  add(item: Item<Picture>) {
    if (this.status === "stopped by the user" || this.status === "refused by the user") return;
    this.items.push(item);
    const oldest = Date.now() - this.keepMs;
    if (this.items[0]!.arrived < oldest - 1000) this.items = this.items.filter(({ arrived }) => arrived >= oldest);
    for (const listener of this.listeners) listener(item);
  }
  onItem(listener: (item: Item<Picture>) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }

  /** The user withdrew their consent, so what was kept goes too. */
  forget(status: "stopped by the user" | "refused by the user") {
    this.status = status;
    this.items = [];
  }

  get kinds(): Kind[] { return [...new Set(this.items.map(({ kind }) => kind))]; }

  /** What the model may see between two host times. `max` limits how much, not how far. */
  async look({ from, to, max }: { from?: number; to?: number; max?: number }, view: View = {}): Promise<Looked<Picture>> {
    const lookedAt = Date.now();
    await this.refresh?.();
    const mode = view.clock ?? "measured";
    const now = view.asOf ?? Date.now();
    const items = view.asOf ? this.items.filter(({ arrived }) => arrived <= now) : this.items;
    const placed = items.map((item) => {
      if (!item.timed || mode === "arrival") return { item, from: item.arrived - (item.to - item.from), to: item.arrived, plusMinusMs: mode === "arrival" ? 0 : null };
      const { at, plusMinusMs } = this.clock.toHost(item.from, mode);
      return { item, from: at, to: at + item.to - item.from, plusMinusMs: plusMinusMs === null ? null : plusMinusMs + (item.offByMs ?? 0) };
    }).filter(({ item, from }) => item.kind === items.at(-1)!.kind && from >= now - (view.keepMs ?? this.keepMs)).sort((a, b) => a.from - b.from);
    const base: Record<string, unknown> = { source: this.name, status: this.status, now: iso(now) };
    const first = placed[0];
    const last = placed.at(-1);
    if (!first || !last) return { data: { ...base, note: "Nothing is kept for this source." }, images: [] };
    const [start, end] = view.latestOnly ? [last.to - (last.item.kind === "sound" ? 1000 : last.item.kind === "samples" ? 100 : 0), Infinity]
      : [from ?? first.from, to ?? Math.max(now, last.to)];
    let found = placed.filter((entry) => entry.to >= start && entry.from <= end);
    const { pictureEveryMs } = view;
    if (pictureEveryMs && first.item.kind === "picture") {
      // Counted from the first one that is kept, so that asking twice shows the same pictures.
      const slot = ({ from }: { from: number }) => Math.floor((from - first.from + 1) / pictureEveryMs);
      const thinned = new Set(placed.filter((entry, i) => i === 0 || slot(entry) !== slot(placed[i - 1]!)));
      found = found.filter((entry) => thinned.has(entry));
    }
    const kind = first.item.kind;
    // Newer data can still be on its way, so the last half second does not count as a hole. Nor does the time that getting it took.
    const until = Math.min(end, (view.asOf ?? lookedAt) - 500);
    const missing = view.latestOnly ? [{ from: "the beginning", to: iso(start) }]
      : holes(found, start, until, usualStep(found, kind)).map((hole) => ({ from: iso(hole.from), to: iso(hole.to) }));
    const data = {
      ...base, times: "host clock", plusMinusMs: worst(found.map(({ plusMinusMs }) => plusMinusMs)),
      kept: { from: iso(first.from), to: iso(last.to) }, ...(missing.length && { missing }),
    };

    if (kind === "samples") {
      const samples = found.flatMap(({ item, from }) => item.kind === "samples" ? item.values.map((value, i) => ({ at: from + i * item.intervalMs, value })) : []);
      const { unit, intervalMs } = first.item as Item<Picture> & { kind: "samples" };
      const { width, rows } = buckets(samples, start, Math.min(end, last.to), Math.min(max ?? 40, 100), intervalMs);
      return { data: { ...data, unit, partMs: Math.round(width), columns: ["start", "peak", "mean"], parts: rows.map((row) => [iso(row.from), row.peak, row.mean]) }, images: [] };
    }
    if (kind === "sound") {
      // Parts are cut at holes, so that no part mixes sound from before and after one.
      const runs: Array<{ from: number; to: number; pcm: Int16Array[]; rate: number }> = [];
      for (const { item, from, to } of found) {
        if (item.kind !== "sound") continue;
        const run = runs.at(-1);
        if (run && from - run.to < 60) { run.pcm.push(item.pcm); run.to = to; } else runs.push({ from, to, pcm: [item.pcm], rate: item.rate });
      }
      const parts = runs.flatMap((run) => describeSound(concat(run.pcm), run.rate, SOUND_PART_MS).map((part) =>
        [iso(run.from + part.atMs), part.levelDb, part.toneHz, part.peakToAverage]));
      return { data: { ...data, note: "Sound as numbers. Knocks and clicks raise peakToAverage.", partMs: SOUND_PART_MS, columns: ["start", "levelDb", "toneHz", "peakToAverage"], parts }, images: [] };
    }
    if (kind === "state") {
      return { data: { ...data, states: spreadOut(found, max ?? 40).map(({ item, to }) => [iso(to), item.kind === "state" ? item.text : ""]) }, images: [] };
    }
    const chosen = spreadOut(found, Math.min(max ?? 8, 20));
    return { data: { ...data, available: found.length, pictures: chosen.map(({ from }) => iso(from)) }, images: await this.jpegs(chosen.map(({ item }) => item)) };
  }

  private async jpegs(chosen: Array<Item<Picture>>): Promise<Picture[]> {
    const ready = chosen.map((item) => "jpeg" in item ? item.jpeg : undefined);
    if (ready.every((jpeg) => jpeg)) return ready as Picture[];
    // Decode from the last complete picture before the first one wanted.
    const all = this.items.flatMap((item) => "vp8" in item ? [item] : []);
    const start = all.slice(0, all.indexOf(chosen[0] as typeof all[number]) + 1).findLastIndex(({ keyframe }) => keyframe);
    const run = all.slice(start, all.indexOf(chosen.at(-1) as typeof all[number]) + 1);
    const wanted = new Set(chosen);
    return this.decode!(run.map(({ vp8 }) => vp8), run.flatMap((item, i) => wanted.has(item) ? [i] : []));
  }
}

/** How far apart this source's data usually is, so that a slow source is not taken for one with holes. */
function usualStep(found: Array<{ from: number }>, kind: Kind): number {
  const steps = found.slice(1).map(({ from }, i) => from - found[i]!.from).sort((a, b) => a - b);
  return Math.max(USUAL_STEP[kind], steps[Math.floor(steps.length / 2)] ?? 0);
}

const worst = (values: Array<number | null>) => values.includes(null) ? null : Math.max(0, ...values as number[]);

function concat(parts: Int16Array[]): Int16Array {
  const all = new Int16Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
}

/**
 * Notices, without knowing what a source is, that its numbers or its sound are unlike what they usually are. It can start a turn for a model
 * that is not listening all the time. It does not look at pictures.
 */
export function onUnusual(history: SourceHistory, notify: (what: string) => void) {
  const usual: Record<"peak" | "tone" | "knock", number[]> = { peak: [], tone: [], knock: [] };
  let pcm: Int16Array[] = [];
  let quietUntil = 0;
  const middle = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  const check = (name: keyof typeof usual, value: number, unusual: (usual: number) => boolean) => {
    const seen = usual[name];
    if (seen.length >= 8 && unusual(middle(seen)) && Date.now() > quietUntil) {
      quietUntil = Date.now() + 3000;
      notify(`${history.title}: unlike the last ${Math.round(seen.length * (name === "peak" ? 0.1 : 0.25))} seconds`);
    }
    seen.push(value);
    if (seen.length > 200) seen.shift();
  };
  history.onItem((item) => {
    if (item.kind === "samples") {
      const peak = Math.max(...item.values.map(Math.abs));
      check("peak", peak, (value) => peak > 3 * value);
    } else if (item.kind === "sound") {
      pcm.push(item.pcm);
      if (pcm.length < SOUND_PART_MS / USUAL_STEP.sound) return;
      const [part] = describeSound(concat(pcm), item.rate, SOUND_PART_MS - 10);
      pcm = [];
      if (!part) return;
      check("tone", part.toneHz, (value) => Math.abs(part.toneHz - value) > 0.12 * value);
      check("knock", part.peakToAverage, (value) => part.peakToAverage > 1.6 * value);
    }
  });
}
