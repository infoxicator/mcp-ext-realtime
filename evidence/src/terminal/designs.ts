// The same terminal offered in four ways. Each has a server half that takes any program, and a host half that knows
// only what `agreed` lists. We gave every design what it needs to work well, not only ours.
import type { AddressInfo } from "node:net";
import { connectSource, createRealtimeClientExtension, listSources } from "@mcp-realtime/ext-realtime/client";
import { RealtimeRegistry, startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { isTerminal, TERMINAL, TerminalView } from "@mcp-realtime/terminal-profile";
import { SharedTerminal } from "@mcp-realtime/terminal-profile/server";
import type { Client } from "@modelcontextprotocol/client";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { McpServer } from "@modelcontextprotocol/server";
import { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import ssh2, { type ServerChannel } from "ssh2";
import WebSocket from "ws";
import { z } from "zod";
import { callTool, connect, startBaselineServer } from "../lib/mcp.js";
import { Link } from "../lib/net.js";
import { sleep } from "../lib/util.js";
import type { Program, Run } from "./programs.js";

type Size = { cols: number; rows: number };

export interface HostTerminal {
  /** Everything received, with repeats and gaps already handled the way a host would. */
  onOutput: (listener: (bytes: Uint8Array) => void) => void;
  type: (keys: string) => void;
  resize: (size: Size) => void;
  exitCode: () => number | undefined;
  /** How often the host had to clear the screen and draw it again. */
  redraws: () => number;
  close: () => Promise<void>;
}

export interface Design {
  name: string;
  /** What an unfamiliar host and server must agree on beyond what each part already specifies. */
  agreed: string[];
  serve: (run: Run) => Promise<{ port: number; sshPort?: number; close: () => Promise<void> }>;
  attach: (link: Link, sshLink?: Link) => Promise<HostTerminal>;
}

export const CLEAR = Buffer.from("\x1bc");
const listeners = () => {
  let listener: ((bytes: Uint8Array) => void) | undefined;
  const early: Uint8Array[] = [];
  return {
    add(added: (bytes: Uint8Array) => void) { listener = added; for (const bytes of early.splice(0)) added(bytes); },
    emit(bytes: Uint8Array) { if (listener) listener(bytes); else early.push(bytes); },
  };
};

/** Old output by position, and the exit code. */
class Log {
  private chunks: Buffer[] = [];
  private kept = 0;
  end = 0;
  exitCode?: number;
  private wake: Array<() => void> = [];

  add(bytes: Uint8Array) {
    const copy = Buffer.from(bytes);
    this.chunks.push(copy);
    this.kept += copy.length;
    this.end += copy.length;
    while (this.kept > 1024 * 1024) this.kept -= this.chunks.shift()!.length;
    this.changed();
  }
  exited(code: number) { this.exitCode = code; this.changed(); }
  private changed() { for (const wake of this.wake.splice(0)) wake(); }

  from(position: number, max = Infinity) {
    let at = this.end - this.kept;
    const from = Math.min(Math.max(position, at), this.end);
    const parts: Buffer[] = [];
    let size = 0;
    for (const chunk of this.chunks) {
      if (at + chunk.length > from && size < max) {
        const part = chunk.subarray(Math.max(0, from - at), Math.max(0, from - at) + max - size);
        parts.push(part);
        size += part.length;
      }
      at += chunk.length;
    }
    return { from, bytes: Buffer.concat(parts) };
  }
  change(ms: number) {
    return new Promise<void>((resolve) => { this.wake.push(resolve); setTimeout(resolve, ms).unref(); });
  }
}

/** Lets the program run only a little ahead of the host. */
function window(program: () => Program, limit: number) {
  let paused = false;
  return (ahead: number) => {
    if (ahead > limit === paused) return;
    paused = !paused;
    if (paused) program().pause();
    else program().resume();
  };
}

const inputSchema = z.object({
  from: z.number().describe("Position of these keys in all keys typed"), keys: z.string(),
  size: z.object({ cols: z.number(), rows: z.number() }).optional(), received: z.number().optional(),
});

/** The input tool. Calls travel separately, so each says where its keys belong. A repeated call types nothing twice. */
function inputTool(server: McpServer, program: () => Program, keys: { next: number; early: Map<number, string> }, onReceived?: (position: number) => void) {
  server.registerTool("terminal_input", { description: "Type in the terminal.", inputSchema }, async ({ from, keys: typed, size, received }) => {
    if (size) program().resize(size);
    if (received !== undefined) onReceived?.(received);
    if (typed && from >= keys.next) keys.early.set(from, typed);
    for (let ready; (ready = keys.early.get(keys.next)) !== undefined;) {
      keys.early.delete(keys.next);
      keys.next += ready.length;
      program().write(Buffer.from(ready, "latin1"));
    }
    return { content: [] };
  });
}

/** Six calls at once, the most that a browser allows one server over HTTP/1.1. Keys that must wait go together. */
function inputCaller(client: Client) {
  let position = 0;
  let waiting = "";
  let active = 0;
  let closed = false;
  const call = async (args: Record<string, unknown>) => {
    active += 1;
    // The person's keys must not be lost, so a failed call is sent again.
    while (!closed) {
      if (await callTool(client, "terminal_input", args).then(() => true, () => false)) break;
      await sleep(100);
    }
    active -= 1;
    flush();
  };
  const flush = () => {
    if (!waiting || active >= 6) return;
    const keys = waiting;
    waiting = "";
    void call({ from: position, keys });
    position += keys.length;
  };
  return {
    type(keys: string) { waiting += keys; flush(); },
    resize: (size: Size) => void call({ from: position, keys: "", size }),
    received: (bytes: number) => void call({ from: position, keys: "", received: bytes }),
    close() { closed = true; },
  };
}

const tools: Design = {
  name: "Tools only",
  agreed: ["a tool to type, with positions", "a tool that waits for output after a position", "the size and exit fields"],
  async serve(run) {
    const log = new Log();
    let program!: Program;
    let read = 0;
    const pace = window(() => program, 128 * 1024);
    program = run((bytes) => { log.add(bytes); pace(log.end - read); }, (code) => log.exited(code));
    const keys = { next: 0, early: new Map<number, string>() };
    const server = await startBaselineServer({
      name: "terminal", register(server) {
        inputTool(server, () => program, keys);
        server.registerTool("terminal_output", {
          description: "Output after a position. Waits for some.", inputSchema: z.object({ since: z.number() }),
        }, async ({ since }) => {
          read = since;
          pace(log.end - read);
          if (since >= log.end && log.exitCode === undefined) await log.change(20_000);
          const { from, bytes } = log.from(since, 256 * 1024);
          return { content: [], structuredContent: { from, data: bytes.toString("base64"), exitCode: from + bytes.length >= log.end ? log.exitCode : undefined } };
        });
      },
    });
    return { port: server.port, close: async () => { await server.close(); await program.stop(); } };
  },
  async attach(link) {
    const client = await connect(link.url());
    const output = listeners();
    const input = inputCaller(client);
    let position = 0;
    let exitCode: number | undefined;
    let closed = false;
    const reading = (async () => {
      while (!closed && exitCode === undefined) {
        try {
          const { structuredContent } = await callTool(client, "terminal_output", { since: position });
          const { data, from, ...rest } = structuredContent as { from: number; data: string; exitCode?: number };
          const bytes = Buffer.from(data, "base64");
          position = from + bytes.length;
          if (bytes.length) output.emit(bytes);
          exitCode = rest.exitCode;
        } catch { await sleep(100); }
      }
    })();
    return {
      onOutput: output.add, type: input.type, resize: input.resize, exitCode: () => exitCode, redraws: () => 0,
      close: async () => { closed = true; input.close(); await client.close(); await reading; },
    };
  },
};

const eventSchema = z.object({ from: z.number(), data: z.string(), exitCode: z.number().optional() });
const events: Design = {
  name: "Tools and Events",
  agreed: ["a tool to type, with positions", "a tool for the output so far", "the event's name and fields", "how the host says what it received, so that output can wait", "the size and exit fields"],
  async serve(run) {
    const extension = new EventsExtension({ emitBuffer: { maxEvents: 10_000, maxAgeMs: 600_000 } });
    const printed = extension.registerEvent("terminal.output", { emitOnly: true, payloadSchema: eventSchema });
    let program!: Program;
    let end = 0;
    let received = 0;
    const log = new Log();
    const pace = window(() => program, 256 * 1024);
    // The first output goes at once. What follows within 5 ms goes together, because each event costs about 500 bytes.
    let waiting: Buffer[] = [];
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const emit = (exitCode?: number) => {
      clearTimeout(timer);
      timer = undefined;
      last = performance.now();
      const bytes = Buffer.concat(waiting);
      waiting = [];
      void printed.emit({ data: { from: end, data: bytes.toString("base64"), exitCode } });
      end += bytes.length;
      pace(end - received);
    };
    program = run((bytes) => {
      log.add(bytes);
      waiting.push(Buffer.from(bytes));
      if (performance.now() - last > 5) emit();
      else timer ??= setTimeout(() => emit(), 5);
    }, emit);
    const keys = { next: 0, early: new Map<number, string>() };
    const server = await startBaselineServer({
      name: "terminal", extensions: [extension],
      register(server) {
        inputTool(server, () => program, keys, (position) => {
          received = Math.max(received, position);
          pace(end - received);
        });
        server.registerTool("terminal_output", { description: "The output so far." }, async () => {
          const { from, bytes } = log.from(0);
          return { content: [], structuredContent: { from, data: bytes.toString("base64") } };
        });
      },
    });
    return { port: server.port, close: async () => { await server.close(); await program.stop(); } };
  },
  async attach(link) {
    const extension = new EventsClientExtension();
    const client = await connect(link.url(), [extension]);
    const output = listeners();
    const input = inputCaller(client);
    let position = 0;
    let said = 0;
    let exitCode: number | undefined;
    const subscription = await extension.subscribe<z.infer<typeof eventSchema>>({ name: "terminal.output", delivery: "push" });
    // Events begin now, so ask for what came before. Events that arrive meanwhile wait, and repeat nothing.
    const { structuredContent } = await callTool(client, "terminal_output");
    const earlier = structuredContent as { from: number; data: string };
    output.emit(Buffer.from(earlier.data, "base64"));
    position = earlier.from + Buffer.from(earlier.data, "base64").length;
    const reading = (async () => {
      for await (const { data: { from, data, exitCode: code } } of subscription) {
        const bytes = Buffer.from(data, "base64").subarray(Math.max(0, position - from));
        position = Math.max(position, from) + bytes.length;
        if (bytes.length) output.emit(bytes);
        exitCode = code ?? exitCode;
        if (position - said > 64 * 1024) input.received(said = position);
      }
    })().catch(() => {});
    return {
      onOutput: output.add, type: input.type, resize: input.resize, exitCode: () => exitCode, redraws: () => 0,
      close: async () => { input.close(); await subscription.cancel(); await client.close(); await reading; },
    };
  },
};

const realtime: Design = {
  name: "Realtime with the terminal profile",
  agreed: ["realtime itself", "the terminal profile"],
  async serve(run) {
    const registry = new RealtimeRegistry();
    let program!: Program;
    const terminal = new SharedTerminal({ write: (bytes) => program.write(bytes), resize: (size) => program.resize(size) });
    terminal.started();
    program = run((bytes) => {
      terminal.output(bytes);
      if (!terminal.busy) return;
      program.pause();
      void terminal.drained().then(() => program.resume());
    }, (code) => terminal.ended(code));
    registry.registerSource({ id: "console", title: "Console", profiles: ["websocket"], data: ["app"], interactions: [TERMINAL] }, {
      onApp: (connection, payload) => void terminal.receive(connection, payload),
      onBinary: (connection, bytes) => terminal.receiveBytes(connection, bytes),
      onClose: (connection) => terminal.detach(connection),
    });
    const running = await startRealtimeMcpServer({
      name: "terminal", port: 0, host: "127.0.0.1", registry,
      createMcpServer: () => new McpServer({ name: "terminal", version: "0.1.0" }, { extensions: [registry.createServerExtension()] }),
    });
    return {
      port: (running.httpServer.address() as AddressInfo).port,
      close: async () => { await running.close(); await program.stop(); },
    };
  },
  async attach(link) {
    const client = await connect(link.url(), [createRealtimeClientExtension()]);
    const source = (await listSources(client)).find(isTerminal)!;
    const output = listeners();
    let view!: TerminalView;
    let redraws = 0;
    let closed = false;
    let connection: Awaited<ReturnType<typeof connectSource>>;
    const open = async (since?: number) => {
      connection = await connectSource(client, source, { WebSocket: WebSocket as never });
      const next = connection;
      view = new TerminalView(next, { onOutput: output.emit, onMissing: () => { redraws += 1; output.emit(CLEAR); } }, since);
      next.onStateChange(async () => {
        while (!closed && !next.ended) {
          if (await open(view.position).then(() => true, () => false)) return;
          await sleep(100);
        }
      });
    };
    await open();
    return {
      onOutput: output.add, resize: (size) => view.resize(size), redraws: () => redraws,
      type: (keys) => { if (connection.state === "open") view.type(Buffer.from(keys, "latin1")); },
      exitCode: () => view.state?.exitCode ?? undefined,
      close: async () => { closed = true; await connection.close(); await client.close(); },
    };
  },
};

const ssh: Design = {
  name: "SSH, with the address from a tool",
  agreed: ["the fields of the address, the one-time password and the server's key"],
  async serve(run) {
    const log = new Log();
    const channels = new Set<ServerChannel>();
    let program!: Program;
    program = run((bytes) => {
      log.add(bytes);
      for (const channel of channels) {
        if (channel.write(Buffer.from(bytes))) continue;
        program.pause();
        channel.once("drain", () => program.resume());
      }
    }, (code) => {
      log.exited(code);
      for (const channel of channels) { channel.exit(code); channel.end(); }
    });
    const passwords = new Set<string>();
    const key = ssh2.utils.generateKeyPairSync("ed25519");
    const sshServer = new ssh2.Server({ hostKeys: [key.private] }, (client) => {
      client.on("error", () => {});
      client.on("authentication", (context) => {
        if (context.method === "password" && passwords.delete(context.password)) context.accept();
        else context.reject(["password"]);
      });
      client.on("ready", () => client.on("session", (accept) => {
        const session = accept();
        const size = (accepted: (() => void) | undefined, info: Size) => { program.resize({ cols: info.cols, rows: info.rows }); accepted?.(); };
        session.on("pty", (accepted, _reject, info) => size(accepted, info));
        session.on("window-change", (accepted, _reject, info) => size(accepted as (() => void) | undefined, info));
        session.on("shell", (accepted) => {
          const channel = accepted();
          channel.write(log.from(0).bytes);
          channels.add(channel);
          channel.on("data", (bytes: Buffer) => program.write(bytes));
          channel.on("close", () => { channels.delete(channel); program.resume(); });
          channel.on("error", () => {});
        });
      }));
    });
    await new Promise<void>((resolve) => sshServer.listen(0, "127.0.0.1", resolve));
    const server = await startBaselineServer({
      name: "terminal", register(server) {
        server.registerTool("terminal_address", { description: "Where to reach the terminal, once." }, async () => {
          const password = crypto.randomUUID();
          passwords.add(password);
          return { content: [], structuredContent: { user: "mcp", password, hostKey: key.public.split(" ")[1] } };
        });
      },
    });
    return {
      port: server.port, sshPort: (sshServer.address() as AddressInfo).port,
      close: async () => { sshServer.close(); await server.close(); await program.stop(); },
    };
  },
  async attach(link, sshLink) {
    const client = await connect(link.url());
    const output = listeners();
    let size: Size = { cols: 80, rows: 24 };
    let exitCode: number | undefined;
    let redraws = -1;
    let closed = false;
    let channel: ssh2.ClientChannel | undefined;
    let session: ssh2.Client;
    const open = async () => {
      const { structuredContent } = await callTool(client, "terminal_address");
      const { user, password, hostKey } = structuredContent as { user: string; password: string; hostKey: string };
      session = new ssh2.Client();
      await new Promise<void>((resolve, reject) => {
        session.on("error", reject).on("close", () => reject(new Error("closed"))).on("ready", () => {
          session.shell({ ...size, term: "xterm-256color" }, (error, opened) => {
            if (error) return reject(error);
            channel = opened;
            // A new session starts from the beginning, on a clean screen.
            if (redraws += 1) output.emit(CLEAR);
            opened.on("data", (bytes: Buffer) => output.emit(bytes));
            opened.on("exit", (code: number) => { exitCode = code; });
            resolve();
          });
        }).connect({
          host: "127.0.0.1", port: sshLink!.port, username: user, password,
          hostVerifier: (offered: Buffer) => offered.toString("base64") === hostKey,
        });
      });
      session.on("close", async () => {
        channel = undefined;
        while (!closed && exitCode === undefined) {
          if (await open().then(() => true, () => false)) return;
          await sleep(100);
        }
      });
    };
    await open();
    return {
      onOutput: output.add, exitCode: () => exitCode, redraws: () => redraws,
      type: (keys) => void channel?.write(Buffer.from(keys, "latin1")),
      resize(next) { size = next; channel?.setWindow(next.rows, next.cols, 0, 0); },
      close: async () => { closed = true; session.end(); await client.close(); },
    };
  },
};

export const designs = [tools, events, realtime, ssh];
