/**
 * Stateless Streamable HTTP MCP client for `io.modelcontextprotocol/realtime`.
 *
 * Compatible with official `@modelcontextprotocol/node` `NodeStreamableHTTPServerTransport`
 * (both stateless and session-header modes, and both `application/json` and `text/event-stream`
 * responses).
 */

export const REALTIME_EXTENSION_ID = "io.modelcontextprotocol/realtime";
export const MCP_PROTOCOL_VERSION = "2025-11-25";

export const CLIENT_INFO = {
  name: "chatgpt-channels-polyfill",
  version: "0.2.0",
};

export const CLIENT_CAPABILITIES = {
  extensions: {
    [REALTIME_EXTENSION_ID]: {},
  },
};

let nextJsonRpcId = 1;

function nextId() {
  const id = nextJsonRpcId;
  nextJsonRpcId += 1;
  return id;
}

/**
 * Parse a Server-Sent Events (text/event-stream) body into JSON-RPC message objects.
 *
 * @param {string} raw
 * @returns {Array<Record<string, unknown>>}
 */
export function parseSseJsonRpcMessages(raw) {
  const messages = [];
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const blocks = normalized.split("\n\n");

  for (const block of blocks) {
    if (!block.trim()) continue;
    const dataLines = [];
    for (const line of block.split("\n")) {
      if (line.startsWith(":")) continue; // SSE comment
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).replace(/^ /, ""));
      }
    }
    if (dataLines.length === 0) continue;
    const dataText = dataLines.join("\n").trim();
    if (!dataText || dataText === "[DONE]") continue;
    try {
      const parsed = JSON.parse(dataText);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === "object") messages.push(item);
        }
      } else if (parsed && typeof parsed === "object") {
        messages.push(parsed);
      }
    } catch {
      // Ignore non-JSON SSE events
    }
  }

  return messages;
}

/**
 * Normalize and validate a user-entered MCP HTTP endpoint URL.
 *
 * @param {string} input
 * @returns {string}
 */
export function normalizeMcpServerUrl(input) {
  const trimmed = String(input ?? "").trim();
  if (!trimmed) {
    throw new Error("MCP server URL is required.");
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid MCP server URL: ${trimmed}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported protocol "${parsed.protocol}" — use http:// or https://.`);
  }
  return parsed.toString();
}

/**
 * Perform a single Streamable HTTP JSON-RPC POST against an MCP server.
 *
 * @param {string} serverUrl
 * @param {Record<string, unknown>} payload
 * @param {{ sessionId?: string | null, protocolVersion?: string | null, timeoutMs?: number, fetchImpl?: typeof fetch }} [options]
 */
