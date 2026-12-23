/**
 * Popup controller for MCP Channels Polyfill.
 *
 * Talks to:
 *  - background.js for settings persistence & standalone MCP discovery
 *  - active https://chatgpt.com/* tab (content-bridge.js) to attach and pause sources,
 *    RTCRtpSender hook telemetry, commands, and live preview frames
 */

const $ = (id) => document.getElementById(id);

const els = {
  statusDot: $("status-dot"),
  connPill: $("conn-pill"),
  notChatgptBanner: $("not-chatgpt-banner"),
  hookBadge: $("hook-badge"),
  hookDot: $("hook-dot"),
  hookText: $("hook-text"),
  iframeSignal: $("iframe-signal"),
  iframeSignalText: $("iframe-signal-text"),
  btnSignalAttach: $("btn-signal-attach"),
  btnPause: $("btn-pause"),
  btnState: $("btn-state"),
  errorBanner: $("error-banner"),
  serverUrl: $("server-url"),
  serverMeta: $("server-meta"),
  btnDiscover: $("btn-discover"),
  channelSelect: $("channel-select"),
  cameraControls: $("camera-controls"),
  btnPicture: $("btn-picture"),
  btnSheet: $("btn-sheet"),
  toggleTyping: $("toggle-typing"),
  btnAttach: $("btn-attach"),
  btnDisconnect: $("btn-disconnect"),
  livePanel: $("live-panel"),
  previewImg: $("preview-img"),
  previewPlaceholder: $("preview-placeholder"),
  previewBadge: $("preview-badge"),
  anomalyBanner: $("anomaly-banner"),
  hudCamera: $("hud-camera"),
  hudPtz: $("hud-ptz"),
  hudSpotlight: $("hud-spotlight"),
  hudAnomaly: $("hud-anomaly"),
  btnSpotlight: $("btn-spotlight"),
  flagInput: $("flag-input"),
  btnFlag: $("btn-flag"),
  toggleHud: $("toggle-hud"),
  toggleAutoIframe: $("toggle-auto-iframe"),
};

let activeTabId = null;
let isChatgptTab = false;
let localError = null;
let localBusy = false;

let bridgeState = {
  settings: {
    serverUrl: "http://localhost:3120/mcp",
    selectedChannelId: null,
    attachWhileTyping: false,
    /** The server that may send messages in the user's name, so that Voice speaks first. */
    speaksFirst: "",
    hudVisible: true,
    autoAttachOnIframeSignal: false,
  },
  discoveredServerInfo: null,
  discoveredChannels: [],
  pageState: {
    attached: false,
    connectionState: "idle",
    error: null,
    sceneState: null,
    videoReady: false,
    hook: {
      trackedPeerCount: 0,
      trackedVideoSenderCount: 0,
      activeSwappedSenderCount: 0,
      hookStatus: "idle",
    },
  },
  latestPreviewFrame: null,
  pendingIframeSignal: null,
  busyAction: null,
  lastActionError: null,
};

function sendBg(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (res) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!res || res.ok === false) {
        reject(new Error(res?.error || "Background request failed"));
        return;
      }
      resolve(res);
    });
  });
}

function sendTab(message) {
  return new Promise((resolve, reject) => {
    if (!activeTabId) {
      reject(new Error("No active chatgpt.com tab found."));
      return;
    }
    chrome.tabs.sendMessage(activeTabId, message, (res) => {
      if (chrome.runtime.lastError) {
        reject(
          new Error(
            "ChatGPT tab bridge not ready yet — refresh https://chatgpt.com after loading the extension.",
          ),
        );
        return;
      }
      if (!res || res.ok === false) {
        reject(new Error(res?.error || "Tab request failed"));
        return;
      }
      resolve(res);
    });
  });
}

/**
 * Request optional host permission for non-localhost user-entered MCP server URLs.
 */
async function ensureOriginPermission(urlString) {
  let parsed;
  try {
    parsed = new URL(urlString.trim());
  } catch {
    return;
  }
  const host = parsed.hostname;
  if (host === "localhost" || host === "127.0.0.1") return;
  const originPattern = `${parsed.origin}/*`;
  try {
    const already = await chrome.permissions.contains({ origins: [originPattern] });
    if (!already) {
      await chrome.permissions.request({ origins: [originPattern] });
    }
  } catch {
    // Continue even if user declines or origin is wildcard-covered
  }
}

