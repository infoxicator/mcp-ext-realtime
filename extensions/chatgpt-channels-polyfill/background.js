/**
 * Manifest V3 Service Worker for MCP Channels Polyfill.
 *
 * Executes all stateless Streamable HTTP MCP JSON-RPC calls (`initialize`,
 * `notifications/initialized`, `realtime/list`, `realtime/open`, `realtime/close`)
 * from the extension origin so `chatgpt.com` CSP (`connect-src`) and PNA/CORS
 * restrictions never block local (`http://localhost:3101/mcp`) or remote HTTPS MCP servers.
 */

import {
  closeMcpChannel,
  discoverMcpChannels,
  normalizeMcpServerUrl,
  openMcpWebRTCChannel,
} from "./mcp-http.js";

const DEFAULT_SETTINGS = {
  serverUrl: "http://localhost:3114/mcp",
  selectedChannelId: null,
  attachWhileTyping: false,
  /** The server that may send messages in the user's name, so that Voice speaks first. */
  speaksFirst: "",
  hudVisible: true,
  autoAttachOnIframeSignal: false,
};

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

chrome.runtime.onInstalled.addListener(() => {
  void getSettings().then((settings) => chrome.storage.local.set(settings));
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

      case "MCP_OPEN_WEBRTC": {
        const serverUrl = normalizeMcpServerUrl(message.serverUrl);
        const opened = await openMcpWebRTCChannel(serverUrl, {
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
