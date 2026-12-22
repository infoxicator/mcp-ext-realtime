import { withRealtimeReference } from "@mcp-realtime/ext-realtime/protocol";

/**
 * Who changed something, and by which path. The caller comes from the authorized request or connection.
 * The path is only a hint about whether a person or a model acted, because an App can call tools too.
 */
export interface Actor {
  caller: string;
  via: "tool" | "live view";
}

/** A server without accounts has one caller, so there is no name to show. */
export function displayName(caller: string): string {
  return caller === "anonymous" || caller === "bearer" ? "Someone" : caller.replace(/[^\p{L}\p{N}@._ -]/gu, "").slice(0, 60);
}

/** Text from a person, on one line and in quotes, so that it can't pass for part of the description. */
export function quote(text: string, maxLength = 80): string {
  return JSON.stringify(text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text);
}

interface Change {
  id: number;
  at: number;
  actor: Actor;
  what: string;
  mergeKey?: string;
}

export interface RecentChangesOptions {
  /** How long a change stays in the state. Default: five minutes. */
  keepMs?: number;
  /** The oldest go first. Default: 20. */
  max?: number;
}

const MERGE_MS = 10_000;

/**
 * The last changes to a shared state, for its description. A model that looks only now and then still
 * learns who did what. The text depends only on what was added and removed, never on the time it is read,
 * so every reader of the same state gets the same text.
 */
export class RecentChanges {
  private changes: Change[] = [];
  private nextId = 1;
  private dropped = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private readonly keepMs: number;
  private readonly max: number;

  /** `onExpire` runs when an old change leaves, because the description is then different. */
  constructor(private readonly onExpire: () => void, options: RecentChangesOptions = {}) {
    this.keepMs = options.keepMs ?? 5 * 60_000;
    this.max = options.max ?? 20;
  }

  /**
   * `what` completes "Ben …", for example `moved "Launch" to Friday`. Steps of one gesture, such as a drag,
   * share a `mergeKey` and become one change.
   */
  add(actor: Actor, what: string, mergeKey?: string): void {
    const change: Change = { id: this.nextId++, at: Date.now(), actor, what, mergeKey };
    const last = this.changes.at(-1);
    if (mergeKey && last?.mergeKey === mergeKey && last.actor.caller === actor.caller && last.actor.via === actor.via
      && change.at - last.at < MERGE_MS) this.changes.pop();
    this.changes.push(change);
    if (this.changes.length > this.max) {
      this.changes.shift();
      this.dropped += 1;
    }
    this.schedule();
  }

  describe(): string {
    if (!this.changes.length) return "Recent changes: none.";
    const lines = [...this.changes].reverse().map(({ id, at, actor, what }) =>
      `- #${id} at ${new Date(at).toISOString().slice(11, 19)} UTC: ${displayName(actor.caller)} ${what} (${actor.via})`);
    return [
      "Recent changes, newest first:", ...lines,
      ...(this.dropped ? [`Not listed: ${this.dropped} earlier.`] : []),
    ].join("\n");
  }

  close(): void {
    clearTimeout(this.timer);
  }

  private schedule(): void {
    clearTimeout(this.timer);
    const [oldest] = this.changes;
    if (!oldest) return;
    this.timer = setTimeout(() => {
      this.changes = this.changes.filter(({ at }) => at + this.keepMs > Date.now());
      if (!this.changes.length) this.dropped = 0;
      this.schedule();
      this.onExpire();
    }, Math.max(1, oldest.at + this.keepMs - Date.now()));
    this.timer.unref();
  }
}

type TextResult = { content: Array<{ type: "text"; text: string }>; structuredContent?: Record<string, unknown>; isError?: true };

export function done(text: string, structuredContent?: Record<string, unknown>): TextResult {
  return { content: [{ type: "text", text }], ...(structuredContent && { structuredContent }) };
}

/**
 * The result of a tool that opens a source. It holds the current state and a link to its resource, so it is
 * enough for a host without the realtime extension, which ignores the reference.
 */
export function opened(source: { id: string; title: string; stateResource: string }, state: string, structuredContent?: Record<string, unknown>) {
  const result = {
    _meta: {},
    content: [...done(state).content, {
      type: "resource_link" as const, uri: source.stateResource, name: source.id, title: source.title, mimeType: "text/plain",
      description: "The current state. Subscribe to it to follow changes.",
    }],
    ...(structuredContent && { structuredContent }),
  };
  return withRealtimeReference(result, { sourceId: source.id });
}

/** The result of an action that did not take effect. */
export function rejected(reason: unknown): TextResult {
  const message = reason instanceof Error ? reason.message : String(reason);
  return { isError: true, content: [{ type: "text", text: `Rejected, nothing changed. ${message}` }] };
}

/** Runs an action. It rejects by throwing the reason. */
export async function act(action: () => TextResult | Promise<TextResult>): Promise<TextResult> {
  try {
    return await action();
  } catch (error) {
    return rejected(error);
  }
}