function render() {
  const { settings, discoveredServerInfo, discoveredChannels, pageState, pendingIframeSignal } =
    bridgeState;
  const hook = pageState?.hook ?? {};
  const busy = localBusy || Boolean(bridgeState.busyAction);

  els.notChatgptBanner.classList.toggle("hidden", isChatgptTab);

  // Connection pill
  const conn = pageState?.connectionState || "idle";
  els.connPill.textContent = conn;
  els.connPill.className = `conn-pill ${conn}`;

  // Hook status badge
  let badgeClass = "";
  let badgeText = "Attach a feed, and then start Voice";

  if (!isChatgptTab) {
    badgeClass = "";
    badgeText = "Open chatgpt.com to attach a feed";
  } else if (pageState?.connectionState === "error") {
    badgeClass = "error";
    badgeText = pageState.error || "Connection error";
  } else if (pageState?.attached && pageState.connectionState === "closed") {
    badgeClass = "error";
    badgeText = "The source ended or cannot be reached. Disconnect, and attach it again";
  } else if (pageState?.attached && pageState.paused) {
    badgeClass = "waiting";
    badgeText = "Paused. ChatGPT gets nothing from here, but it can still use the demo's tools";
  } else if (pageState?.attached && pageState.videoOffer === "refused") {
    badgeClass = "error";
    badgeText = "This Voice session takes no video. Add pictures or the live state to your messages instead";
  } else if (pageState?.attached && pageState.videoOffer === "accepted") {
    badgeClass = pageState.videoReceived ? "active" : "waiting";
    badgeText = `Sending live video or state to ChatGPT Voice: ${pageState.videoFramesSent} frames${pageState.videoReceived ? ", and it receives them" : ""}`;
  } else if (hook.activeSwappedSenderCount > 0) {
    badgeClass = "active";
    badgeText = "Connecting the video to ChatGPT";
  } else if (pageState?.attached) {
    badgeClass = "waiting";
    badgeText = "Attached. Now start Voice in ChatGPT, or add it to a message";
  } else if (hook.trackedVideoSenderCount > 0) {
    badgeClass = "";
    badgeText = "Voice is on. Attach a feed to show it";
  }

  els.statusDot.className = `dot ${badgeClass}`;
  els.hookDot.className = `dot ${badgeClass}`;
  els.hookBadge.className = `hook-badge ${badgeClass}`;
  els.hookText.textContent = badgeText;

  // Iframe signal banner
  if (pendingIframeSignal && isChatgptTab) {
    els.iframeSignal.classList.remove("hidden");
    els.iframeSignalText.textContent = `An App in the chat asks for “${pendingIframeSignal.title ?? "a live source"}”`;
  } else {
    els.iframeSignal.classList.add("hidden");
  }

  // Error banner
  const errText = localError || bridgeState.lastActionError || pageState?.error;
  if (errText) {
    els.errorBanner.classList.remove("hidden");
    els.errorBanner.textContent = errText;
  } else {
    els.errorBanner.classList.add("hidden");
  }

  // Server URL input & metadata
  if (document.activeElement !== els.serverUrl) {
    els.serverUrl.value = settings.serverUrl;
  }
  if (discoveredServerInfo) {
    els.serverMeta.textContent = `Connected: ${discoveredServerInfo.name ?? "MCP Server"} v${discoveredServerInfo.version ?? "?"} · ${discoveredChannels.length} live source(s)`;
  }

  // Channel selector
  const optionsList =
    discoveredChannels.length > 0
      ? discoveredChannels
      : [{ id: settings.selectedChannelId ?? "", title: settings.selectedChannelId ? "" : "First source" }];

  const existingKeys = Array.from(els.channelSelect.options)
    .map((o) => o.value)
    .join("|");
  const nextKeys = optionsList.map((c) => c.id).join("|");
  if (existingKeys !== nextKeys) {
    els.channelSelect.innerHTML = "";
    for (const ch of optionsList) {
      const opt = document.createElement("option");
      opt.value = ch.id;
      opt.textContent = ch.title || ch.id;
      els.channelSelect.appendChild(opt);
    }
  }
  els.channelSelect.value = settings.selectedChannelId || optionsList[0].id;

  // Buttons
  els.btnDiscover.disabled = busy;
  els.btnDiscover.textContent = bridgeState.busyAction === "discovering" ? "Discovering…" : "Discover";
  els.btnAttach.disabled = busy || !isChatgptTab;
  els.btnAttach.textContent =
    bridgeState.busyAction === "attaching" ? "Connecting…" : "Attach to ChatGPT";
  els.btnAttach.classList.toggle("hidden", Boolean(pageState?.attached));
  els.btnDisconnect.classList.toggle("hidden", !pageState?.attached);
  els.btnDisconnect.disabled = busy;
  els.btnPause.classList.toggle("hidden", !pageState?.attached);
  els.btnPause.textContent = pageState?.paused ? "Resume" : "Pause";

  // Live preview & scene:state HUD
  els.livePanel.classList.toggle("hidden", !pageState?.attached);
  if (pageState?.attached) {
    const frame = bridgeState.latestPreviewFrame;
    if (frame?.dataUrl) {
      els.previewImg.src = frame.dataUrl;
      els.previewPlaceholder.classList.add("hidden");
    } else {
      els.previewPlaceholder.classList.remove("hidden");
    }

    const scene = pageState.sceneState;
    els.previewBadge.textContent = scene
      ? `${(scene.footage ?? scene.source ?? "").toUpperCase()} · ${pageState.videoWidth || 640}×${pageState.videoHeight || 360}`
      : pageState.connectionState;
    els.cameraControls.classList.toggle("hidden", !scene?.ptz);

    if (scene?.anomaly) {
      els.anomalyBanner.classList.remove("hidden");
      els.anomalyBanner.textContent = `ANOMALY: ${scene.anomaly}`;
    } else {
      els.anomalyBanner.classList.add("hidden");
    }

    els.hudCamera.textContent = scene?.cameraName ?? pageState.channelId ?? "—";
    els.hudPtz.textContent = scene?.ptz
      ? `${scene.ptz.pan}° / ${scene.ptz.tilt}° / ${scene.ptz.zoom}×`
      : "—";
    els.hudSpotlight.textContent = scene?.spotlight ? "On" : "Off";
    els.hudAnomaly.textContent = scene?.anomaly ?? "None";
    els.btnSpotlight.textContent = scene?.spotlight ? "Spot: On" : "Spot: Off";
    els.btnSpotlight.classList.toggle("btn-accent", Boolean(scene?.spotlight));
  }

  els.toggleTyping.checked = Boolean(settings.attachWhileTyping);
  els.toggleHud.checked = Boolean(settings.hudVisible);
  els.toggleAutoIframe.checked = Boolean(settings.autoAttachOnIframeSignal);
}

