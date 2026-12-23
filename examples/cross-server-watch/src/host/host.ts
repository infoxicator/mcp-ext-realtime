/**
 * An MCP host with no UI, no App and no browser. It connects to any number of independent servers and is the only place where their data meets.
 * It has no code for a particular server, source or subject.
 */
import {
  connectSource, createRealtimeClientExtension, followState, listSources, type RealtimeConnection,
} from "@mcp-realtime/ext-realtime/client";
import { REALTIME_EXTENSION_ID, type RealtimeSource } from "@mcp-realtime/ext-realtime/protocol";
import { Client, StreamableHTTPClientTransport, type CallToolResult, type Tool } from "@modelcontextprotocol/client";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import type { RTCPeerConnection, RtpPacket } from "werift";
import WebSocket from "ws";
import { createPeer, FrameAssembler } from "../../../../evidence/src/realtime-adapter.js";
import { downsample, OpusReceiver, RATE } from "../../../live-audio-server/src/audio.js";
import { describeSound } from "../sound.js";
import { iso, TIMED_DATA, TimedMessageSchema, type TimedMessage } from "../timed.js";
import { ClockEstimate } from "./clock.js";
import { SourceHistory, type View } from "./history.js";
import { InOrder } from "./in-order.js";
import { readPoll, type PollRecipe } from "./poll.js";

const RETRY_MS = 500;
const SOUND_RATE = 16_000;
/** IPv4, UDP and the SRTP tag. */
const PACKET_OVERHEAD = 20 + 8 + 10;

export interface ToolAnswer { text: string; images: Buffer[]; isError?: boolean }
export interface HostTool { name: string; description: string; parameters: Record<string, unknown>; readOnly: boolean; from: string; call: (args: Record<string, unknown>) => Promise<ToolAnswer> }

export interface HostOptions {
  /** How long the host remembers. */
  keepMs: number;
  /** Asks the user before a source is followed. */
  consent: (question: string) => boolean | Promise<boolean>;
  /** Asks the user before a tool changes something. */
  approve: (tool: string, args: Record<string, unknown>) => boolean | Promise<boolean>;
  log?: (line: string) => void;
  /** For tests: whether the network is gone. HTTP and WebSocket are cut by a proxy, and this drops WebRTC's packets. */
  offline?: () => boolean;
}

interface Server { name: string; client: Client; events: EventsClientExtension; clock: ClockEstimate; tools: Tool[]; sources: RealtimeSource[] }
export interface HostEvent { server: string; name: string; description: string; receivedAt: number; data: unknown }

export class Host {
  readonly servers = new Map<string, Server>();
  readonly histories = new Map<string, SourceHistory>();
  readonly events: HostEvent[] = [];
  /** When a subscription said that it may have skipped Events. */
  readonly eventGaps: Array<{ server: string; name: string; at: number }> = [];
  /** Media does not pass the test proxy, so it is counted here. */
  mediaBytes = 0;
  private readonly links = new Map<string, () => Promise<void>>();
  private readonly blocked = new Set<string>();
  private readonly eventListeners = new Set<(event: HostEvent) => void>();
  private closed = false;

  constructor(private readonly options: HostOptions) {}

  private log(line: string) { this.options.log?.(line); }

  async connect(url: string, account?: string): Promise<string> {
    const events = new EventsClientExtension();
    const client = new Client({ name: "headless-host", version: "0.1.0" }, {
      versionNegotiation: { mode: "auto" }, extensions: [createRealtimeClientExtension(), events],
    });
    client.onerror = () => {};
    await client.connect(new StreamableHTTPClientTransport(new URL(url), account ? { requestInit: { headers: { Authorization: `Bearer ${account}` } } } : {}));
    const wanted = client.getServerVersion()?.name ?? url;
    let name = wanted;
    for (let count = 2; this.servers.has(name); count++) name = `${wanted}-${count}`;
    const live = Boolean(client.getServerCapabilities()?.extensions?.[REALTIME_EXTENSION_ID]);
    this.servers.set(name, {
      name, client, events, clock: new ClockEstimate(), tools: (await client.listTools()).tools, sources: live ? await listSources(client) : [],
    });
    return name;
  }

  // ---- Sources ------------------------------------------------------------------------------------

