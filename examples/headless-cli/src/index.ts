/**
 * An MCP realtime client without a UI. Works with any server, and has no code for a particular one.
 *
 *   pnpm cli --url <mcp url>                                   List sources and tools
 *   pnpm cli --url <mcp url> --source <id>                     Open a source
 *   pnpm cli --url <mcp url> --call <tool> --args '<json>'     Call a tool and follow the source it refers to
 *
 * --yes            Connect a source that a tool refers to without asking
 * --params <json>  Parameters for --source
 * --profile <name> webrtc or websocket
 * --duration <s>   Stop after this many seconds
 * --send <json>    Send one application message, as the user's view would
 * --state <way>    Where live state comes from: resource (default) or observations
 * --state-only     With --source: follow its state resource without a realtime connection
 * --compare        With --source: follow its state both ways at once, print when each update arrived, and the totals at the end
 * --delay <ms>     With --compare: simulate a network round trip on both sides: 0, 80 or 200
 *
 * While it runs, each line of input is a command. Type "help" for a list.
 *
 * A source that offers the terminal profile becomes this terminal: every key goes to the program there, until Ctrl-].
 */

import {
  connectSource, createRealtimeClientExtension, followState, getRealtimeReference, listSources, type LiveState, type RealtimeConnection,
} from "@mcp-realtime/ext-realtime/client";
import { REALTIME_EXTENSION_ID, type Observation, type RealtimeProfile, type RealtimeSource } from "@mcp-realtime/ext-realtime/protocol";
import { isTerminal, TerminalView } from "@mcp-realtime/terminal-profile";
import { DELAYS, offeredWays, otherWay, StateComparison, type StateWay } from "@mcp-realtime/state-compare";
import { Client, StreamableHTTPClientTransport, type CallToolResult } from "@modelcontextprotocol/client";
import readline from "node:readline";
import { PassThrough } from "node:stream";
import { parseArgs } from "node:util";
import { RTCPeerConnection, useOPUS, useVP8 } from "werift";
import WebSocket from "ws";
import { reportComparison, watchComparison } from "./compare";
import { PersonsTerminal } from "./terminal";

const HELP = `Commands:
  sources               List the sources
  tools                 List the tools
  call <tool> [json]    Call a tool. The host asks before it opens the source that the result refers to.
  open <source> [json]  Open a source, with optional parameters
  reopen                Open the last source again
  close                 Close the connection
  {...}                 Send a JSON object to the source as the user's view would
  terminal              Go back into the terminal of the open source
  type "<text>"         Type in it from a script: a JSON string, so "\\r" is Enter
  wait <seconds>        Wait before the next command, for scripts
  quit`;

const WAY_LABELS: Record<StateWay, string> = { resource: "subscribed resource", observations: "observations" };

const log = (...message: unknown[]) => console.log(`[${new Date().toISOString()}]`, ...message);
const json = (text: string | undefined) => text?.trim() ? JSON.parse(text) as Record<string, unknown> : undefined;

/** Counts received media. This client does not decode it. */
type Media = Record<"video" | "audio", { packets: number; bytes: number }>;

/** `werift` as the browser API that the realtime client expects. */
function createPeer(config: RTCConfiguration, media: Media) {
  const iceServers = (config.iceServers ?? []).flatMap(({ urls, username, credential }) => [urls].flat()
    .filter((url) => !url.startsWith("turns:"))
    .map((url) => ({ urls: url.split("?")[0], username, credential })));
  const peer = new RTCPeerConnection({
    codecs: { audio: [useOPUS()], video: [useVP8()] }, iceServers, bundlePolicy: "max-bundle",
  });
  peer.onTrack.subscribe((track) => {
    log(`Remote track attached (kind=${track.kind})`);
    track.onReceiveRtp.subscribe((rtp) => {
      const total = media[track.kind as keyof Media];
      total.packets += 1;
      total.bytes += rtp.payload.byteLength;
    });
  });
  return peer as unknown as globalThis.RTCPeerConnection;
}

function printSources(sources: RealtimeSource[]) {
  console.log(`Sources (${sources.length}):`);
  for (const { id, title, profiles, media = [], data = [], stateResource } of sources) {
    const tracks = media.map(({ kind, direction }) => `${kind} ${direction}`);
    console.log(`  - ${id} (${title}) | profiles=[${profiles.join(",")}] | media=[${tracks.join(",")}] | data=[${data.join(",")}]${stateResource ? ` | state=${stateResource}` : ""}`);
  }
}

function printResult(name: string, { content = [], structuredContent, isError }: CallToolResult) {
  log(`${name} ${isError ? "failed" : "returned"}:`);
  for (const block of content) console.log(block.type === "text" ? block.text : `[${block.type}]`);
  const repeated = content.some((block) => block.type === "text" && block.text === JSON.stringify(structuredContent));
  if (structuredContent && !repeated) console.log(JSON.stringify(structuredContent));
}