async function handleDiscover() {
  localError = null;
  localBusy = true;
  render();
  try {
    const url = els.serverUrl.value.trim();
    await ensureOriginPermission(url);

    if (isChatgptTab) {
      const res = await sendTab({ type: "TAB_DISCOVER", serverUrl: url });
      bridgeState = res.state;
    } else {
      const res = await sendBg({ type: "MCP_DISCOVER_CHANNELS", serverUrl: url });
      bridgeState.settings.serverUrl = res.discovery.serverUrl;
      bridgeState.discoveredServerInfo = res.discovery.serverInfo;
      bridgeState.discoveredChannels = res.discovery.channels ?? [];
    }
  } catch (err) {
    localError = err instanceof Error ? err.message : String(err);
  } finally {
    localBusy = false;
    render();
  }
}

/** A request to the tab that answers with its new state. */
async function tabAction(message) {
  localError = null;
  try {
    bridgeState = (await sendTab(message)).state;
  } catch (err) {
    localError = err instanceof Error ? err.message : String(err);
  }
  render();
}

async function handleAttach() {
  localError = null;
  localBusy = true;
  render();
  try {
    const url = els.serverUrl.value.trim();
    await ensureOriginPermission(url);
    const res = await sendTab({
      type: "TAB_ATTACH",
      options: {
        serverUrl: url,
      },
    });
    bridgeState = res.state;
    await sendTab({ type: "TAB_SET_PREVIEW_STREAMING", enabled: true }).catch(() => {});
  } catch (err) {
    localError = err instanceof Error ? err.message : String(err);
  } finally {
    localBusy = false;
    render();
  }
}

async function handleDisconnect() {
  localError = null;
  localBusy = true;
  render();
  try {
    const res = await sendTab({ type: "TAB_DISCONNECT" });
    bridgeState = res.state;
  } catch (err) {
    localError = err instanceof Error ? err.message : String(err);
  } finally {
    localBusy = false;
    render();
  }
}

async function sendCommand(command) {
  localError = null;
  try {
    await sendTab({ type: "TAB_SEND_COMMAND", command });
  } catch (err) {
    localError = err instanceof Error ? err.message : String(err);
    render();
  }
}

async function updateSetting(patch) {
  bridgeState.settings = { ...bridgeState.settings, ...patch };
  try {
    if (isChatgptTab) {
      const res = await sendTab({ type: "TAB_UPDATE_SETTINGS", patch });
      bridgeState = res.state;
    } else {
      const res = await sendBg({ type: "MCP_SAVE_SETTINGS", patch });
      bridgeState.settings = res.settings;
    }
  } catch {
    await sendBg({ type: "MCP_SAVE_SETTINGS", patch }).catch(() => {});
  }
  render();
}