  /** Every source the servers offer, by the name the model uses for it. */
  sources(): Map<string, { server: Server; source: RealtimeSource }> {
    const found = new Map<string, { server: Server; source: RealtimeSource }>();
    for (const server of this.servers.values()) {
      for (const source of server.sources) found.set(found.has(source.id) ? `${server.name}/${source.id}` : source.id, { server, source });
    }
    return found;
  }

  private async begin(name: string, way: string): Promise<{ server: Server; source: RealtimeSource; history: SourceHistory } | string> {
    const found = this.sources().get(name);
    if (!found) return `There is no source "${name}".`;
    const { server, source } = found;
    const current = this.histories.get(name);
    if (current?.status === "live" || current?.status === "connection lost") return `"${name}" is already followed.`;
    const receives = source.media?.map(({ kind }) => kind).join(" and ") || "data";
    const agreed = await this.options.consent(`Follow "${source.title}" (${receives} from ${server.name}), ${way}, and let the model look back ${this.options.keepMs / 1000} seconds?`);
    const history = new SourceHistory(name, server.name, source.title, source.description ?? "", server.clock, this.options.keepMs);
    this.histories.set(name, history);
    if (!agreed) {
      history.forget("refused by the user");
      return `The user refused "${name}".`;
    }
    return { server, source, history };
  }

