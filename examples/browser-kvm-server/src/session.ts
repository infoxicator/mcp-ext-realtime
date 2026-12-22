import type { RtpPacket } from "werift";
import { findChromium, openChromium, type BrowserEngine, type Field, type Landmark } from "./browser-engine.js";
import { openFallback } from "./fallback.js";
import {
  clientMessageSchema, requirePoint, VIEWPORT, viewportPoint,
  type Actor, type BrowserState, type Command, type CommandInput, type Receipt,
} from "./protocol.js";
import { describeUrl, TypedText } from "./typed-text.js";
import { encodeVideo } from "./video.js";

/** In shared control, the model waits this long after the user's last click or key. */
const USER_BUSY_MS = 2_000;
/** How long the state keeps saying what the user did, since the model may miss an observation. */
const REMEMBER_CHANGES_MS = 5 * 60_000;
const MAX_CHANGES = 8;
const MAX_PAGE_TEXT = 1_500;

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const quote = (text: string) => `“${text}”`;
const clampToViewport = ({ x, y }: { x: number; y: number }) => ({
  x: Math.min(VIEWPORT.width, Math.max(0, x)), y: Math.min(VIEWPORT.height, Math.max(0, y)),
});

/** One open connection that shows this browser. */
export interface Viewer {
  sendApp(message: BrowserState | Receipt): void;
  observe(text: string): void;
  video(packet: Buffer): void;
  end(): void;
}

/** What a tool reports. `ok` is false when the action had no effect. */
export interface Outcome {
  ok: boolean;
  text: string;
}

/** One browser. It outlives the connections that show it, so that tools work without one. */
export class BrowserSession {
  private readonly runtime = new AbortController();
  private readonly viewers = new Set<Viewer>();
  private readonly typed = new TypedText();
  private readonly state: BrowserState;
  private engine?: BrowserEngine;
  private readonly started: Promise<void>;
  private playback?: { stop: AbortController; done: Promise<void> };
  private latestFrame?: Buffer;
  private heartbeat?: ReturnType<typeof setInterval>;
  private pageTimer?: ReturnType<typeof setTimeout>;
  private reading?: Promise<void>;
  private commands: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private frames = 0;
  private lastFpsTime = performance.now();
  private landmarks: Landmark[] = [];
  private text = "";
  private changes: Array<{ at: number; text: string }> = [];
  private keys = "";
  private lastUserInput = 0;
  private lastUserAction = 0;
  private lastUsed = Date.now();

  constructor(private readonly startUrl: string, private readonly onStop: () => void) {
    this.state = {
      type: "browser:state", url: startUrl, title: "", viewport: VIEWPORT,
      controller: "shared", request: null, engine: "starting", fps: 0,
      humanCursor: null, humanClick: null, agentCursor: null, agentClick: null,
      canGoBack: false, canGoForward: false,
    };
    this.started = this.launch();
  }

  /** Resolves when the first page is open, or explains why there is none. */
  async ready() {
    await this.started;
    if (!this.engine) throw new Error(this.state.error ?? "The browser is not running.");
  }

  /** Milliseconds since anyone watched or used it. */
  get idleFor() {
    return this.viewers.size > 0 ? 0 : Date.now() - this.lastUsed;
  }

  // ---------------------------------------------------------------- Viewers

  addViewer(viewer: Viewer) {
    this.viewers.add(viewer);
    viewer.sendApp(this.state);
    viewer.observe(this.describe());
    this.startVideo();
    return () => {
      if (!this.viewers.delete(viewer) || this.viewers.size > 0) return;
      this.lastUsed = Date.now();
      this.playback?.stop.abort();
      if (this.state.controller !== "human") return;
      // Nobody is left to hand control back.
      this.setController("shared");
      this.remember("disconnected, which gave control back");
    };
  }

