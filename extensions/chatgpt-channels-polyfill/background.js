/**
 * Manifest V3 Service Worker for MCP Channels Polyfill.
 *
 * Executes all stateless Streamable HTTP MCP JSON-RPC calls (`initialize`,
 * `notifications/initialized`, `realtime/list`, `realtime/open`, `realtime/close`) and holds the
 * WebSocket connections, from the extension origin. So `chatgpt.com` CSP (`connect-src`) and PNA/CORS
 * restrictions never block local (`http://localhost:3120/mcp`) or remote HTTPS MCP servers.
 */

import {
  closeMcpChannel,
  discoverMcpChannels,
  listComputerApps,
  normalizeMcpServerUrl,
  openMcpChannel,
} from "./mcp-http.js";

const DEFAULT_SETTINGS = {
  serverUrl: "http://localhost:3120/mcp",
  selectedChannelId: null,
  attachWhileTyping: false,
  /** The server that may send messages in the user's name, so that Voice speaks first. */
  speaksFirst: "",
  hudVisible: true,
  autoAttachOnIframeSignal: false,
  followSeconds: null,
};

/** The default of version 0.1, for the ISS demo alone. */
const OLD_DEFAULT_URL = "http://localhost:3114/mcp";

async function getSettings() {
  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  return { ...DEFAULT_SETTINGS, ...stored };
}

async function saveSettings(patch) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  await chrome.storage.local.set(next);
  return next;
}

chrome.runtime.onInstalled.addListener(({ previousVersion }) => {
  void getSettings().then((settings) => chrome.storage.local.set({
    ...settings,
    ...(previousVersion === "0.1.0" && settings.serverUrl === OLD_DEFAULT_URL && { serverUrl: DEFAULT_SETTINGS.serverUrl }),
  }));
});

// ===========================================================================
// WebSocket sources. chatgpt.com's CSP blocks them in the page, and here the ticket stays out of the page.
// ===========================================================================

const WEBSOCKET_PROTOCOL = "mcp.realtime.v1";
/** Chrome stops a service worker after 30 seconds without events, and its sockets with it. */
const KEEP_ALIVE_MS = 20_000;

/** Ports carry JSON, so bytes travel as text. */
function toBase64(bytes) {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}
const fromBase64 = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "mcp-realtime-socket") return;
  let socket;
  let gone = false;
  const keepAlive = setInterval(() => void chrome.runtime.getPlatformInfo(), KEEP_ALIVE_MS);
  const post = (message) => { if (!gone) port.postMessage(message); };

  async function open({ serverUrl, channelId, params }) {
    const url = normalizeMcpServerUrl(serverUrl);
    const opened = await openMcpChannel(url, { channelId, params });
    if (gone) return void closeMcpChannel(url, opened.connectionId).catch(() => {});
    socket = new WebSocket(opened.url, [WEBSOCKET_PROTOCOL, `ticket.${opened.ticket}`]);
    socket.binaryType = "arraybuffer";
    socket.onopen = () => post({ type: "opened", connectionId: opened.connectionId });
    socket.onmessage = ({ data }) => post(typeof data === "string"
      ? { type: "text", text: data } : { type: "binary", base64: toBase64(new Uint8Array(data)) });
    socket.onclose = () => post({ type: "closed" });
  }

  port.onMessage.addListener((message) => {
    if (message.type === "open") {
      void open(message).catch((error) => post({ type: "failed", error: error instanceof Error ? error.message : String(error) }));
    } else if (socket?.readyState === WebSocket.OPEN) {
      if (message.type === "text") socket.send(message.text);
      else if (message.type === "binary") socket.send(fromBase64(message.base64));
    }
  });
  port.onDisconnect.addListener(() => {
    gone = true;
    clearInterval(keepAlive);
    socket?.close(1000);
  });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== "object" || typeof message.type !== "string") {
    return false;
  }

  const handle = async () => {
    switch (message.type) {
      case "MCP_GET_SETTINGS": {
        const settings = await getSettings();
        return { ok: true, settings };
      }

      case "MCP_SAVE_SETTINGS": {
        const settings = await saveSettings(message.patch ?? {});
        return { ok: true, settings };
      }

      case "MCP_DISCOVER_CHANNELS": {
        const serverUrl = normalizeMcpServerUrl(message.serverUrl);
        await saveSettings({ serverUrl });
        const discovery = await discoverMcpChannels(serverUrl);
        return { ok: true, discovery };
      }

      case "MCP_LIST_COMPUTER_APPS":
        return { ok: true, apps: await listComputerApps(normalizeMcpServerUrl(message.serverUrl)) };

      case "MCP_OPEN_WEBRTC": {
        const serverUrl = normalizeMcpServerUrl(message.serverUrl);
        const opened = await openMcpChannel(serverUrl, {
          channelId: message.channelId,
          offerSdp: message.offerSdp,
          params: message.params ?? {},
        });
        return { ok: true, opened };
      }

      case "MCP_CLOSE_CHANNEL": {
        const serverUrl = normalizeMcpServerUrl(message.serverUrl);
        const closed = await closeMcpChannel(serverUrl, message.sessionId);
        return { ok: true, closed };
      }

      default:
        return { ok: false, error: `Unknown background message type: ${message.type}` };
    }
  };

  handle()
    .then((result) => sendResponse(result))
    .catch((err) => {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    });

  return true; // keep sendResponse channel open for async reply
});