export async function postMcpJsonRpc(serverUrl, payload, options = {}) {
  const url = normalizeMcpServerUrl(serverUrl);
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 15000;
  const isNotification = payload.id === undefined;

  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (options.sessionId) {
    headers["Mcp-Session-Id"] = options.sessionId;
  }
  if (options.protocolVersion) {
    headers["MCP-Protocol-Version"] = options.protocolVersion;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error(`MCP request timed out after ${timeoutMs}ms (${url})`);
    }
    throw new Error(`Could not reach MCP server at ${url}: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    clearTimeout(timer);
  }

  const responseSessionId = response.headers.get("mcp-session-id") ?? options.sessionId ?? null;
  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();

  if (response.status === 202 || response.status === 204) {
    return { result: null, sessionId: responseSessionId };
  }

  const rawText = await response.text();

  if (!response.ok) {
    let detail = rawText.slice(0, 300).trim();
    try {
      const errJson = JSON.parse(rawText);
      if (errJson?.error?.message) {
        detail = `${errJson.error.message} (code ${errJson.error.code ?? response.status})`;
      }
    } catch {
      // keep raw snippet
    }
    throw new Error(`MCP HTTP ${response.status} from ${url}: ${detail || response.statusText}`);
  }

  if (isNotification) {
    return { result: null, sessionId: responseSessionId };
  }

  if (!rawText.trim()) {
    throw new Error(`Empty response body for JSON-RPC method "${String(payload.method)}"`);
  }

  let messages = [];
  if (contentType.includes("text/event-stream")) {
    messages = parseSseJsonRpcMessages(rawText);
  } else {
    try {
      const parsed = JSON.parse(rawText);
      messages = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      // Fallback: some proxies strip content-type on SSE responses
      messages = parseSseJsonRpcMessages(rawText);
    }
  }

  const matched =
    messages.find((m) => m && m.id === payload.id) ??
    messages.find((m) => m && ("result" in m || "error" in m));

  if (!matched) {
    throw new Error(
      `No JSON-RPC response matched id=${String(payload.id)} for "${String(payload.method)}"`,
    );
  }

  if (matched.error) {
    const code = matched.error.code ?? -32000;
    const msg = matched.error.message ?? "Unknown MCP JSON-RPC error";
    throw new Error(`MCP error (${code}) on ${String(payload.method)}: ${msg}`);
  }

  return {
    result: matched.result,
    sessionId: responseSessionId,
  };
}

/**
 * Run MCP `initialize` + `notifications/initialized` handshake against a Streamable HTTP server.
 *
 * @param {string} serverUrl
 * @param {{ timeoutMs?: number, fetchImpl?: typeof fetch }} [options]
 */
export async function initializeMcpSession(serverUrl, options = {}) {
  const initRes = await postMcpJsonRpc(
    serverUrl,
    {
      jsonrpc: "2.0",
      id: nextId(),
      method: "initialize",
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: CLIENT_CAPABILITIES,
        clientInfo: CLIENT_INFO,
      },
    },
    options,
  );

  const negotiatedVersion = initRes.result?.protocolVersion ?? MCP_PROTOCOL_VERSION;
  const sessionId = initRes.sessionId ?? null;

  // Send notifications/initialized (best-effort; stateless servers accept 202/200)
  try {
    await postMcpJsonRpc(
      serverUrl,
      {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      },
      {
        ...options,
        sessionId,
        protocolVersion: negotiatedVersion,
      },
    );
  } catch {
    // Some stateless servers ignore or close immediately on notifications
  }

  const extensions = initRes.result?.capabilities?.extensions ?? {};
  const channelsExtension = extensions[REALTIME_EXTENSION_ID] ?? null;

  return {
    protocolVersion: negotiatedVersion,
    sessionId,
    serverInfo: initRes.result?.serverInfo ?? null,
    capabilities: initRes.result?.capabilities ?? {},
    channelsExtension,
  };
}

/**
 * Discover channels advertised by an MCP server via `initialize` -> `realtime/list`.
 *
 * @param {string} serverUrl
 * @param {{ timeoutMs?: number, fetchImpl?: typeof fetch }} [options]
 */
export async function discoverMcpChannels(serverUrl, options = {}) {
  const init = await initializeMcpSession(serverUrl, options);

  const listRes = await postMcpJsonRpc(
    serverUrl,
    {
      jsonrpc: "2.0",
      id: nextId(),
      method: "realtime/list",
      params: {},
    },
    {
      ...options,
      sessionId: init.sessionId,
      protocolVersion: init.protocolVersion,
    },
  );

  const channels = Array.isArray(listRes.result?.sources) ? listRes.result.sources : [];

  return {
    serverUrl: normalizeMcpServerUrl(serverUrl),
    protocolVersion: init.protocolVersion,
    serverInfo: init.serverInfo,
    channelsExtension: init.channelsExtension,
    channels,
  };
}

/**
 * Open a source via stateless MCP `realtime/open`: with an SDP offer for `webrtc`, and without one for `websocket`.
 *
 * @param {string} serverUrl
 * @param {{ channelId: string, offerSdp?: string, params?: Record<string, unknown> }} openParams
 * @param {{ timeoutMs?: number, fetchImpl?: typeof fetch }} [options]
 */
export async function openMcpChannel(serverUrl, openParams, options = {}) {
  const init = await initializeMcpSession(serverUrl, options);
  const profile = openParams.offerSdp ? "webrtc" : "websocket";

  const { result } = await postMcpJsonRpc(
    serverUrl,
    {
      jsonrpc: "2.0",
      id: nextId(),
      method: "realtime/open",
      params: {
        sourceId: openParams.channelId,
        profile,
        params: openParams.params ?? {},
        ...(openParams.offerSdp && { offer: openParams.offerSdp }),
      },
    },
    {
      ...options,
      sessionId: init.sessionId,
      protocolVersion: init.protocolVersion,
    },
  );

  const complete = profile === "webrtc" ? result?.answer : result?.url && result?.ticket;
  if (result?.profile !== profile || typeof complete !== "string") {
    throw new Error(`The MCP server did not return a valid ${profile} answer to realtime/open.`);
  }
  return result;
}

/**
 * The apps that the Computer Ears server can hear.
 *
 * @param {string} serverUrl
 * @param {{ timeoutMs?: number, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<Array<{ name: string, playing: boolean, browser?: boolean }>>}
 */
export async function listComputerApps(serverUrl, options = {}) {
  const init = await initializeMcpSession(serverUrl, options);
  const { result } = await postMcpJsonRpc(
    serverUrl,
    { jsonrpc: "2.0", id: nextId(), method: "tools/call", params: { name: "list_apps", arguments: {} } },
    // The first call compiles a small program.
    { timeoutMs: 120_000, ...options, sessionId: init.sessionId, protocolVersion: init.protocolVersion },
  );
  if (result?.isError) throw new Error(result.content?.[0]?.text ?? "The apps could not be listed.");
  return result?.structuredContent?.apps ?? [];
}

/**
 * Close an open MCP channel session via stateless MCP `realtime/close`.
 *
 * @param {string} serverUrl
 * @param {string} channelSessionId
 * @param {{ timeoutMs?: number, fetchImpl?: typeof fetch }} [options]
 */
export async function closeMcpChannel(serverUrl, channelSessionId, options = {}) {
  const init = await initializeMcpSession(serverUrl, options);

  const closeRes = await postMcpJsonRpc(
    serverUrl,
    {
      jsonrpc: "2.0",
      id: nextId(),
      method: "realtime/close",
      params: {
        connectionId: channelSessionId,
      },
    },
    {
      ...options,
      sessionId: init.sessionId,
      protocolVersion: init.protocolVersion,
    },
  );

  return closeRes.result ?? {};
}