  private startVideo() {
    if (!this.engine || this.viewers.size === 0 || this.runtime.signal.aborted || this.playback?.stop.signal.aborted === false) return;
    const previous = this.playback?.done;
    const { format } = this.engine;
    const stop = new AbortController();
    const done = (async () => {
      await previous;
      await encodeVideo(format, () => this.latestFrame, stop.signal, (packet: RtpPacket) => {
        if (packet.header.marker) this.frames++;
        const bytes = packet.serialize();
        for (const viewer of this.viewers) viewer.video(bytes);
      });
    })().catch((error) => this.fail(messageOf(error)));
    this.playback = { stop, done };
  }

  private sendState() {
    for (const viewer of this.viewers) viewer.sendApp(this.state);
  }

  private publish() {
    this.sendState();
    const text = this.describe();
    for (const viewer of this.viewers) viewer.observe(text);
  }

  // ---------------------------------------------------------------- What the model reads

  private remember(text: string) {
    if (this.changes.at(-1)?.text !== text) this.changes.push({ at: 0, text });
    this.changes.at(-1)!.at = Date.now();
    this.changes = this.changes.slice(-MAX_CHANGES);
  }

  /**
   * The current state in words. Everything the model reads about the page comes through here or `redact`.
   * While the user has control it names the page only, because they may be signing in.
   */
  describe(detail: "brief" | "full" = "brief"): string {
    const { title, url, controller, engine, error } = this.state;
    if (engine === "starting") return "The browser is starting.";
    if (engine === "unavailable") return this.redact(`The browser is not running. ${error ?? ""}`);
    this.changes = this.changes.filter(({ at }) => Date.now() - at < REMEMBER_CHANGES_MS);
    const lines = [
      `The shared browser shows ${title ? `${quote(title)} at ` : ""}${describeUrl(url)}.`,
      {
        human: "The user has control. You cannot act until they hand it back.",
        shared: "You and the user can both act.",
        agent: "You have control. The user can take over at any time.",
      }[controller],
      ...(this.changes.length ? [`Last changes: the user ${this.changes.map(({ text }) => text).join(", then ")}.`] : []),
    ];
    if (controller !== "human") lines.push(...this.describePage(detail));
    return this.redact(lines.join("\n"));
  }

  private describePage(detail: "brief" | "full") {
    const names = (...roles: string[]) => [...new Set(this.landmarks.filter(({ role, name }) => name && roles.includes(role)).map(({ name }) => name))];
    if (detail === "full") {
      const controls = this.landmarks.filter(({ x }) => x !== undefined);
      return [
        ...(this.text ? [`Text on the page:\n${this.text.replace(/\n{2,}/g, "\n").slice(0, MAX_PAGE_TEXT)}`] : []),
        `Controls in view:\n${controls.map(({ role, name, x, y }) => `${role} ${quote(name)} at ${x}, ${y}`).join("\n") || "none"}`,
      ];
    }
    return ([
      ["Headings", names("heading").slice(0, 6)], ["Messages", names("status", "alert").slice(0, 4)],
      ["Fields", names("textbox", "searchbox", "combobox").slice(0, 10)],
      ["Buttons", names("button").slice(0, 10)], ["Links", names("link").slice(0, 10)],
    ] as const).flatMap(([label, found]) => found.length ? [`${label}: ${found.map(quote).join(", ")}.`] : []);
  }

  private redact(text: string) {
    return this.typed.redact(text);
  }

  /** The current state for a tool, freshly read. */
  async inspect(): Promise<string> {
    this.lastUsed = Date.now();
    await this.ready();
    await this.refresh(true).catch(() => {});
    return this.describe("full");
  }

  // ---------------------------------------------------------------- The page

  private async launch() {
    const signal = this.runtime.signal;
    const onFrame = (frame: Buffer) => { this.latestFrame = frame; };
    try {
      const executable = await findChromium();
      signal.throwIfAborted();
      const engine = executable
        ? await openChromium(executable, this.startUrl, signal, onFrame, () => this.schedulePageRead(), (error) => this.fail(error))
        : openFallback(this.startUrl, onFrame);
      if (signal.aborted) return await engine.close();
      this.engine = engine;
      await engine.settle().catch(() => {});
      this.state.engine = engine.kind;
      await this.refresh().catch(() => {});
      if (signal.aborted) return;
      this.startVideo();
      this.publish();
      this.heartbeat = setInterval(() => {
        const now = performance.now();
        this.state.fps = Math.round(this.frames * 1000 / (now - this.lastFpsTime));
        this.frames = 0;
        this.lastFpsTime = now;
        this.sendState();
        if (this.viewers.size > 0) void this.refresh().catch(() => {});
      }, 1000);
    } catch (error) {
      this.fail(messageOf(error));
    }
  }

