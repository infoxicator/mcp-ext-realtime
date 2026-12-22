import type { ObservationContent } from "@mcp-realtime/ext-realtime/protocol";

/** The two ways to give a model live state. */
export type StateWay = "resource" | "observations";
export const STATE_WAYS = ["resource", "observations"] as const;
export const otherWay = (way: StateWay): StateWay => way === "resource" ? "observations" : "resource";

export interface SideTotals {
  /** States that arrived and differ from the one before. */
  updates: number;
  /** Messages the host had to send to get them. */
  requests: number;
  /** See BYTES_INCLUDED. */
  bytes: number;
  /** Updates that a newer one replaced before a model used them. */
  replaced: number;
}

/** One state of the source, and when each side had it. */
export interface TimelineRow {
  id: number;
  content: ObservationContent[];
  /** Milliseconds since the comparison started. */
  at: Partial<Record<StateWay, number>>;
  /** The same content arrived more than once, so the two times may belong to different changes. */
  ambiguous: boolean;
}

export interface SideView {
  content?: ObservationContent[];
  previous?: ObservationContent[];
  /** Milliseconds since the comparison started. */
  updatedAt?: number;
  totals: SideTotals;
  /** The other side has a newer state. */
  behind: boolean;
}

export interface Comparison {
  sides: Record<StateWay, SideView>;
  /** Newest last. */
  rows: TimelineRow[];
  sameState: boolean;
}

export const BYTES_INCLUDED = "Bytes are the JSON of each message in UTF-8, the same on both sides: the notification, the read "
  + "and its result for the resource, and the observation for observations. Setup is not counted. HTTP headers, event-stream, "
  + "WebSocket and WebRTC framing, and encryption are not included, because a web page cannot measure them. Headers would add the most "
  + "to the resource, which makes a request for each update.";

const MAX_ROWS = 200;
const emptyTotals = (): SideTotals => ({ updates: 0, requests: 0, bytes: 0, replaced: 0 });
const keyOf = (content: ObservationContent[]) => JSON.stringify(content);

interface Side {
  received: Array<{ key: string; row: TimelineRow }>;
  previous?: ObservationContent[];
  used: boolean;
  totals: SideTotals;
}

const emptySide = (): Side => ({ received: [], used: false, totals: emptyTotals() });

/** Records what each side received and matches the updates by their content. */
export class StateLedger {
  private sides: Record<StateWay, Side> = { resource: emptySide(), observations: emptySide() };
  private rows: TimelineRow[] = [];
  private nextId = 1;
  private startedAt: number;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly now: () => number = () => performance.now()) {
    this.startedAt = now();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private changed() {
    for (const listener of this.listeners) listener();
  }

  /** The state as this side has it now. */
  update(way: StateWay, content: ObservationContent[]): void {
    const side = this.sides[way];
    const key = keyOf(content);
    const last = side.received.at(-1);
    if (last?.key === key) return;
    const at = this.now() - this.startedAt;
    if (last && !side.used) side.totals.replaced += 1;
    side.totals.updates += 1;
    side.used = false;
    side.previous = last?.row.content;

    // Both sides go forward only, so a match cannot be older than this side's last one. Each side sends
    // the state as it is at that moment, so the newest equal state is the likeliest match.
    const candidates = this.rows.filter((row) => row.at[way] === undefined && row.id > (last?.row.id ?? 0) && keyOf(row.content) === key);
    let row = candidates.at(-1);
    if (row) {
      row.at[way] = at;
      row.ambiguous = candidates.length > 1;
    } else {
      row = { id: this.nextId++, content, at: { [way]: at }, ambiguous: false };
      this.rows.push(row);
      if (this.rows.length > MAX_ROWS) this.rows.shift();
    }
    side.received = [...side.received, { key, row }].slice(-MAX_ROWS);
    this.changed();
  }

  /** A message that belongs to an update, in either direction. */
  message(way: StateWay, direction: "sent" | "received", message: unknown): void {
    const { totals } = this.sides[way];
    if (direction === "sent") totals.requests += 1;
    totals.bytes += new TextEncoder().encode(JSON.stringify(message)).byteLength;
    this.changed();
  }

  /** A model ran now, and got the state that each side had. */
  used(): void {
    for (const way of STATE_WAYS) this.sides[way].used = true;
  }

  /** Starts the totals and the timeline again from the state that each side has. */
  reset(): void {
    const { resource, observations } = this.sides;
    this.startedAt = this.now();
    this.rows = [];
    this.nextId = 1;
    this.sides = { resource: emptySide(), observations: emptySide() };
    for (const [way, { received }] of [["resource", resource], ["observations", observations]] as const) {
      const last = received.at(-1);
      if (last) this.update(way, last.row.content);
      this.sides[way].totals = emptyTotals();
      // It is not an update, so it must not count as a replaced one either.
      this.sides[way].used = true;
    }
    this.changed();
  }

  read(): Comparison {
    const behind = this.behind();
    const view = (way: StateWay): SideView => {
      const { received, previous, totals } = this.sides[way];
      const row = received.at(-1)?.row;
      return { content: row?.content, previous, updatedAt: row?.at[way], totals: { ...totals }, behind: behind === way };
    };
    return {
      sides: { resource: view("resource"), observations: view("observations") },
      rows: this.rows.map((row) => ({ ...row, at: { ...row.at } })),
      sameState: behind === undefined && this.sides.resource.received.length > 0 && this.sides.observations.received.length > 0,
    };
  }

  /** Which side has the older state, if they differ. */
  private behind(): StateWay | undefined {
    const resource = this.sides.resource.received.at(-1);
    const observations = this.sides.observations.received.at(-1);
    if (!resource || !observations) return resource ? "observations" : observations ? "resource" : undefined;
    if (resource.key === observations.key) return undefined;
    // A state that the other side had too, and has since replaced, is the older one.
    if (resource.row.at.observations !== undefined && observations.row.at.resource === undefined) return "resource";
    if (observations.row.at.resource !== undefined && resource.row.at.observations === undefined) return "observations";
    return resource.row.id < observations.row.id ? "resource" : "observations";
  }
}

