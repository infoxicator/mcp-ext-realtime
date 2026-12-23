/**
 * Runs in the frames where ChatGPT shows MCP Apps (`*.oaiusercontent.com`), before the App does.
 *
 * ChatGPT puts at least one frame of its own between the page and the App. So the App's messages to its host
 * do not reach the page, and the page cannot find the App. This passes the `realtime` messages between them. It also
 * gives the live state to ChatGPT the way the App itself would, with `ui/update-model-context`.
 *
 * It opens no connection. The page shows a source here only after the user agreed.
 */
(() => {
  if (window === window.top || window.__MCP_CHANNELS_FRAME_HOOK_INSTALLED__) return;
  window.__MCP_CHANNELS_FRAME_HOOK_INSTALLED__ = true;

  const REALTIME = "io.modelcontextprotocol/realtime";
  /** Differs per frame: ChatGPT's own frame passes on the answers for the App's frame, and must still get them. */
  const REQUEST_PREFIX = `mcp-channels-${crypto.randomUUID()}-`;
  const REQUEST_TIMEOUT_MS = 8000;

  const toPage = (message) => window.top.postMessage({ __mcpRealtime: true, ...message }, "*");

  /** The source that the App's tool result refers to. */
  let reference = null;
  /** Whether this frame's App talks `realtime`. Other Apps, and ChatGPT's own frames that pass on a result, stay silent. */
  let usesRealtime = false;
  let acceptsPictures = false;

  function announce() {
    toPage({ type: "realtime/ready", sourceId: reference?.sourceId ?? null, params: reference?.params ?? null, acceptsPictures });
  }

  function referenceIn(result) {
    const found = result?._meta?.[REALTIME] ?? result?.[REALTIME] ?? result?._meta?._meta?.[REALTIME];
    return typeof found?.sourceId === "string" ? { sourceId: found.sourceId, params: found.params ?? null } : null;
  }

  function noteReference(result) {
    const found = referenceIn(result);
    if (!found || JSON.stringify(found) === JSON.stringify(reference)) return;
    reference = found;
    if (usesRealtime) announce();
  }

  // ChatGPT also gives the result's `_meta` to the App this way.
  const noteGlobals = () => noteReference(window.openai?.toolResponseMetadata);

  // MCP Apps requests to ChatGPT, next to the App's own
  let nextId = 1;
  const pending = new Map();
  function request(method, params) {
    const id = `${REQUEST_PREFIX}${nextId++}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish({ error: { message: "ChatGPT did not answer." } }), REQUEST_TIMEOUT_MS);
      const finish = (answer) => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(answer.error || answer.result?.isError ? { ok: false, error: answer.error?.message ?? "ChatGPT refused it." } : { ok: true });
      };
      pending.set(id, finish);
      window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
    });
  }

  async function fromPage(message) {
    if (message.type === "realtime/context") {
      const answer = await request("ui/update-model-context", { content: message.content });
      toPage({ type: "realtime/context-result", ...answer });
    } else if (message.type === "realtime/turn") {
      const answer = await request("ui/message", { role: "user", content: [{ type: "text", text: message.text }] });
      toPage({ type: "realtime/turn-result", ...answer });
    } else if (message.type === "realtime/fullscreen") {
      if (window.openai?.requestDisplayMode) await window.openai.requestDisplayMode({ mode: "fullscreen" });
      else await request("ui/request-display-mode", { mode: "fullscreen" });
    }
  }

  const FROM_PAGE = new Set(["realtime/context", "realtime/turn", "realtime/fullscreen"]);

  function onMessage(event) {
    const { data, source } = event;
    if (!data || typeof data !== "object") return;

    if (data.__mcpRealtime === true) {
      if (source === window.top && FROM_PAGE.has(data.type)) {
        event.stopImmediatePropagation();
        void fromPage(data).catch(() => {});
      } else if (source === window.parent && data.type === "realtime/announce") {
        event.stopImmediatePropagation();
        noteGlobals();
        usesRealtime = true;
        announce();
      } else if (source && source !== window.top && source !== window.parent && source !== window) {
        // From an App in a frame below this one. ChatGPT's own code does not need to see it.
        event.stopImmediatePropagation();
        // The page has to know the App's window, so the App's frame introduces itself.
        if (data.type === "realtime/ready") source.postMessage({ __mcpRealtime: true, type: "realtime/announce" }, "*");
        else toPage(data);
      }
      return;
    }

    if (data.jsonrpc !== "2.0" || source !== window.parent) return;
    if (typeof data.id === "string" && data.id.startsWith(REQUEST_PREFIX)) {
      event.stopImmediatePropagation();
      pending.get(data.id)?.(data);
    } else if (data.method === "ui/notifications/tool-result") {
      noteReference(data.params);
    } else if (data.result?.hostCapabilities) {
      acceptsPictures = Boolean(data.result.hostCapabilities.updateModelContext?.image);
      if (usesRealtime) announce();
    }
  }

  function listen() {
    window.addEventListener("message", onMessage, true);
    window.addEventListener("openai:set_globals", noteGlobals);
  }
  listen();

  // A host can write the App into an empty frame. That removes every listener, so add them again before the App runs.
  const { open, write } = Document.prototype;
  Document.prototype.open = function (...args) {
    const result = open.apply(this, args);
    if (this === document) listen();
    return result;
  };
  Document.prototype.write = function (...args) {
    // This opens the document by itself then, and runs the App before it returns.
    if (this === document && document.readyState === "complete") document.open();
    return write.apply(this, args);
  };
})();