  private fail(error: string) {
    if (this.runtime.signal.aborted) return;
    this.state.engine = "unavailable";
    this.state.fps = 0;
    this.state.error = this.redact(error).slice(0, 300);
    console.error("[browser-kvm-server]", this.state.error);
    this.publish();
    void this.stop();
  }

  private schedulePageRead() {
    clearTimeout(this.pageTimer);
    this.pageTimer = setTimeout(() => void this.refresh().catch(() => {}), 75);
  }

  /** Reads the page and tells viewers. With `fresh`, does not settle for a read that already started. */
  private async refresh(fresh = false): Promise<void> {
    if (this.reading) {
      if (!fresh) return this.reading;
      await this.reading.catch(() => {});
    }
    this.reading ??= this.read().finally(() => { this.reading = undefined; });
    return this.reading;
  }

  private async read() {
    const engine = this.engine;
    if (!engine || this.runtime.signal.aborted) return;
    const [page, landmarks, text] = await Promise.all([engine.page(), engine.landmarks(), engine.text()]);
    if (this.runtime.signal.aborted) return;
    const opened = page.url.split("#")[0] !== this.state.url.split("#")[0];
    Object.assign(this.state, page);
    this.landmarks = landmarks;
    this.text = text;
    // The model knows what its own actions opened. Tell it what the user's did.
    if (opened && this.lastUserAction > 0) this.remember(`opened ${quote(page.title || describeUrl(page.url))}`);
    if (this.state.engine !== "starting") this.publish();
  }

  // ---------------------------------------------------------------- Acting

  /** Input from a viewer. */
  async receive(viewer: Viewer, payload: unknown) {
    const { data: command, error } = clientMessageSchema.safeParse(payload);
    if (command) {
      if (command.type !== "browser:move" && command.type !== "browser:set_control") this.lastUserInput = Date.now();
      viewer.sendApp(await this.submit(command, "human"));
      return;
    }
    const { id, type } = (payload ?? {}) as Record<string, unknown>;
    if (typeof type !== "string" || !type.startsWith("browser:")) return;
    viewer.sendApp({
      type: "browser:action_receipt", id: typeof id === "string" ? id.slice(0, 64) : undefined,
      action: type.slice(0, 64), ok: false, error: error.issues[0]?.message.slice(0, 300) ?? "Invalid command.", timestamp: Date.now(),
    });
  }

  /** An action from a tool. Waits for its effect, and reports it. */
  async act(input: Exclude<CommandInput, { type: "browser:set_control" }>, done: string): Promise<Outcome> {
    this.lastUsed = Date.now();
    await this.ready();
    await this.refresh(true).catch(() => {});
    const view = () => JSON.stringify([this.state.url, this.state.title, this.landmarks, this.text]);
    const before = view();
    const receipt = await this.submit(clientMessageSchema.parse(input), "agent");
    if (!receipt.ok) return { ok: false, text: this.redact(receipt.error ?? "The action failed.") };
    await this.engine?.settle().catch(() => {});
    await this.refresh(true).catch(() => {});
    const unchanged = input.type !== "browser:type" && input.type !== "browser:scroll" && view() === before;
    return { ok: true, text: `${this.redact(done)}${unchanged ? " Nothing on the page changed." : ""}\n${this.describe()}` };
  }

  /** Gives the user control, with a reason they can read. */
  async askUser(reason: string): Promise<Outcome> {
    this.lastUsed = Date.now();
    await this.ready();
    if (this.viewers.size === 0) {
      return { ok: false, text: "Nobody is connected to the live browser, so nobody can take over. Ask the user to open it." };
    }
    this.setController("human");
    this.state.request = reason;
    this.publish();
    return { ok: true, text: "The user has control and can see your request. The next observation that says they handed it back describes what changed. Without live access, call browser_get_state." };
  }

