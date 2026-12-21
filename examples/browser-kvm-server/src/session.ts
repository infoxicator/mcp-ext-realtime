import { type RtpPacket } from "werift";
import { findChromium, openChromium, type BrowserEngine, type Control } from "./browser-engine.js";
import { openFallback } from "./fallback.js";
import {
  clientMessageSchema, requirePoint, VIEWPORT, viewportPoint, type BrowserState, type Command, type Receipt,
} from "./protocol.js";
import { encodeVideo } from "./video.js";

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

const clampToViewport = ({ x, y }: { x: number; y: number }) => ({
  x: Math.min(VIEWPORT.width, Math.max(0, x)), y: Math.min(VIEWPORT.height, Math.max(0, y)),
});

export class BrowserSession {
  private readonly runtime = new AbortController();
  private readonly state: BrowserState;
  private engine?: BrowserEngine;
  private started?: Promise<void>;
  private playback?: Promise<void>;
  private latestFrame?: Buffer;
  private heartbeat?: ReturnType<typeof setInterval>;
  private pageTimer?: ReturnType<typeof setTimeout>;
  private readingPage?: Promise<void>;
  private commands = Promise.resolve();
  private pending = 0;
  private frames = 0;
  private lastFpsTime = performance.now();

  constructor(
    connectionId: string,
    private readonly startUrl: string,
    private readonly publish: (message: BrowserState | Receipt) => void,
    private readonly forward: (packet: RtpPacket) => void,
  ) {
    this.state = {
      type: "browser:state", connectionId, url: startUrl, title: "", viewport: VIEWPORT,
      controller: "shared", lastInput: null, engine: "starting", fps: 0,
      humanCursor: null, humanClick: null, agentCursor: null, agentClick: null,
      canGoBack: false, canGoForward: false,
    };
  }

  private sendState() {
    this.publish({ ...this.state });
  }

  start() {
    this.started ??= this.launch();
  }

  private async launch() {
    this.sendState();
    const signal = this.runtime.signal;
    const onFrame = (frame: Buffer) => { this.latestFrame = frame; };
    try {
      const executable = await findChromium();
      signal.throwIfAborted();
      this.engine = executable
        ? await openChromium(executable, this.startUrl, signal, onFrame, () => this.schedulePageRead(), (error) => this.fail(error))
        : openFallback(this.startUrl, onFrame);
      if (signal.aborted) {
        await this.engine.close();
        this.engine = undefined;
        return;
      }

      this.state.engine = this.engine.kind;
      this.playback = encodeVideo(this.engine.format, () => this.latestFrame, signal, (packet) => {
        if (packet.header.marker) this.frames++;
        this.forward(packet);
      }).catch((error) => this.fail(messageOf(error)));
      await this.refreshPage().catch(() => {});
      if (signal.aborted) return;
      this.sendState();
      this.lastFpsTime = performance.now();
      this.heartbeat = setInterval(() => {
        const now = performance.now();
        this.state.fps = Math.round(this.frames * 1000 / (now - this.lastFpsTime));
        this.frames = 0;
        this.lastFpsTime = now;
        this.sendState();
        void this.refreshPage().catch(() => {});
      }, 1000);
    } catch (error) {
      this.fail(messageOf(error));
    }
  }

  private fail(error: string) {
    if (this.runtime.signal.aborted) return;
    this.state.engine = "unavailable";
    this.state.fps = 0;
    this.state.error = error.slice(0, 300);
    console.error("[browser-kvm-server]", error);
    this.sendState();
    void this.stop().catch((cause) => console.error("[browser-kvm-server] Cleanup:", cause));
  }

  private schedulePageRead() {
    clearTimeout(this.pageTimer);
    this.pageTimer = setTimeout(() => {
      void this.refreshPage().catch(() => {});
    }, 75);
  }

  private refreshPage() {
    if (this.readingPage) return this.readingPage;
    const engine = this.engine;
    if (!engine || this.runtime.signal.aborted) return Promise.resolve();
    this.readingPage = engine.page().then((page) => {
      if (this.runtime.signal.aborted) return;
      const changed = page.url !== this.state.url || page.title !== this.state.title ||
        page.canGoBack !== this.state.canGoBack || page.canGoForward !== this.state.canGoForward;
      Object.assign(this.state, page);
      if (changed) this.sendState();
    }).finally(() => { this.readingPage = undefined; });
    return this.readingPage;
  }

  receive(raw: string | Buffer) {
    if (Buffer.byteLength(raw) > 32_768) return;
    let payload: unknown;
    try { payload = JSON.parse(raw.toString()); } catch { return; }
    const result = clientMessageSchema.safeParse(payload);
    if (!result.success) {
      if (typeof payload !== "object" || payload === null) return;
      const { id, type, actor } = payload as Record<string, unknown>;
      if (typeof type !== "string" || !type.startsWith("browser:")) return;
      this.publish({
        type: "browser:action_receipt", id: typeof id === "string" ? id.slice(0, 64) : undefined,
        action: type.slice(0, 64), actor: actor === "agent" ? "agent" : "human", ok: false,
        error: result.error.issues[0]?.message.slice(0, 300) ?? "Invalid command.", timestamp: Date.now(),
      });
      return;
    }
    void this.submit(result.data);
  }