class Session {
  private connection?: RealtimeConnection;
  private last?: { sourceId: string; params?: Record<string, unknown> };
  private live?: { way: StateWay; state: LiveState };
  private comparison?: StateComparison;
  private stats?: ReturnType<typeof setInterval>;
  private terminal?: PersonsTerminal;
  /** The same terminal for a script: printed as it comes. */
  private transcript?: TerminalView;
  private readonly lines = new PassThrough();
  readonly input = readline.createInterface({ input: this.lines });
  private answer?: (line: string) => void;

  constructor(
    private readonly client: Client,
    private readonly supported: boolean,
    private readonly options: { profile?: RealtimeProfile; state: StateWay; yes: boolean; url: string; compare: boolean; delay: number; onEnded: () => void },
  ) {
    process.stdin.on("data", (bytes: Buffer) => {
      if (this.terminal?.active) this.terminal.input(bytes);
      else this.lines.write(bytes);
    });
    process.stdin.on("end", () => this.lines.end());
  }

  get isOpen(): boolean {
    return this.connection !== undefined || this.live !== undefined;
  }

  get asking(): boolean {
    return this.answer !== undefined;
  }

  sources(): Promise<RealtimeSource[]> {
    return this.supported ? listSources(this.client) : Promise.resolve([]);
  }

  async tools() {
    const { tools } = await this.client.listTools();
    console.log(`Tools (${tools.length}):`);
    for (const { name, description } of tools) console.log(`  - ${name}: ${description ?? ""}`);
  }

  async call(name: string, args: Record<string, unknown> = {}): Promise<void> {
    const result = await this.client.callTool({ name, arguments: args }) as CallToolResult;
    printResult(name, result);
    const reference = result.isError ? undefined : getRealtimeReference(result);
    if (!reference) return;
    const source = (await this.sources()).find(({ id }) => id === reference.sourceId);
    if (!source) return log(`The result refers to the source "${reference.sourceId}", which this server does not offer.`);
    if (this.connection && this.last?.sourceId === reference.sourceId &&
        JSON.stringify(this.last.params ?? {}) === JSON.stringify(reference.params ?? {})) return log(`"${source.title}" is already open.`);
    if (!await this.agrees(source, reference.params)) return log(`Not connected to "${source.title}".`);
    await this.connect(source, reference.params);
  }

  private async agrees(source: RealtimeSource, params: Record<string, unknown> = {}): Promise<boolean> {
    if (this.options.yes) return true;
    if (!process.stdin.isTTY) {
      log("Pass --yes to connect the sources that tools refer to.");
      return false;
    }
    process.stdout.write(`Connect to the live source "${source.title}"${Object.keys(params).length ? ` with ${JSON.stringify(params).slice(0, 200)}` : ""}? [y/N] `);
    return /^y(es)?$/i.test((await new Promise<string>((resolve) => { this.answer = resolve; })).trim());
  }

  /** The user named this source, so there is nothing to ask. */
  async open(sourceId: string, params?: Record<string, unknown>): Promise<void> {
    const source = (await this.sources()).find(({ id }) => id === sourceId);
    if (!source) throw new Error(`Unknown source "${sourceId}".`);
    await this.connect(source, params);
  }

  private async connect(source: RealtimeSource, params?: Record<string, unknown>) {
    await this.close();
    const media: Media = { video: { packets: 0, bytes: 0 }, audio: { packets: 0, bytes: 0 } };
    const connect = () => connectSource(this.client, source, {
      params, profile: this.options.profile, WebSocket: WebSocket as never, createPeer: (config) => createPeer(config, media),
    });
    const connection = this.connection = await connect();
    this.last = { sourceId: source.id, params };
    log(`Connected! connectionId=${connection.connectionId}`);
    if (source.media?.some(({ direction }) => direction === "host-to-server")) {
      log("This source also accepts audio or video from you. This client sends none.");
    }

    if (isTerminal(source) && process.stdin.isTTY && process.stdout.isTTY && !this.options.compare) return this.enterTerminal(source, connection, connect);
    connection.onStateChange(() => {
      if (this.connection !== connection) return;
      this.forget();
      log(connection.ended ? `The server ended ${connection.connectionId}: ${connection.ended}.` : `Lost ${connection.connectionId}.`);
      this.options.onEnded();
    });
    if (this.options.compare) return this.compare(source, connection);
    const from = connection.profile === "webrtc" ? "← (DataChannel)" : "←";
    connection.onApp((payload) => log(from, JSON.stringify(payload)));
    if (isTerminal(source)) this.transcript = new TerminalView(connection, { onOutput: (bytes) => process.stdout.write(bytes) });
    else connection.onBinary((bytes) => log(from, `[binary frame: ${bytes.byteLength} bytes]`));
    await this.follow(source, connection);
    if (source.media?.length) this.stats = setInterval(() => {
      const { video, audio } = media;
      log(`VP8 RTP packets=${video.packets}, bytes=${video.bytes}; Opus RTP packets=${audio.packets}, bytes=${audio.bytes}`);
    }, 1000);
  }