  private setController(controller: BrowserState["controller"]) {
    this.state.controller = controller;
    if (controller !== "human") this.state.request = null;
  }

  private submit(command: Command, actor: Actor): Promise<Receipt> {
    const receipt = (error?: string): Receipt => ({
      type: "browser:action_receipt", id: command.id, action: command.type,
      ok: error === undefined, error: error?.slice(0, 700), timestamp: Date.now(),
    });
    if (this.pending >= 64) return Promise.resolve(receipt("Too many pending browser actions."));
    this.pending++;
    const action = this.commands.then(() => this.execute(command, actor)).then(() => receipt(), (error) => receipt(messageOf(error)))
      .finally(() => { this.pending--; });
    this.commands = action;
    return action;
  }

  private async execute(command: Command, actor: Actor) {
    if (this.runtime.signal.aborted) throw new Error(this.state.error ?? "The browser was closed.");
    if (command.type === "browser:set_control") {
      const before = this.state.controller;
      this.setController(command.controller);
      if (before === "human" && command.controller !== "human") {
        this.remember("handed control back");
        await this.refresh(true).catch(() => {});
      } else if (before !== "human" && command.controller === "human") this.remember("took control");
      this.publish();
      return;
    }
    await this.started;
    const engine = this.engine;
    if (!engine || this.runtime.signal.aborted) throw new Error(this.state.error ?? "The browser is not running.");
    const human = actor === "human";
    if (!human) this.checkTurn();
    const cursor = human ? "humanCursor" : "agentCursor";
    const timestamp = Date.now();
    if (command.type === "browser:move" && human && this.state.controller === "agent") {
      this.state[cursor] = { ...viewportPoint(command), timestamp };
      this.sendState();
      return;
    }

    if (human && this.state.controller === "agent") this.takeOver();
    if (command.type === "browser:click") {
      if (command.target !== undefined) {
        const control = await engine.locate(command.target, false);
        command = { ...command, x: control.x, y: control.y, space: "viewport" };
      }
      await this.click(engine, command, actor);
      if (human) await this.guardSecret(engine);
    } else if (command.type === "browser:type") {
      await this.type(engine, command, actor);
    } else if (command.type === "browser:key" && human) {
      await this.press(engine, command);
    } else {
      await engine.input(command, this.state[cursor]);
    }
    this.runtime.signal.throwIfAborted();

    if (command.type === "browser:move") this.state[cursor] = { ...viewportPoint(command), timestamp };
    else this.lastUserAction = human ? timestamp : 0;
    // The agent has no physical pointer, so show where its scrolling lands.
    if (command.type === "browser:scroll" && !human) {
      const point = this.state.agentCursor ?? { x: VIEWPORT.width / 2, y: VIEWPORT.height / 2 };
      this.state.agentCursor = { x: point.x, y: point.y, timestamp };
    }
    this.sendState();
    if (command.type !== "browser:move") this.schedulePageRead();
  }

  /** Keeps the two from typing over each other. This is coordination, not access control: both act for one account. */
  private checkTurn() {
    if (this.state.controller === "human") {
      throw new Error("The user has control, so nothing happened. Wait until they hand it back.");
    }
    if (this.state.controller === "shared" && Date.now() - this.lastUserInput < USER_BUSY_MS) {
      throw new Error("The user is using the browser right now, so nothing happened. Check what changed, then try again.");
    }
  }

  private takeOver() {
    this.setController("human");
    this.remember("took control");
    this.publish();
  }

  /** From here until they hand it back, nothing the model does can move the focus away from a password field. */
  private async guardSecret(engine: BrowserEngine): Promise<Field | undefined> {
    const field = await engine.focusedField().catch(() => undefined);
    if (field?.secret && this.state.controller !== "human") this.takeOver();
    return field;
  }

  private async click(engine: BrowserEngine, command: Extract<Command, { type: "browser:click" }>, actor: Actor) {
    const point = viewportPoint(requirePoint(command));
    if (actor === "human") this.finishTyping();
    await engine.input(command, null);
    const cursor = { ...point, timestamp: Date.now() };
    this.state[actor === "human" ? "humanCursor" : "agentCursor"] = cursor;
    this.state[actor === "human" ? "humanClick" : "agentClick"] = cursor;
  }

