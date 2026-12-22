import { constants } from "node:fs";
import { access, mkdtemp, readdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { FPS, requirePoint, VIEWPORT, viewportPoint, type Command, type Cursor } from "./protocol.js";
import { managedProcess } from "./process.js";

export type BrowserPage = { url: string; title: string; canGoBack: boolean; canGoForward: boolean };
export type Landmark = { role: string; name: string; x?: number; y?: number };
export type Control = { role: string; name: string; x: number; y: number };
/** `value` never leaves the session. It is undefined when the field is inside another frame. */
export type Field = Control & { secret: boolean; value?: string };
/** The session resolves control names to viewport points before input reaches an engine. */
export type RawInput = Exclude<Command, { type: "browser:set_control" }>;

export interface BrowserEngine {
  kind: "chromium" | "fallback";
  format: "mjpeg" | "ppm";
  input(command: RawInput, pointer: Cursor | null): Promise<void>;
  page(): Promise<BrowserPage>;
  landmarks(): Promise<Landmark[]>;
  /** The visible text, without what fields contain. */
  text(): Promise<string>;
  /** Waits for a page that is loading, but not forever. */
  settle(): Promise<void>;
  /** Finds a visible control by name and scrolls it into view. */
  locate(name: string, textOnly: boolean): Promise<Control>;
  /** The field that would receive typed text. */
  focusedField(): Promise<Field | undefined>;
  close(): Promise<void>;
}

export async function findChromium(): Promise<string | undefined> {
  const home = homedir();
  const configured = process.env.BROWSER_KVM_CHROME;
  const local = process.env.LOCALAPPDATA;
  const candidates = [
    configured,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    join(home, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
    local && join(local, "Google/Chrome/Application/chrome.exe"),
    ...["PROGRAMFILES", "PROGRAMFILES(X86)"].map((key) => process.env[key] && join(process.env[key]!, "Google/Chrome/Application/chrome.exe")),
    ...(process.env.PATH ?? "").split(delimiter).filter(Boolean).flatMap((dir) =>
      ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome.exe"].map((bin) => join(dir, bin))),
  ];
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH === "0" ? undefined :
    process.env.PLAYWRIGHT_BROWSERS_PATH || (process.platform === "darwin" ? join(home, "Library/Caches/ms-playwright") :
      process.platform === "win32" ? join(local ?? home, "ms-playwright") :
        join(process.env.XDG_CACHE_HOME || join(home, ".cache"), "ms-playwright"));
  if (cache) {
    const dirs = (await readdir(cache).catch(() => [])).filter((dir) => /^chromium(?:_headless_shell)?-\d+$/.test(dir))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const dir of dirs) {
      candidates.push(...[
        "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
        "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        "chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium",
        "chrome-mac-x64/Chromium.app/Contents/MacOS/Chromium",
        "chrome-linux64/chrome", "chrome-linux/chrome", "chrome-win64/chrome.exe", "chrome-win/chrome.exe",
        "chrome-headless-shell-mac-arm64/chrome-headless-shell", "chrome-headless-shell-mac-x64/chrome-headless-shell",
        "chrome-headless-shell-linux64/chrome-headless-shell", "chrome-headless-shell-win64/chrome-headless-shell.exe",
      ].map((file) => join(cache, dir, file)));
    }
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch (error) {
      if (candidate === configured) throw new Error("BROWSER_KVM_CHROME must point to an executable Chromium binary.", { cause: error });
    }
  }
}

type CdpMessage = {
  id?: number;
  method?: string;
  sessionId?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { message: string };
};

class CdpPipe {
  private id = 0;
  private partial = "";
  private closed = false;
  private pending = new Map<number, (message: CdpMessage) => void>();
  onEvent?: (message: CdpMessage) => void;

  constructor(private input: Writable, output: Readable, private signal: AbortSignal) {
    output.setEncoding("utf8").on("data", (chunk: string) => {
      const frames = (this.partial + chunk).split("\0");
      this.partial = frames.pop() ?? "";
      for (const frame of frames) {
        if (!frame) continue;
        const message = JSON.parse(frame) as CdpMessage;
        if (message.id !== undefined) this.pending.get(message.id)?.(message);
        else this.onEvent?.(message);
      }
    });
    input.on("error", () => this.close());
    output.on("error", () => this.close());
    output.once("end", () => this.close());
    signal.addEventListener("abort", () => this.close(), { once: true });
  }

  send<Result = unknown>(method: string, params?: object, sessionId?: string): Promise<Result> {
    this.signal.throwIfAborted();
    if (this.closed) return Promise.reject(new Error("Chromium DevTools pipe closed."));
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish({ error: { message: "Timed out" } }), 8000);
      const finish = (message: CdpMessage) => {
        clearTimeout(timer);
        this.pending.delete(id);
        if (message.error) reject(new Error(`${method}: ${message.error.message}`));
        else resolve(message.result as Result);
      };
      this.pending.set(id, finish);
      this.input.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
    });
  }

  close() {
    this.closed = true;
    for (const finish of this.pending.values()) finish({ error: { message: "Chromium DevTools pipe closed" } });
  }

  requestBrowserExit() {
    if (!this.input.destroyed) this.input.write(JSON.stringify({ id: ++this.id, method: "Browser.close" }) + "\0");
  }
}