  private enterTerminal(source: RealtimeSource, first: RealtimeConnection, connect: () => Promise<RealtimeConnection>) {
    const watch = (connection: RealtimeConnection) => {
      this.connection = connection;
      connection.onStateChange(() => {
        if (this.connection !== connection) return;
        const gone = () => {
          if (this.connection !== connection) return;
          this.forget();
          log(connection.ended ? `The server ended ${connection.connectionId}: ${connection.ended}.` : `Lost ${connection.connectionId}.`);
          this.options.onEnded();
        };
        if (connection.ended) gone();
        else void terminal.recover().then((recovered) => { if (!recovered) gone(); });
      });
      return connection;
    };
    const terminal = this.terminal = new PersonsTerminal(watch(first), {
      title: source.title, reconnect: async () => watch(await connect()), onLeave: (why) => console.log(why),
    });
  }

  private async compare(source: RealtimeSource, connection: RealtimeConnection) {
    const ways = offeredWays(source);
    if (ways.length < 2) {
      throw new Error(ways.length === 0 ? `"${source.title}" has no live state, so there is nothing to compare.`
        : `"${source.title}" offers only ${ways[0] === "resource" ? "a subscribed resource" : "observations"}, so there is nothing to compare.`);
    }
    const { url, delay } = this.options;
    this.comparison = await StateComparison.start({ url, source, connection, delay });
    watchComparison(this.comparison, source.title);
  }

  /** Only the state, without a realtime connection. */
  async openState(sourceId: string): Promise<void> {
    const source = (await this.sources()).find(({ id }) => id === sourceId);
    if (!source) throw new Error(`Unknown source "${sourceId}".`);
    await this.close();
    await this.follow(source);
    if (!this.live) throw new Error(`"${source.title}" has no state that can be followed without a connection.`);
  }

  /** Prints live state from the chosen way, or from the other one if the source does not offer it. */
  private async follow(source: RealtimeSource, connection?: RealtimeConnection) {
    const { state: wanted } = this.options;
    const offered = offeredWays(source).filter((way) => way === "resource" || connection);
    let why = `the source does not offer ${WAY_LABELS[wanted]} here`;
    for (const way of [wanted, otherWay(wanted)].filter((way) => offered.includes(way))) {
      let state: LiveState;
      try {
        state = way === "observations" ? connection! : await followState(this.client, source);
      } catch (error) {
        log(`Could not subscribe to the state of "${source.title}": ${error instanceof Error ? error.message : String(error)}`);
        why = "the subscription failed";
        continue;
      }
      if (connection && this.connection !== connection) return void await state.close();
      log(`Live state comes from ${WAY_LABELS[way]}${way === wanted ? "" : `, because ${why}`}.`);
      const live = this.live = { way, state };
      const print = ({ content }: Observation) => {
        log(`Live state (${WAY_LABELS[way]}):`);
        for (const block of content) console.log(block.type === "text" ? block.text : `[image, ${block.mimeType}]`);
      };
      if (state.observation) print(state.observation);
      state.onObservation(print);
      if (way === "resource") state.onStateChange(() => {
        if (this.live !== live) return;
        this.live = undefined;
        log(`The subscription to "${source.title}" ended.`);
        if (!this.connection) this.options.onEnded();
      });
      return;
    }
  }

  sendApp(payload: unknown) {
    if (!this.connection) throw new Error("No source is open.");
    log("→", JSON.stringify(payload));
    this.connection.sendApp(payload);
  }

  private forget() {
    if (this.comparison) {
      reportComparison(this.comparison);
      void this.comparison.close();
      this.comparison = undefined;
    }
    clearInterval(this.stats);
    this.terminal?.stop();
    this.terminal = undefined;
    this.transcript = undefined;
    this.connection = undefined;
    const { live } = this;
    this.live = undefined;
    if (live?.way === "resource") void live.state.close();
  }

  async close() {
    const { connection } = this;
    this.forget();
    if (!connection) return;
    log(`Closing ${connection.connectionId}...`);
    await connection.close();
  }

