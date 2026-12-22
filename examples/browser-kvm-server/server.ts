import { readFile } from "node:fs/promises";
import { RealtimeRegistry, withRealtimeReference } from "@mcp-realtime/ext-realtime/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer, type AuthInfo, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { APP_URI, browserUrlSchema, SOURCE_ID } from "./src/protocol.js";
import { BrowserSession, type Outcome, type Viewer } from "./src/session.js";
import { createViewer } from "./src/viewer.js";

export const name = "browser-kvm-server";
const appHtml = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);

const toolKeys = ["Enter", "Tab", "Escape", "Backspace", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End"] as const;
const target = z.string().min(1).max(180).describe("Visible name of the control, such as \"Name\" or \"Reserve room\".");

/**
 * Each caller has one browser, shared by the model's tools and everyone who opens the source with the same
 * account. It closes after `idleMs` with nobody watching and no tool calls.
 */
export function createBrowserServer({ startUrl, idleMs }: { startUrl: () => string; idleMs: number }) {
  const registry = new RealtimeRegistry();
  const browsers = new Map<string, BrowserSession>();
  const viewers = new Map<string, { viewer: Viewer; leave?: () => void }>();

  const reaper = setInterval(() => {
    for (const browser of browsers.values()) if (browser.idleFor > idleMs) void browser.stop();
  }, Math.min(idleMs, 5_000));
  reaper.unref();

  const changed = () => registry.stateChanged(SOURCE_ID);

  function openBrowser(caller: string) {
    const existing = browsers.get(caller);
    if (existing) return existing;
    const browser = new BrowserSession(startUrl(), changed, () => {
      if (browsers.get(caller) === browser) browsers.delete(caller);
      changed();
    });
    browsers.set(caller, browser);
    changed();
    return browser;
  }

  registry.registerSource({
    id: SOURCE_ID,
    title: "Shared remote browser",
    description: "A browser that a person and a model use together. The person can take over, for example to sign in, and hand it back.",
    profiles: ["webrtc"],
    media: [{ kind: "video", direction: "server-to-host" }],
    data: ["observations", "app"],
    stateResource: "browser-kvm://state",
  }, {
    describeState: ({ caller }) => [{ type: "text", text: browsers.get(caller)?.describe() ?? "No browser is open." }],
    onPeer(connection, peer) {
      viewers.set(connection.connectionId, { viewer: createViewer(connection, peer) });
    },
    onConnect({ connectionId, caller }) {
      const entry = viewers.get(connectionId);
      if (entry) entry.leave = openBrowser(caller).addViewer(entry.viewer);
    },
    onApp({ connectionId, caller }, payload) {
      const entry = viewers.get(connectionId);
      return entry && browsers.get(caller)?.receive(entry.viewer, payload);
    },
    onClose({ connectionId }) {
      viewers.get(connectionId)?.leave?.();
      viewers.delete(connectionId);
    },
  });

  function createServer() {
    const server = new McpServer({ name, version: "0.1.0" }, { extensions: [registry.createServerExtension()] });
    type Context = { http?: { authInfo?: AuthInfo } };
    const reply = ({ ok, text }: Outcome): CallToolResult => ({ isError: !ok, content: [{ type: "text", text }] });
    /** Runs a tool on the caller's browser, if it is open. */
    const withBrowser = async (ctx: Context, run: (browser: BrowserSession) => Promise<Outcome>) => {
      const browser = browsers.get(registry.callerId(ctx.http?.authInfo));
      return reply(browser ? await run(browser) : { ok: false, text: "No browser is open. Call open_browser_kvm first." });
    };

    registerAppTool(server, "open_browser_kvm", {
      title: "Open shared browser",
      description: "Open the browser that you share with the user, or return to it if it is open. Act with the browser_* tools.",
      inputSchema: z.object({}),
      _meta: { ui: { resourceUri: APP_URI } },
    }, async (_args, ctx) => withRealtimeReference<CallToolResult>(
      reply({ ok: true, text: await openBrowser(registry.callerId(ctx.http?.authInfo)).inspect() }), { sourceId: SOURCE_ID },
    ));

    server.registerTool("browser_get_state", {
      title: "Read the browser",
      description: "Read the open page, who has control, and what the user did recently. Text the user typed is hidden. "
        + "While the user has control, only the page's name and address are given.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    }, async (_args, ctx) => withBrowser(ctx, async (browser) => ({ ok: true, text: await browser.inspect() })));

    server.registerTool("browser_navigate", {
      title: "Open a page",
      description: "Open an HTTP or HTTPS address in the browser.",
      inputSchema: z.object({ url: browserUrlSchema }),
    }, async ({ url }, ctx) => withBrowser(ctx, (browser) => browser.act({ type: "browser:navigate", url }, "The page opened.")));

    server.registerTool("browser_history", {
      title: "Go back, forward or reload",
      description: "Go back or forward one page, or reload this one.",
      inputSchema: z.object({ action: z.enum(["back", "forward", "reload"]) }),
    }, async ({ action }, ctx) => withBrowser(ctx, (browser) => browser.act({ type: `browser:${action}` }, "Done.")));

    server.registerTool("browser_click", {
      title: "Click",
      description: "Click a control by its visible name, or a point from browser_get_state. The result says what the page shows afterwards.",
      inputSchema: z.object({
        target: target.optional(), x: z.number().min(0).optional(), y: z.number().min(0).optional(),
      }).refine(({ target, x, y }) => target !== undefined || x !== undefined && y !== undefined, "Give a target, or both x and y."),
    }, async ({ target, x, y }, ctx) => withBrowser(ctx, (browser) => target === undefined
      ? browser.act({ type: "browser:click", x, y, space: "viewport" }, `Clicked at ${x}, ${y}.`)
      : browser.act({ type: "browser:click", target }, `Clicked “${target}”.`)));

    server.registerTool("browser_type", {
      title: "Type in a field",
      description: "Replace what is in a text field, and check that the field took it. Refuses password fields: use browser_ask_user for those.",
      inputSchema: z.object({ target, text: z.string().max(4096), submit: z.boolean().default(false).describe("Press Enter afterwards.") }),
    }, async ({ target, text, submit }, ctx) => withBrowser(ctx, (browser) =>
      browser.act({ type: "browser:type", target, text, submit }, `“${target}” now has your text${submit ? ", and Enter was pressed" : ""}.`)));

    server.registerTool("browser_press_key", {
      title: "Press a key",
      description: "Press one navigation or editing key.",
      inputSchema: z.object({ key: z.enum(toolKeys) }),
    }, async ({ key }, ctx) => withBrowser(ctx, (browser) => browser.act({ type: "browser:key", key }, `Pressed ${key}.`)));

    server.registerTool("browser_scroll", {
      title: "Scroll",
      description: "Scroll the page up or down by most of a screen.",
      inputSchema: z.object({ direction: z.enum(["up", "down"]) }),
    }, async ({ direction }, ctx) => withBrowser(ctx, (browser) =>
      browser.act({ type: "browser:scroll", deltaY: direction === "down" ? 480 : -480 }, `Scrolled ${direction}.`)));

    server.registerTool("browser_ask_user", {
      title: "Hand the browser to the user",
      description: "Give the user control and tell them what you need, for example to sign in. You cannot act until they hand it back.",
      inputSchema: z.object({ reason: z.string().trim().min(1).max(200) }),
    }, async ({ reason }, ctx) => withBrowser(ctx, (browser) => browser.askUser(reason)));

    server.registerTool("browser_close", {
      title: "Close the browser",
      description: "Close the shared browser and forget its pages and sign-ins.",
      inputSchema: z.object({}),
    }, async (_args, ctx) => withBrowser(ctx, async (browser) => {
      await browser.stop();
      return { ok: true, text: "The browser is closed." };
    }));

    registerAppResource(server, "Shared remote browser", APP_URI, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
      contents: [{
        uri: APP_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(appHtml, "utf8"),
        _meta: { ui: { csp: { connectDomains: [] } } },
      }],
    }));
    return server;
  }

  return {
    registry, createServer,
    async close() {
      clearInterval(reaper);
      await Promise.all([...browsers.values()].map((browser) => browser.stop()));
    },
  };
}