const virtualKeys: Record<string, number> = {
  Backspace: 8, Tab: 9, Enter: 13, Escape: 27, " ": 32, PageUp: 33, PageDown: 34, End: 35, Home: 36,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Insert: 45, Delete: 46,
};
const isWebUrl = (url?: string): url is string => /^https?:/i.test(url ?? "");
const accessibleRoles = new Set([
  "banner", "main", "navigation", "complementary", "contentinfo", "search", "region", "form", "heading",
  "link", "button", "textbox", "searchbox", "combobox", "listbox", "checkbox", "radio", "tab", "switch", "slider", "status", "alert",
]);

// Native select menus are separate OS widgets that a screencast cannot capture. Base-select menus render in the page.
const selectMenuScript = `{
  const sheet = new CSSStyleSheet();
  const select = "select:not([multiple], [size])";
  // The built-in arrow wraps onto its own line under display: block, so draw one that takes no space.
  sheet.replaceSync(select + "," + select + "::picker(select) { appearance: base-select !important }" +
    select + "::picker-icon { display: none }" +
    select + "{ background: linear-gradient(45deg, transparent 50%, currentColor 50%) right 14px center / 5px 5px no-repeat," +
    "linear-gradient(135deg, currentColor 50%, transparent 50%) right 9px center / 5px 5px no-repeat, Field }");
  document.adoptedStyleSheets.push(sheet);
}`;

const textRoles = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);
const controlRoles = new Set([
  ...textRoles, "link", "button", "listbox", "checkbox", "radio", "tab", "switch", "slider", "option",
  "menuitem", "menuitemcheckbox", "menuitemradio",
]);

export function matchControls<T extends { role: string; name: string }>(controls: T[], name: string, textOnly: boolean): T[] {
  const words = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  // People and models often say "the Name field" for a control named "Name".
  const wanted = words(name);
  const short = wanted.replace(/^the /, "").replace(/ (?:text ?box|text field|field|input|box|button|link|menu|dropdown)$/, "");
  const allowed = controls.filter(({ role }) => (textOnly ? textRoles : controlRoles).has(role));
  for (const test of [
    (value: string) => value === wanted, (value: string) => value === short,
    (value: string) => !!short && ` ${value} `.includes(` ${short} `),
  ]) {
    const found = allowed.filter((control) => test(words(control.name)));
    if (found.length) return found;
  }
  return [];
}

export function missingControl(controls: { role: string; name: string }[], name: string, textOnly: boolean) {
  const available = controls.filter(({ role, name }) => name && (textOnly ? textRoles : controlRoles).has(role))
    .slice(0, 12).map((control) => `${control.role} "${control.name.slice(0, 40)}"`);
  // Many sites hide a field behind a button or link of the same name.
  const [opener] = textOnly ? matchControls(controls, name, false) : [];
  if (opener) return new Error(`"${opener.name.slice(0, 60)}" is a ${opener.role}, not a text field. Click it first, then type into the field it opens.`);
  return new Error(`No ${textOnly ? "text field" : "control"} named "${name.slice(0, 60)}". ${available.length ? `Available: ${available.join(", ")}.` : "None are available on this page."}`);
}