  submit(command: Command): Promise<Receipt> {
    if (this.pending >= 64) return Promise.resolve(this.receipt(command, "Too many pending browser actions."));
    this.pending++;
    const action = this.commands.then(() => this.execute(command)).finally(() => { this.pending--; });
    this.commands = action.then(() => {}, () => {});
    return action;
  }

  private async click(engine: BrowserEngine, command: Extract<Command, { type: "browser:click" }>) {
    const point = viewportPoint(requirePoint(command));
    await engine.input(command, null);
    const cursor = { ...point, timestamp: Date.now() };
    this.state[command.actor === "human" ? "humanCursor" : "agentCursor"] = cursor;
    this.state[command.actor === "human" ? "humanClick" : "agentClick"] = cursor;
  }

  private async type(engine: BrowserEngine, command: Extract<Command, { type: "browser:type" }>): Promise<Control | undefined> {
    const { actor, target, x, y } = command;
    if (target !== undefined || x !== undefined || y !== undefined) {
      const point = target === undefined ? requirePoint(command) : { ...await engine.locate(target, true), space: "viewport" as const };
      await this.click(engine, { type: "browser:click", actor, x: point.x, y: point.y, space: point.space, button: "left", count: 1 });
    }
    const field = await engine.focusedField();
    // Chrome accepts text with nothing focused and drops it, which would look like success.
    if (!field && command.text) {
      const fields = (await engine.landmarks()).filter(({ role }) => role === "textbox" || role === "searchbox").map(({ name }) => `"${name}"`);
      throw new Error(`No text field is focused, so nothing was typed. ${fields.length ? `Set target to one of: ${fields.join(", ")}.` : "This page shows no text fields."}`);
    }
    if (field && actor === "agent") {
      this.state.agentCursor = { ...viewportPoint({ ...clampToViewport(field), space: "viewport" }), timestamp: Date.now() };
      this.sendState();
    }
    await engine.input(command, null);
    return field;
  }

  private async execute(command: Command): Promise<Receipt> {
    let control: Control | undefined;
    try {
      const timestamp = Date.now();
      if (this.runtime.signal.aborted) throw new Error(this.state.error ?? "Browser session closed.");
      if (command.type === "browser:set_control") {
        this.state.controller = command.controller;
      } else {
        if (!this.engine) await this.started;
        const engine = this.engine;
        if (!engine || this.runtime.signal.aborted) throw new Error(this.state.error ?? "Browser is unavailable.");
        if (command.actor === "agent" && this.state.controller === "human") {
          throw new Error("Human has control. Request agent or shared control first.");
        }
        const cursor = command.actor === "human" ? "humanCursor" : "agentCursor";
        if (command.type === "browser:move" && command.actor === "human" && this.state.controller === "agent") {
          this.state[cursor] = { ...viewportPoint(command), timestamp };
          this.sendState();
          return this.receipt(command);
        }

        if (command.type === "browser:click") {
          if (command.target !== undefined) {
            control = await engine.locate(command.target, false);
            command = { ...command, x: control.x, y: control.y, space: "viewport" };
          }
          await this.click(engine, command);
        } else if (command.type === "browser:type") control = await this.type(engine, command);
        else await engine.input(command, this.state[cursor]);
        this.runtime.signal.throwIfAborted();
        if (command.actor === "human" && this.state.controller === "agent") this.state.controller = "human";
        if (command.type === "browser:move") this.state[cursor] = { ...viewportPoint(command), timestamp };
        // The agent has no physical pointer, so show where its scrolling lands.
        if (command.type === "browser:scroll" && command.actor === "agent") {
          const point = command.x === undefined ? this.state.agentCursor ?? { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 } : viewportPoint(requirePoint(command));
          this.state.agentCursor = { x: point.x, y: point.y, timestamp };
        }
        if (["browser:navigate", "browser:back", "browser:forward", "browser:reload"].includes(command.type)) {
          await this.refreshPage().catch(() => {});
        }
      }
      this.state.lastInput = { type: command.type, actor: command.actor, timestamp };
      this.sendState();
      return this.receipt(command, undefined, control);
    } catch (error) {
      return this.receipt(command, messageOf(error));
    }
  }

  private receipt(command: Command, error?: string, control?: Control): Receipt {
    const receipt: Receipt = {
      type: "browser:action_receipt", id: command.id, action: command.type, actor: command.actor,
      ok: error === undefined, error: error?.slice(0, 700), timestamp: Date.now(),
      ...(control && { control: { role: control.role, name: control.name } }),
    };
    this.publish(receipt);
    return receipt;
  }

  async inspect() {
    await this.refreshPage().catch(() => {});
    const landmarks = await this.engine?.landmarks().catch(() => []) ?? [];
    return { ...this.state, landmarks };
  }

  private stopping?: Promise<void>;

  stop() {
    this.stopping ??= (async () => {
      this.runtime.abort();
      clearTimeout(this.pageTimer);
      clearInterval(this.heartbeat);
      await this.started;
      await Promise.all([this.engine?.close(), this.playback]);
      this.engine = undefined;
      this.latestFrame = undefined;
    })();
    return this.stopping;
  }
}