// Wire UI events
els.btnDiscover.addEventListener("click", () => void handleDiscover());
els.btnAttach.addEventListener("click", () => void handleAttach());
els.btnDisconnect.addEventListener("click", () => void handleDisconnect());
els.btnSignalAttach.addEventListener("click", () => {
  void tabAction({ type: "TAB_ACCEPT_APP" });
});
els.btnPause.addEventListener("click", () => {
  void tabAction({ type: "TAB_PAGE_ACTION", action: "SET_PAUSED", payload: { paused: !bridgeState.pageState?.paused } });
});
els.btnState.addEventListener("click", () => void tabAction({ type: "TAB_PAGE_ACTION", action: "ATTACH_STATE", payload: {} }));

els.serverUrl.addEventListener("change", () => {
  void updateSetting({ serverUrl: els.serverUrl.value.trim() });
});
els.channelSelect.addEventListener("change", () => {
  void updateSetting({ selectedChannelId: els.channelSelect.value });
});
for (const [button, sheet] of [[els.btnPicture, false], [els.btnSheet, true]]) {
  button.addEventListener("click", async () => {
    localError = null;
    try {
      await sendTab({ type: "TAB_ATTACH_PICTURE", sheet });
    } catch (err) {
      localError = err instanceof Error ? err.message : String(err);
    }
    render();
  });
}
els.toggleTyping.addEventListener("change", () => {
  void updateSetting({ attachWhileTyping: els.toggleTyping.checked });
});
els.toggleHud.addEventListener("change", () => {
  void updateSetting({ hudVisible: els.toggleHud.checked });
});
els.toggleAutoIframe.addEventListener("change", () => {
  void updateSetting({ autoAttachOnIframeSignal: els.toggleAutoIframe.checked });
});

document.querySelectorAll("[data-ptz]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const direction = btn.getAttribute("data-ptz");
    if (direction) {
      void sendCommand({ type: "ptz:move", direction, actor: "human" });
    }
  });
});

els.btnSpotlight.addEventListener("click", () => {
  const enabled = !Boolean(bridgeState.pageState?.sceneState?.spotlight);
  void sendCommand({ type: "camera:spotlight", enabled, actor: "human" });
});

document.querySelectorAll("[data-event]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const event = btn.getAttribute("data-event");
    if (event) {
      void sendCommand({ type: "scene:inject_event", event, actor: "human" });
    }
  });
});

els.btnFlag.addEventListener("click", () => {
  const reason = els.flagInput.value.trim();
  if (!reason) return;
  els.flagInput.value = "";
  void sendCommand({ type: "camera:flag", reason, actor: "human" });
});

// Listen for real-time pushes from content-bridge.js
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || typeof msg !== "object") return;
  if (sender.tab && activeTabId && sender.tab.id !== activeTabId) return;

  if (msg.type === "MCP_TAB_STATE_PUSH" && msg.payload) {
    bridgeState = msg.payload;
    render();
  } else if (msg.type === "MCP_TAB_PREVIEW_FRAME" && msg.payload) {
    bridgeState.latestPreviewFrame = msg.payload;
    if (msg.payload.dataUrl) {
      els.previewImg.src = msg.payload.dataUrl;
      els.previewPlaceholder.classList.add("hidden");
    }
  }
});

// Disable preview frame pumping when popup closes
window.addEventListener("unload", () => {
  if (isChatgptTab && activeTabId) {
    try {
      chrome.tabs.sendMessage(activeTabId, { type: "TAB_SET_PREVIEW_STREAMING", enabled: false });
    } catch {
      // Ignore
    }
  }
});

async function init() {
  try {
    const bgRes = await sendBg({ type: "MCP_GET_SETTINGS" });
    if (bgRes.settings) {
      bridgeState.settings = bgRes.settings;
    }
  } catch {
    // Ignore
  }

  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (tab && typeof tab.id === "number" && typeof tab.url === "string") {
    activeTabId = tab.id;
    isChatgptTab = tab.url.startsWith("https://chatgpt.com/");
  }

  if (isChatgptTab) {
    try {
      const res = await sendTab({ type: "TAB_GET_STATE" });
      bridgeState = res.state;
      await sendTab({ type: "TAB_SET_PREVIEW_STREAMING", enabled: true }).catch(() => {});
    } catch (err) {
      localError = err instanceof Error ? err.message : String(err);
    }
  }

  render();
}

void init();