  private async press(engine: BrowserEngine, command: Extract<Command, { type: "browser:key" }>) {
    const field = await this.guardSecret(engine);
    const printable = Array.from(command.key).length === 1 && !(command.modifiers & 6);
    // Note it before the page can react to it, and again afterwards, because the caret may be in the middle.
    if (printable) this.noteTyped("keys", this.keys += command.key, field);
    else if (command.key === "Backspace") this.keys = Array.from(this.keys).slice(0, -1).join("");
    else this.finishTyping();
    await engine.input(command, null);
    if (printable) await this.noteField(engine);
  }

  private finishTyping() {
    this.keys = "";
    this.typed.finish();
  }

  private noteTyped(source: "keys" | "field", text: string, field?: Field) {
    // A field in another frame cannot be read, so treat it as a password.
    this.typed.edit(source, text, !field || field.secret || field.value === undefined);
    if (field) this.remember(field.name ? `typed in ${quote(field.name)}` : "typed in a field");
  }

  private async noteField(engine: BrowserEngine) {
    const field = await engine.focusedField().catch(() => undefined);
    if (field?.value !== undefined) this.noteTyped("field", field.value, field);
  }

  private async type(engine: BrowserEngine, command: Extract<Command, { type: "browser:type" }>, actor: Actor) {
    const { target, x, y, text, submit } = command;
    const human = actor === "human";
    if (target !== undefined || x !== undefined || y !== undefined) {
      const point = target === undefined ? requirePoint(command) : { ...await engine.locate(target, true), space: "viewport" as const };
      await this.click(engine, { type: "browser:click", x: point.x, y: point.y, space: point.space, button: "left", count: 1 }, actor);
    }
    const field = human ? await this.guardSecret(engine) : await engine.focusedField();
    // Chrome accepts text with nothing focused and drops it, which would look like success.
    if (!field && text) {
      const fields = (await engine.landmarks()).filter(({ role }) => role === "textbox" || role === "searchbox").map(({ name }) => `"${name}"`);
      throw new Error(`No text field is focused, so nothing was typed. ${fields.length ? `Set target to one of: ${fields.join(", ")}.` : "This page shows no text fields."}`);
    }
    if (human) {
      this.noteTyped("keys", this.keys += text, field);
      await engine.input({ ...command, submit: false }, null);
      await this.noteField(engine);
      if (submit) this.finishTyping();
    } else if (field) {
      if (field.secret) throw new Error(`${quote(field.name)} is a password field, so nothing was typed. Use browser_ask_user to let the user fill it in.`);
      this.state.agentCursor = { ...viewportPoint({ ...clampToViewport(field), space: "viewport" }), timestamp: Date.now() };
      this.sendState();
      await engine.input({ type: "browser:key", key: "a", modifiers: process.platform === "darwin" ? 4 : 2 }, null);
      await engine.input({ ...command, submit: false }, null);
      const value = (await engine.focusedField())?.value;
      const words = (text: string) => text.replace(/\s+/g, " ").trim();
      if (value !== undefined && words(value) !== words(text)) throw new Error(`${quote(field.name)} did not accept the text as given. Check the field.`);
    }
    if (submit) await engine.input({ type: "browser:key", key: "Enter", modifiers: 0 }, null);
  }

  // ---------------------------------------------------------------- End

  private stopping?: Promise<void>;

  stop() {
    this.stopping ??= (async () => {
      this.runtime.abort();
      this.onStop();
      this.playback?.stop.abort();
      clearTimeout(this.pageTimer);
      clearInterval(this.heartbeat);
      for (const viewer of this.viewers) viewer.end();
      await this.started;
      await Promise.all([this.engine?.close(), this.playback?.done]);
      this.engine = undefined;
      this.latestFrame = undefined;
    })().catch((error) => console.error("[browser-kvm-server] Cleanup:", messageOf(error)));
    return this.stopping;
  }
}