  /** Returns false when the user wants to stop. */
  async command(line: string): Promise<boolean> {
    if (this.answer) {
      const answer = this.answer;
      this.answer = undefined;
      answer(line);
      return true;
    }
    const text = line.trim();
    if (text.startsWith("{")) {
      this.sendApp(JSON.parse(text));
      return true;
    }
    const [, verb, name, rest] = text.match(/^(\S*)\s*(\S*)\s*([^]*)$/)!;
    if (verb === "quit") return false;
    if (verb === "wait" && Number(name) > 0) await new Promise((resolve) => setTimeout(resolve, Number(name) * 1000));
    else if (verb === "sources") printSources(await this.sources());
    else if (verb === "tools") await this.tools();
    else if (verb === "call" && name) await this.call(name, json(rest));
    else if (verb === "open" && name) await this.open(name, json(rest));
    else if (verb === "reopen" && this.last) await this.open(this.last.sourceId, this.last.params);
    else if (verb === "close") await this.close();
    else if (verb === "terminal" && this.terminal) this.terminal.enter();
    else if (verb === "type" && this.transcript) this.transcript.type(JSON.parse(text.slice(4)) as string);
    else if (verb) console.log(HELP);
    return true;
  }
}

async function main() {
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") process.exit(0);
  });
  const { values: args } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== "--"),
    options: {
      url: { type: "string" }, source: { type: "string" }, params: { type: "string" }, call: { type: "string" }, args: { type: "string" },
      profile: { type: "string" }, duration: { type: "string" }, send: { type: "string" },
      state: { type: "string", default: "resource" }, "state-only": { type: "boolean", default: false },
      compare: { type: "boolean", default: false }, delay: { type: "string", default: "0" },
      yes: { type: "boolean", default: false }, list: { type: "boolean", default: false },
    },
  });
  if (!args.url) throw new Error("Pass the server with --url <mcp url>.");
  const { profile } = args;
  if (profile !== undefined && profile !== "webrtc" && profile !== "websocket") throw new Error("--profile is webrtc or websocket.");
  const { state } = args;
  if (state !== "resource" && state !== "observations") throw new Error("--state is resource or observations.");
  const delay = Number(args.delay);
  if (!DELAYS.some((value) => value === delay)) throw new Error(`--delay is ${DELAYS.join(", ")}.`);
  if (args.compare && (!args.source || args["state-only"])) throw new Error("--compare needs --source, and a connection.");

  const client = new Client(
    { name: "mcp-realtime-headless-cli", version: "0.1.0" },
    { versionNegotiation: { mode: "auto" }, extensions: [createRealtimeClientExtension()] },
  );
  await client.connect(new StreamableHTTPClientTransport(new URL(args.url)));
  const info = client.getServerVersion();
  const supported = Boolean(client.getServerCapabilities()?.extensions?.[REALTIME_EXTENSION_ID]);
  console.log(`Connected to ${info?.name ?? args.url} ${info?.version ?? ""}`);
  if (!supported) console.log(`This server does not offer ${REALTIME_EXTENSION_ID}. Its tools still work.`);

  let stop!: () => void;
  const stopped = new Promise<void>((resolve) => { stop = resolve; });
  const interactive = Boolean(process.stdin.isTTY);
  const session = new Session(client, supported, {
    profile, state, yes: args.yes, url: args.url, compare: args.compare, delay,
    onEnded() {
      if (interactive) console.log('Type "reopen" to connect again.');
      else stop();
    },
  });
  // Lines from a script can arrive at once. They wait until the first call or source is done.
  let ready!: () => void;
  let queue = new Promise<void>((resolve) => { ready = resolve; });
  session.input.on("line", (line) => {
    const run = () => session.command(line).then((more) => { if (!more) stop(); })
      .catch((error: unknown) => log("Error:", error instanceof Error ? error.message : String(error)));
    // An answer belongs to the command that waits for it. Other commands run one at a time.
    if (session.asking) void run();
    else queue = queue.then(run);
  });
  // A comparison is over when its script is.
  if (args.compare && !interactive && !args.duration) session.input.on("close", () => { void queue.then(stop); });
  try {
    printSources(await session.sources());
    if (args.list || (!args.source && !args.call)) await session.tools();
    if (args.list) return;

    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    if (args.source && args["state-only"]) await session.openState(args.source);
    else if (args.source) await session.open(args.source, json(args.params));
    if (args.send) session.sendApp(JSON.parse(args.send));
    if (args.call) await session.call(args.call, json(args.args));
    if (!interactive && !session.isOpen) return;
    if (interactive) console.log('Type "help" for commands, or press Ctrl-C to stop.');
    ready();
    if (args.duration) setTimeout(stop, Number(args.duration) * 1000);
    await stopped;
  } finally {
    session.input.close();
    await session.close();
    await client.close();
  }
}

main().then(() => process.exit(0), (error: unknown) => {
  console.error("Error:", error instanceof Error ? error.message : error);
  process.exit(1);
});