// Runs in the page. An embedded frame may hold a field that cannot be read from here, so it counts as one.
const focusedFieldScript = `(() => {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  if (!element) return null;
  const input = element.matches("input:not([type=button],[type=submit],[type=reset],[type=checkbox],[type=radio],[type=range],[type=file],[type=image],[type=color])");
  if (!(input || element.matches("textarea, iframe") || element.isContentEditable) || element.disabled || element.readOnly) return null;
  const box = element.getBoundingClientRect();
  const name = element.getAttribute("aria-label") || element.labels?.[0]?.textContent || element.placeholder || element.title || element.name || "";
  const frame = element.matches("iframe");
  return {
    role: "textbox", name: String(name).trim().slice(0, 180), x: box.x + box.width / 2, y: box.y + box.height / 2,
    secret: element.type === "password", value: frame ? undefined : element.isContentEditable ? element.innerText : element.value,
  };
})()`;

export async function openChromium(
  executable: string, startUrl: string, signal: AbortSignal,
  onFrame: (frame: Buffer) => void, onPageChange: () => void, onFailure: (message: string) => void,
): Promise<BrowserEngine> {
  signal.throwIfAborted();
  const profile = await mkdtemp(join(tmpdir(), "mcp-browser-kvm-"));
  if (signal.aborted) {
    await rm(profile, { recursive: true, force: true });
    signal.throwIfAborted();
  }
  const proc = managedProcess(executable, [
    "--headless", "--remote-debugging-pipe", `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-dev-shm-usage",
    "--disable-breakpad", "--disable-crash-reporter", "--disable-crashpad-for-testing",
    `--window-size=${VIEWPORT.width},${VIEWPORT.height}`, "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] }, true);
  let stderr = "";
  proc.child.stderr?.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-1800); });
  const cdp = new CdpPipe(proc.child.stdio[3] as Writable, proc.child.stdio[4] as Readable, signal);
  void proc.done.then((reason) => {
    cdp.close();
    if (!signal.aborted) onFailure(`Chromium exited (${reason}).`);
  });
  const close = async () => {
    cdp.close();
    cdp.requestBrowserExit();
    const timer = new AbortController();
    try {
      await Promise.race([proc.done, delay(600, undefined, { signal: timer.signal })]);
    } finally {
      timer.abort();
    }
    await proc.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  };

  try {
    const { targetInfos } = await cdp.send<{ targetInfos: { targetId: string; type: string }[] }>("Target.getTargets");
    const pageTarget = targetInfos.find(({ type }) => type === "page");
    const targetId = pageTarget?.targetId ??
      (await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" })).targetId;
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    const send = <Result = unknown>(method: string, params?: object) => cdp.send<Result>(method, params, sessionId);
    let nextFrame = 0;
    let popupUrl: string | undefined;
    const blankPopups = new Set<string>();
    // The feed shows one tab, so a page that opens another tab continues in this one.
    const followPopup = async (url: string, popupId: string) => {
      await cdp.send("Target.closeTarget", { targetId: popupId }).catch(() => {});
      await navigate(url).catch(() => {});
    };
    cdp.onEvent = ({ method, params, sessionId: source }) => {
      if (params && !signal.aborted && (method === "Target.attachedToTarget" || method === "Target.targetInfoChanged")) {
        const popup = params.targetInfo as { targetId: string; url: string };
        if (popup.targetId === targetId) return;
        if (method === "Target.attachedToTarget") {
          const url = popupUrl;
          popupUrl = undefined;
          // Offline first, so the page loads only once. Closing a tab that is still paused makes Chrome drop later clicks.
          for (const [method, options] of [
            ["Network.enable", {}],
            ["Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }],
            ["Runtime.runIfWaitingForDebugger", {}],
          ] as const) void cdp.send(method, options, params.sessionId as string).catch(() => {});
          if (isWebUrl(url)) void followPopup(url, popup.targetId);
          else blankPopups.add(popup.targetId); // Scripts can open a blank tab and set its address afterwards.
        } else if (isWebUrl(popup.url) && blankPopups.delete(popup.targetId)) void followPopup(popup.url, popup.targetId);
        return;
      }
      if (source !== sessionId || !params || signal.aborted) return;
      if (method === "Page.screencastFrame") {
        void send("Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => {});
        const now = performance.now();
        if (now >= nextFrame && typeof params.data === "string") {
          nextFrame = now + 1000 / FPS / 2;
          onFrame(Buffer.from(params.data, "base64"));
        }
      }
      if (method === "Page.loadEventFired" || method === "Page.navigatedWithinDocument" ||
          (method === "Page.frameNavigated" && !(params.frame as { parentId?: string }).parentId)) onPageChange();
      if (method === "Page.windowOpen") popupUrl = String(params.url);
      if (method === "Page.javascriptDialogOpening") {
        void send("Page.handleJavaScriptDialog", { accept: false }).catch(() => {});
      }
      if (method === "Inspector.targetCrashed") onFailure("The Chromium tab crashed.");
    };

    await send("Page.enable");
    await send("Inspector.enable");
    await send("Page.bringToFront");
    await send("Emulation.setDeviceMetricsOverride", { ...VIEWPORT, deviceScaleFactor: 1, mobile: false });
    await cdp.send("Browser.setDownloadBehavior", { behavior: "deny" });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: selectMenuScript, worldName: "browser-kvm" });
    const filter = [{ type: "page" }];
    await cdp.send("Target.setDiscoverTargets", { discover: true, filter });
    await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter });
    await send("Page.startScreencast", { format: "jpeg", quality: 84, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height });
    const navigate = async (url: string) => {
      const destination = new URL(url);
      if (destination.username || destination.password) throw new Error("Enter a URL without embedded credentials.");
      const result = await send<{ errorText?: string; isDownload?: boolean }>("Page.navigate", { url });
      if (result.errorText) throw new Error(result.errorText);
      if (result.isDownload) throw new Error("Downloads are disabled in this browser session.");
    };
    await navigate(startUrl);

    async function history() {
      for (let attempt = 0; ; attempt++) {
        try {
          return await send<{ currentIndex: number; entries: { id: number; url: string; title: string }[] }>("Page.getNavigationHistory");
        } catch (error) {
          // A cross-document navigation can replace the active renderer before the new page commits.
          if (attempt === 10 || !(error instanceof Error) || !error.message.includes("Not attached to an active page")) throw error;
          await delay(50, undefined, { signal });
        }
      }
    }
    async function accessibleNodes() {
      const { nodes } = await send<{
        nodes: { ignored: boolean; role?: { value: string }; name?: { value: string }; backendDOMNodeId?: number }[];
      }>("Accessibility.getFullAXTree");
      return nodes.flatMap(({ ignored, role, name, backendDOMNodeId }) => ignored || !role || backendDOMNodeId === undefined
        ? [] : [{ role: role.value, name: String(name?.value ?? "").trim().slice(0, 180), node: backendDOMNodeId }]);
    }
    /** Center of a control in viewport pixels, or undefined when it is scrolled out of view. */
    async function center(backendNodeId: number) {
      const { quads } = await send<{ quads: number[][] }>("DOM.getContentQuads", { backendNodeId });
      const quad = quads[0];
      if (!quad) return;
      const x = Math.round((quad[0] + quad[2] + quad[4] + quad[6]) / 4);
      const y = Math.round((quad[1] + quad[3] + quad[5] + quad[7]) / 4);
      if (x >= 0 && y >= 0 && x < VIEWPORT.width && y < VIEWPORT.height) return { x, y };
    }
    async function keypress(key: string, code?: string, modifiers = 0) {
      const printable = Array.from(key).length === 1;
      const text = modifiers & 7 ? undefined : printable ? key : key === "Enter" ? "\r" : undefined;
      const letter = /^[a-z]$/i.test(key);
      const digit = /^\d$/.test(key);
      const windowsVirtualKeyCode = virtualKeys[key] ?? (letter || digit ? key.toUpperCase().charCodeAt(0) : 0);
      const params = {
        key, modifiers, windowsVirtualKeyCode,
        code: code ?? (letter ? `Key${key.toUpperCase()}` : digit ? `Digit${key}` : key === " " ? "Space" : key),
      };
      const commands = modifiers & 6 && key.toLowerCase() === "a" ? ["selectAll"] : undefined;
      await send("Input.dispatchKeyEvent", { ...params, type: text ? "keyDown" : "rawKeyDown", text, commands });
      await send("Input.dispatchKeyEvent", { ...params, type: "keyUp" });
    }

    return {
      kind: "chromium",
      format: "mjpeg",
      async input(command, pointer) {
        switch (command.type) {
          case "browser:navigate": return navigate(command.url);
          case "browser:back":
          case "browser:forward": {
            const { currentIndex, entries } = await history();
            const entry = entries[currentIndex + (command.type === "browser:back" ? -1 : 1)];
            if (!entry || entry.url === "about:blank") throw new Error("No page in that direction.");
            await send("Page.navigateToHistoryEntry", { entryId: entry.id });
            break;
          }
          case "browser:reload": await send("Page.reload"); break;
          case "browser:move":
            await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...viewportPoint(command) });
            break;
          case "browser:click": {
            const point = viewportPoint(requirePoint(command));
            const buttons = { left: 1, right: 2, middle: 4 }[command.button];
            for (let clickCount = 1; clickCount <= command.count; clickCount++) {
              const params = { ...point, button: command.button, clickCount };
              await send("Input.dispatchMouseEvent", { ...params, type: "mousePressed", buttons });
              await send("Input.dispatchMouseEvent", { ...params, type: "mouseReleased", buttons: 0 });
            }
            break;
          }
          case "browser:scroll": {
            const { x, y, space, deltaX, deltaY } = command;
            if ((x === undefined) !== (y === undefined)) throw new Error("Provide both scroll coordinates.");
            const point = x !== undefined && y !== undefined ? viewportPoint({ x, y, space }) :
              { x: pointer?.x ?? VIEWPORT.width / 2, y: pointer?.y ?? VIEWPORT.height / 2 };
            await send("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX, deltaY });
            break;
          }
          case "browser:type":
            if (command.text) await send("Input.insertText", { text: command.text });
            if (command.submit) await keypress("Enter");
            break;
          case "browser:key": await keypress(command.key, command.code, command.modifiers); break;
        }
      },
      async page() {
        const { currentIndex, entries } = await history();
        return {
          url: entries[currentIndex]?.url ?? startUrl, title: entries[currentIndex]?.title ?? "",
          canGoBack: Boolean(entries[currentIndex - 1] && entries[currentIndex - 1].url !== "about:blank"),
          canGoForward: currentIndex < entries.length - 1,
        };
      },
      async landmarks() {
        const nodes = (await accessibleNodes()).filter(({ role }) => accessibleRoles.has(role)).slice(0, 40);
        return Promise.all(nodes.map(async ({ role, name, node }) => ({
          role, name, ...(controlRoles.has(role) ? await center(node).catch(() => undefined) : undefined),
        })));
      },
      async text() {
        const { result } = await send<{ result: { value?: string } }>("Runtime.evaluate", {
          expression: "document.body?.innerText.slice(0, 4000) ?? ''", returnByValue: true,
        });
        return result.value ?? "";
      },
      async settle() {
        const deadline = Date.now() + 4_000;
        do {
          await delay(200, undefined, { signal });
          const state = await send<{ result: { value?: string } }>("Runtime.evaluate", { expression: "document.readyState" })
            .catch(() => undefined);
          if (state?.result.value === "complete") return;
        } while (Date.now() < deadline);
      },
      async locate(name, textOnly) {
        const nodes = await accessibleNodes();
        for (const { role, name: label, node } of matchControls(nodes, name, textOnly)) {
          try {
            await send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node });
            const point = await center(node);
            if (point) return { role, name: label, ...point };
          } catch {
            // Hidden controls have no box. Try the next match.
          }
        }
        throw missingControl(nodes, name, textOnly);
      },
      async focusedField() {
        const { result } = await send<{ result: { value?: Field | null } }>("Runtime.evaluate", { expression: focusedFieldScript, returnByValue: true });
        return result.value ?? undefined;
      },
      close,
    };
  } catch (error) {
    await close();
    if (signal.aborted) throw error;
    throw new Error(`${(error as Error).message}${stderr.trim() ? ` (${stderr.trim()})` : ""}`, { cause: error });
  }
}