/** Positive when observations had the state first. Undefined until both have it. */
export function arrivalDifference({ at, ambiguous }: TimelineRow): number | undefined {
  return at.resource === undefined || at.observations === undefined || ambiguous ? undefined : at.resource - at.observations;
}

/** One line for a list: what changed since the state before it, or the start of the state. */
export function summarize(content: ObservationContent[], before?: ObservationContent[], length = 120): string {
  const text = content.map((block, index) => {
    if (block.type === "image") return "[image]";
    const old = before?.[index];
    const parts = markChanges(old?.type === "text" ? old.text : undefined, block.text);
    const changed = parts.filter((part) => part.changed);
    // With the start of its line, so that a single number still says what it is.
    return changed.length === 0 ? block.text : changed.map((part) => {
      const lead = parts[parts.indexOf(part) - 1]?.text.split("\n").at(-1) ?? "";
      return (lead.length > 30 ? `…${lead.slice(-30)}` : lead) + part.text.trimEnd().split("\n")
        // One long line must not hide the others.
        .map((line, _, lines) => lines.length > 1 && line.length > 40 ? `${line.slice(0, 40)}…` : line).join("\n");
    }).join(" … ");
  }).join(" ").replace(/\s+/g, " ").trim();
  return text.length > length ? `${text.slice(0, length)}…` : text;
}

export interface DiffPart { text: string; changed: boolean }

/** The new text in parts, with what differs from the old text marked. Text that went away is not shown. */
export function markChanges(before: string | undefined, after: string): DiffPart[] {
  if (before === undefined || before === after) return [{ text: after, changed: false }];
  const from = before.split("\n");
  const to = after.split("\n");
  let start = 0;
  while (start < Math.min(from.length, to.length) && from[start] === to[start]) start++;
  let end = 0;
  while (end < Math.min(from.length, to.length) - start && from.at(-1 - end) === to.at(-1 - end)) end++;
  const unused = new Set(from.slice(start, from.length - end));
  const parts: DiffPart[] = [];
  const add = (text: string, changed: boolean) => {
    if (!text) return;
    const last = parts.at(-1);
    if (last?.changed === changed) last.text += text;
    else parts.push({ text, changed });
  };
  to.forEach((line, index) => {
    const newline = index < to.length - 1 ? "\n" : "";
    const old = from[index];
    if (index < start || index >= to.length - end || unused.has(line)) return add(line + newline, false);
    // A line in the same place is probably the same line with a new value in it.
    if (old === undefined || from.length !== to.length) return add(line + newline, true);
    let head = 0;
    while (head < Math.min(old.length, line.length) && old[head] === line[head]) head++;
    let tail = 0;
    while (tail < Math.min(old.length, line.length) - head && old.at(-1 - tail) === line.at(-1 - tail)) tail++;
    // Whole words are easier to read than single characters.
    while (head > 0 && /[\w.%-]/.test(line[head - 1])) head--;
    while (tail > 0 && /[\w.%-]/.test(line[line.length - tail])) tail--;
    add(line.slice(0, head), false);
    add(line.slice(head, line.length - tail), true);
    add(line.slice(line.length - tail) + newline, false);
  });
  return parts;
}