  /** Follows a source over a realtime connection, and connects again when it is lost. */
  async follow(name: string): Promise<string> {
    const started = await this.begin(name, "live");
    if (typeof started === "string") return started;
    const { server, source, history } = started;
    let connection: RealtimeConnection | undefined;
    let stopped = false;
    const run = async () => {
      connection = await this.open(server, source, history);
      history.status = "live";
      connection.onStateChange(() => {
        if (stopped || this.closed) return;
        history.status = "connection lost";
        this.log(`Lost "${source.title}". Trying again.`);
        void again();
      });
    };
    const again = async () => {
      while (!stopped && !this.closed) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        try { return await run(); } catch { /* Try again. */ }
      }
    };
    this.links.set(name, async () => { stopped = true; await connection?.close(); });
    await run();
    this.log(`Following "${source.title}" from ${server.name} over ${source.profiles[0]}.`);
    return `Following "${name}". Use look_back to see what it sent.`;
  }

  private async open(server: Server, source: RealtimeSource, history: SourceHistory): Promise<RealtimeConnection> {
    const timed = source.interactions?.includes(TIMED_DATA) ?? false;
    const maps = new Map<string, TimedMessage & { type: "timed/media" }>();
    let waiting: Array<() => void> = [];
    /** When this RTP timestamp was captured. Without the agreement, the host only knows when it arrived. */
    const capturedAt = (kind: string, rtp: number) => {
      const map = maps.get(kind);
      return map && map.capturedAt + (rtp - map.rtp) / map.rate * 1000;
    };
    const whenMapped = (kind: string, work: () => void) => timed && !maps.has(kind) ? void (waiting.length < 200 && waiting.push(work)) : work();

    let peer: RTCPeerConnection | undefined;
    const connection = await connectSource(server.client, source, {
      WebSocket: WebSocket as never,
      createPeer: () => {
        const created: RTCPeerConnection = peer = createPeer();
        created.onTrack.subscribe((track) => {
          const opus = new OpusReceiver();
          let rtpTime = 0;
          let complete = false;
          const frames = new FrameAssembler(({ data, keyframe }) => {
            if (!(complete ||= keyframe)) return;
            const [rtp, arrived] = [rtpTime, Date.now()];
            whenMapped("video", () => {
              const at = capturedAt("video", rtp) ?? arrived;
              history.add({ kind: "picture", vp8: data, keyframe, from: at, to: at, arrived, timed });
            });
          });
          const video = new InOrder<RtpPacket>((packet) => {
            rtpTime = packet.header.timestamp;
            // After a loss, later pictures cannot be decoded until a complete one.
            if (frames.add(packet) > 0) complete = false;
          });
          track.onReceiveRtp.subscribe((packet) => {
            if (this.options.offline?.()) return;
            this.mediaBytes += packet.header.serializeSize + packet.payload.length + PACKET_OVERHEAD;
            if (track.kind === "video") return video.add(packet);
            const samples = opus.samples(packet);
            if (!samples) return;
            const arrived = Date.now();
            whenMapped("audio", () => {
              const from = capturedAt("audio", packet.header.timestamp) ?? arrived - 20;
              history.add({ kind: "sound", rate: SOUND_RATE, pcm: downsample(samples, RATE / SOUND_RATE), from, to: from + 20, arrived, timed });
            });
          });
        });
        return created as never;
      },
    });

    // The connection can be open before media gets through, and the user should not hear "following" until it does.
    for (let waited = 0; peer && peer.connectionState !== "connected"; waited += 20) {
      if (waited > 15_000 || peer.connectionState === "failed" || peer.connectionState === "closed") {
        await connection.close();
        throw new Error(`No media connection for "${source.title}".`);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    if (timed) {
      const pings = new Map<number, number>();
      let id = 0;
      const ping = () => { pings.set(++id, Date.now()); connection.sendApp({ type: "timed/ping", id }); };
      connection.onApp((payload) => {
        const message = TimedMessageSchema.safeParse(payload).data;
        if (message?.type === "timed/clock" && pings.has(message.id)) {
          server.clock.exchange(pings.get(message.id)!, Date.now(), message.now, message.errorMs);
          pings.delete(message.id);
        } else if (message?.type === "timed/media") {
          maps.set(message.kind, message);
          const ready = waiting;
          waiting = [];
          for (const work of ready) work();
        } else if (message?.type === "timed/samples") {
          const { unit, intervalMs, values, start } = message;
          history.add({ kind: "samples", unit, intervalMs, values, from: start, to: start + values.length * intervalMs, arrived: Date.now(), timed: true });
        }
      });
      ping();
      const timer = setInterval(ping, 1000);
      connection.onStateChange(() => clearInterval(timer));
    }
    return connection;
  }

  /** Follows only the newest state of a source, with an ordinary resource subscription. */
  async subscribe(name: string): Promise<string> {
    const started = await this.begin(name, "its newest state");
    if (typeof started === "string") return started;
    const { server, source, history } = started;
    const uri = source.stateResource;
    if (!uri) return `"${name}" has no state to subscribe to.`;
    const state = await followState(server.client, source);
    const keep = () => {
      const content = state.observation?.content ?? [];
      const text = content.map((block) => block.type === "text" ? block.text : "").join("");
      const time = timesIn(text);
      const at = time.capturedAt ?? Date.now();
      const image = content.find((block) => block.type === "image");
      const when = { to: at, arrived: Date.now(), timed: time.capturedAt !== undefined };
      history.add(image ? { kind: "picture", jpeg: Buffer.from(image.data, "base64"), from: at, ...when } : { kind: "state", text, from: time.from ?? at, ...when });
    };
    keep();
    state.onObservation(keep);
    // A notification says nothing about the clock, so the host reads the state itself a few times and measures.
    for (let i = 0; i < 3; i++) {
      const sent = Date.now();
      const { contents } = await server.client.readResource({ uri }, { cacheMode: "bypass" });
      const { asOf, clockErrorMs } = timesIn(contents.map((item) => "text" in item ? item.text : "").join(""));
      if (asOf !== undefined) server.clock.exchange(sent, Date.now(), asOf, clockErrorMs);
    }
    this.links.set(name, () => state.close());
    return `Following "${name}".`;
  }

  /** Asks a tool for what is new, again and again. MCP does not say which tool does that, so the host has to be told. */
  async poll(name: string, recipe: PollRecipe): Promise<string> {
    const started = await this.begin(name, `by calling ${recipe.tool} every ${recipe.everyMs / 1000} s`);
    if (typeof started === "string") return started;
    const { server, history } = started;
    let after = 0;
    let stopped = false;
    let running: Promise<void> | undefined;
    const once = async () => {
      const sent = Date.now();
      try {
        const result = await server.client.callTool({ name: recipe.tool, arguments: { ...recipe.args, after } }) as CallToolResult;
        const read = readPoll(recipe, result, Date.now());
        server.clock.exchange(sent, Date.now(), read.asOf, read.clockErrorMs);
        after = read.cursor;
        history.status = "live";
        for (const item of read.items) history.add(item);
      } catch {
        if (!stopped) history.status = "connection lost";
      }
    };
    /** One at a time, because two would both ask from the same cursor. */
    const next = () => running = (running ?? Promise.resolve()).then(() => stopped || this.closed ? undefined : once());
    history.refresh = next;
    const run = async () => {
      while (!stopped && !this.closed) {
        const began = Date.now();
        await next();
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, began + recipe.everyMs - Date.now())));
      }
    };
    void run();
    this.links.set(name, async () => { stopped = true; });
    return `Following "${name}".`;
  }

  /** Ends one source. The others go on. */
  async stop(name: string): Promise<string> {
    const history = this.histories.get(name);
    if (!history) return `"${name}" is not followed.`;
    history.forget("stopped by the user");
    await this.links.get(name)?.();
    this.links.delete(name);
    this.log(`Stopped "${history.title}" and deleted what was kept.`);
    return `Stopped "${name}".`;
  }

  /** The user does not allow the model to call this tool. */
  block(tool: string) { this.blocked.add(tool); }

  // ---- Events -------------------------------------------------------------------------------------

  /** Subscribes to every event type of every server, except those that the user does not allow. */
  async listen(except: string[] = []): Promise<string[]> {
    const types: string[] = [];
    for (const { name: server, events } of this.servers.values()) {
      if (!events.supported) continue;
      for (const { name, description = "" } of (await events.list()).events) {
        if (except.includes(name)) continue;
        types.push(name);
        const subscription = await events.subscribe({
          name, delivery: "push", onGap: () => {
            this.eventGaps.push({ server, name, at: Date.now() });
            if (this.eventGaps.length > 100) this.eventGaps.shift();
          },
        });
        this.links.set(`${server} ${name}`, () => subscription.cancel());
        void (async () => {
          for await (const { data } of subscription) {
            const event = { server, name, description, receivedAt: Date.now(), data };
            this.events.push(event);
            if (this.events.length > 100) this.events.shift();
            for (const listener of this.eventListeners) listener(event);
          }
        })().catch(() => {});
      }
    }
    return types;
  }
  onEvent(listener: (event: HostEvent) => void) { this.eventListeners.add(listener); }

  // ---- What the model can call --------------------------------------------------------------------

  /** The host's own tools for its history, and then every tool of every server. */
  tools({ view, history = true, only }: { view?: View; history?: boolean; only?: (server: string, tool: Tool) => boolean } = {}): HostTool[] {
    const text = (value: unknown): ToolAnswer => ({ text: typeof value === "string" ? value : JSON.stringify(value), images: [] });
    const name = { source: { type: "string", description: "Its name in live_sources" } };
    const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });
    const offeredAt = Date.now();
    const own: HostTool[] = [{
      name: "wait", from: "host", readOnly: true, description: "Wait before you look again, for up to 5 seconds. Returns the Events that came since you were started, if the host listens for any.",
      parameters: object({ seconds: { type: "number" } }, ["seconds"]),
      call: async ({ seconds }) => {
        await new Promise((resolve) => setTimeout(resolve, Math.min(5, Number(seconds) || 0) * 1000));
        const events = this.events.filter(({ receivedAt }) => receivedAt >= offeredAt);
        return text([`It is now ${iso(Date.now())}.`, ...events.map(({ receivedAt, ...event }) => JSON.stringify({ ...event, receivedAt: iso(receivedAt) }))].join("\n"));
      },
    }];
    if (history) own.push({
      name: "live_sources", from: "host", readOnly: true, parameters: object({}),
      description: "The live sources that the connected servers offer, and which of them the host follows. They come from separate servers that do not know each other.",
      call: async () => text([...this.sources()].map(([key, { server, source }]) => ({
        name: key, server: server.name, title: source.title, description: source.description, status: this.histories.get(key)?.status ?? "not followed",
        ...(this.histories.get(key)?.kinds.length && { gives: this.histories.get(key)!.kinds }),
      }))),
    }, {
      name: "follow_source", from: "host", readOnly: true, parameters: object(name, ["source"]),
      description: "Ask the host to follow a live source, so that you can look back at it later. The user decides.",
      call: async ({ source }) => text(await this.follow(String(source))),
    }, {
      name: "stop_source", from: "host", readOnly: true, parameters: object(name, ["source"]),
      description: "Stop following one source and delete what the host kept of it.",
      call: async ({ source }) => text(await this.stop(String(source))),
    }, {
      name: "look_back", from: "host", readOnly: true,
      description: `What a followed source sent, for up to the last ${(view?.keepMs ?? this.options.keepMs) / 1000} seconds. All sources are on one clock, the host's: plusMinusMs says how far each time can be off, `
        + "and missing lists the times for which nothing arrived. Pictures and measurements are spread over the time you ask for, so ask again for a shorter time to see more detail.",
      parameters: object({
        ...name, from: { type: "string", description: "ISO 8601. Default: as far back as possible" }, to: { type: "string", description: "ISO 8601. Default: now" },
        max: { type: "number", description: "At most this many pictures (up to 20) or parts (up to 100)" },
      }, ["source"]),
      call: async ({ source, from, to, max }) => {
        const found = this.histories.get(String(source));
        if (!found) return { ...text(`"${String(source)}" is not followed.`), isError: true };
        const time = (value: unknown) => typeof value === "string" ? Date.parse(value) : undefined;
        const { data, images } = await found.look({ from: time(from), to: time(to), ...(typeof max === "number" && { max }) }, view);
        return { text: JSON.stringify(data), images };
      },
    });
    const uses = [...this.servers.values()].flatMap(({ tools }) => tools.map((tool) => tool.name));
    return [...own, ...[...this.servers.values()].flatMap((server) => server.tools.filter((tool) => !this.blocked.has(tool.name) && (only?.(server.name, tool) ?? true)).map((tool): HostTool => ({
      name: uses.filter((used) => used === tool.name).length > 1 || own.some((mine) => mine.name === tool.name) ? `${server.name}__${tool.name}` : tool.name,
      from: server.name, description: tool.description ?? tool.title ?? "", parameters: tool.inputSchema as Record<string, unknown>, readOnly: tool.annotations?.readOnlyHint === true,
      call: (args) => this.callTool(server, tool, args),
    })))];
  }

  private async callTool(server: Server, tool: Tool, args: Record<string, unknown>): Promise<ToolAnswer> {
    if (tool.annotations?.readOnlyHint !== true && !await this.options.approve(`${tool.title ?? tool.name} (${server.name})`, args)) {
      return { text: "The user did not allow this.", images: [], isError: true };
    }
    const asked = Date.now();
    const result = await server.client.callTool({ name: tool.name, arguments: args }) as CallToolResult;
    const answered = Date.now();
    const texts: string[] = [];
    const images: Buffer[] = [];
    for (const block of result.content ?? []) {
      if (block.type === "text") texts.push(block.text);
      else if (block.type === "image") images.push(Buffer.from(block.data, "base64"));
      else if (block.type === "audio") texts.push(soundAsText(Buffer.from(block.data, "base64")));
      else texts.push(`[${block.type}]`);
    }
    // Lets a model relate the times in the result to those of another server.
    texts.push(`[Host clock: asked ${iso(asked)}, answered ${iso(answered)}]`);
    return { text: texts.join("\n"), images, ...(result.isError && { isError: true }) };
  }

  async close() {
    this.closed = true;
    await Promise.all([...this.links.values()].map((stop) => stop().catch(() => {})));
    await Promise.all([...this.servers.values()].map(({ client }) => client.close().catch(() => {})));
  }
}

/** The times a state gives in its text, if it has any. */
function timesIn(text: string): { capturedAt?: number; from?: number; asOf?: number; clockErrorMs?: number | null } {
  try {
    const { capturedAt, from, asOf, clockErrorMs } = JSON.parse(text) as Record<string, unknown>;
    const time = (value: unknown) => typeof value === "string" ? Date.parse(value) : undefined;
    return { capturedAt: time(capturedAt), from: time(from), asOf: time(asOf), clockErrorMs: typeof clockErrorMs === "number" ? clockErrorMs : null };
  } catch {
    return {};
  }
}

/** The same numbers that look_back gives, for models that do not take audio. */
function soundAsText(wav: Buffer): string {
  const rate = wav.readUInt32LE(24);
  const samples = new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + wav.byteLength));
  return JSON.stringify({
    sound: "described by the host. Knocks and clicks raise peakToAverage.", partMs: 250, columns: ["msFromStart", "levelDb", "toneHz", "peakToAverage"],
    parts: describeSound(samples, rate).map((part) => [part.atMs, part.levelDb, part.toneHz, part.peakToAverage]),
  });
}
