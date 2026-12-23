/**
 * ISOLATED-world content bridge + toggleable floating in-page HUD on https://chatgpt.com/*.
 *
 * Bridges commands & state between:
 *  - popup.js / background.js (chrome.runtime messaging)
 *  - page-hook.js in MAIN world (window.postMessage)
 *  - Optional MCP App iframe signals (connect_camera_feed / realtime/request-open)
 */
(() => {
  if (window.__MCP_CHANNELS_CONTENT_BRIDGE_INSTALLED__) return;
  window.__MCP_CHANNELS_CONTENT_BRIDGE_INSTALLED__ = true;

  const BRIDGE_SOURCE_PAGE = "mcp-channels-page";
  const BRIDGE_SOURCE_CONTENT = "mcp-channels-content";
  const HUD_HOST_ID = "mcp-channels-hud-root";
  const HUD_VIDEO_ID = "mcp-channels-hud-video";

  const DEFAULT_SETTINGS = {
    serverUrl: "http://localhost:3114/mcp",
    selectedChannelId: null,
    attachWhileTyping: false,
    /** The server that may send messages in the user's name, so that Voice speaks first. */
    speaksFirst: "",
    hudVisible: true,
    autoAttachOnIframeSignal: false,
  };

  let settings = { ...DEFAULT_SETTINGS };
  let discoveredChannels = [];
  let discoveredServerInfo = null;
  let pageState = {
    attached: false,
    connectionState: "idle",
    error: null,
    serverUrl: null,
    channelId: null,
    sessionId: null,
    dataChannelLabel: "mcp-realtime",
    dataChannelState: "closed",
    meta: null,
    sceneState: null,
    videoReady: false,
    videoWidth: 0,
    videoHeight: 0,
    messagesIn: 0,
    messagesOut: 0,
    lastMessageAt: null,
    hook: {
      trackedPeerCount: 0,
      trackedVideoSenderCount: 0,
      activeSwappedSenderCount: 0,
      hasLiveOriginalWebcam: false,
      hookStatus: "idle",
    },
  };
  let latestPreviewFrame = null;
  let pendingIframeSignal = null;
  const followedParams = new Set();
  let follow = null;
  let busyAction = null;
  let lastActionError = null;
  let hudExpanded = false;

  // =========================================================================
  // 1. Page-Hook RPC Helper (ISOLATED <-> MAIN)
  // =========================================================================

  let reqCounter = 1;
  const pendingRequests = new Map();

  function callPageHook(type, payload = {}, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const requestId = `req_${Date.now()}_${reqCounter++}`;
      const timer = setTimeout(() => {
        pendingRequests.delete(requestId);
        reject(new Error(`Timed out waiting for page hook response to ${type}`));
      }, timeoutMs);

      pendingRequests.set(requestId, { resolve, reject, timer });

      window.postMessage(
        {
          source: BRIDGE_SOURCE_CONTENT,
          type,
          requestId,
          payload,
        },
        window.location.origin,
      );
    });
  }

  function callBackground(message) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          if (!response || response.ok === false) {
            reject(new Error(response?.error || "Background request failed"));
            return;
          }
          resolve(response);
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  function broadcastToExtension(type, payload) {
    try {
      chrome.runtime.sendMessage({ type, payload }, () => {
        // Ignore when popup is closed (no receiver)
        void chrome.runtime.lastError;
      });
    } catch {
      // Ignore during extension reload
    }
  }

  // =========================================================================
  // 2. Core MCP Actions (Discover, Attach WebRTC, Disconnect, DataChannel Cmd)
  // =========================================================================

  async function loadSettings() {
    try {
      const res = await callBackground({ type: "MCP_GET_SETTINGS" });
      if (res.settings) {
        settings = { ...DEFAULT_SETTINGS, ...res.settings };
      }
    } catch {
      // Fall back to defaults
    }
    applyAttachWhileTyping();
    applySpeaksFirst();
    renderHud();
  }

  /** The user may already have typed the URL of another server. Permission is about the one that is connected. */
  const speakingServer = () => (pageState.attached && pageState.serverUrl) || settings.serverUrl;
  const speaksFirst = () => Boolean(settings.speaksFirst) && settings.speaksFirst === speakingServer();

  function applySpeaksFirst() {
    void callPageHook("SET_MAY_TYPE", { serverUrl: settings.speaksFirst }).catch(() => {});
  }

  // Another tab can give or take back the permission.
  chrome.storage?.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.speaksFirst) return;
    settings.speaksFirst = changes.speaksFirst.newValue ?? "";
    applySpeaksFirst();
    renderHud();
  });

  function applyAttachWhileTyping() {
    void callPageHook("SET_ATTACH_WHILE_TYPING", { enabled: settings.attachWhileTyping }).catch(() => {});
  }

  async function updateSettings(patch) {
    settings = { ...settings, ...patch };
    if ("attachWhileTyping" in patch) applyAttachWhileTyping();
    if ("speaksFirst" in patch) applySpeaksFirst();
    try {
      await callBackground({ type: "MCP_SAVE_SETTINGS", patch });
    } catch {
      // Ignore storage failure
    }
    renderHud();
  }

  async function discoverChannels(serverUrlInput) {
    const serverUrl = (serverUrlInput ?? settings.serverUrl).trim();
    busyAction = "discovering";
    lastActionError = null;
    renderHud();
    try {
      const res = await callBackground({
        type: "MCP_DISCOVER_CHANNELS",
        serverUrl,
      });
      const discovery = res.discovery;
      settings.serverUrl = discovery.serverUrl;
      discoveredServerInfo = discovery.serverInfo;
      discoveredChannels = Array.isArray(discovery.channels) ? discovery.channels : [];

      const webrtcChannels = discoveredChannels.filter(
        (ch) => Array.isArray(ch.profiles) && ch.profiles.includes("webrtc"),
      );
      if (
        webrtcChannels.length > 0 &&
        !webrtcChannels.some((ch) => ch.id === settings.selectedChannelId)
      ) {
        settings.selectedChannelId = webrtcChannels[0].id;
      }

      await updateSettings({
        serverUrl: settings.serverUrl,
        selectedChannelId: settings.selectedChannelId,
      });
      return discovery;
    } catch (err) {
      lastActionError = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      busyAction = null;
      renderHud();
    }
  }

  async function attachToChatGPT(options = {}) {
    const serverUrl = (options.serverUrl ?? settings.serverUrl).trim();
    const params = options.params ?? {};
    if (options.params) followedParams.add(JSON.stringify(options.params));

    busyAction = "attaching";
    lastActionError = null;
    pendingIframeSignal = null;
    renderHud();

    try {
      // 1. The server may have changed since the last time, so list its sources again
      const { discovery } = await callBackground({ type: "MCP_DISCOVER_CHANNELS", serverUrl });
      discoveredServerInfo = discovery.serverInfo;
      discoveredChannels = discovery.channels ?? [];
      const hasVideo = (ch) => Boolean(ch.media?.some(({ kind }) => kind === "video"));
      const usable = discoveredChannels.filter((ch) =>
        ch.profiles?.includes("webrtc") && (hasVideo(ch) || ch.data?.includes("observations")));
      const channel = [options.channelId, settings.selectedChannelId]
        .map((id) => usable.find((ch) => ch.id === id)).find(Boolean) ?? usable[0];
      if (!channel) throw new Error("This server has no live source with video or data over WebRTC.");
      const channelId = channel.id;
      await updateSettings({ serverUrl, selectedChannelId: channelId });

      // 2. Create WebRTC offer in MAIN world (same browsing context as ChatGPT)
      const offerResult = await callPageHook("PREPARE_WEBRTC_OFFER", {
        serverUrl,
        channelId,
        title: channel.title,
        video: hasVideo(channel),
        data: Boolean(channel.data?.includes("observations")),
        iceServers: channel.iceServers,
        dataChannelLabel: "mcp-realtime",
      });

      // 3. Negotiate stateless MCP `realtime/open` via background service worker
      let openResult;
      try {
        const bgRes = await callBackground({
          type: "MCP_OPEN_WEBRTC",
          serverUrl,
          channelId,
          offerSdp: offerResult.offerSdp,
          params,
        });
        openResult = bgRes.opened;
      } catch (err) {
        await callPageHook("ABORT_WEBRTC").catch(() => {});
        throw err;
      }

      // 4. Apply remote SDP answer in MAIN world & hot-swap ChatGPT video sender(s)
      const snapshot = await callPageHook("APPLY_WEBRTC_ANSWER", {
        sessionId: openResult.connectionId,
        channelId,
        answerSdp: openResult.answer,
      });

      pageState = snapshot;
      await callPageHook("ATTACH_HUD_VIDEO").catch(() => {});
      return getFullBridgeState();
    } catch (err) {
      lastActionError = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      busyAction = null;
      renderHud();
    }
  }

  /**
   * The user already chose this source, so stay with the app that shows it. The connection moves to a race or
   * document that the app has just opened. An older app that is still on the page may ask again, and gets the
   * connection only if the present one is gone.
   */
  function followApp(signal) {
    if (signal.serverUrl !== settings.serverUrl || signal.channelId !== settings.selectedChannelId) return;
    const params = JSON.stringify(signal.params ?? null);
    const isNew = !followedParams.has(params);
    followedParams.add(params);
    if (!isNew && follow && follow.params !== params) return;
    clearTimeout(follow?.timer);
    follow = { params, force: isNew || Boolean(follow?.force) };
    const deadline = Date.now() + 8000;
    const attempt = () => {
      // An app that shows its source again may ask before this page knows that the old connection is gone.
      const mayEnd = !follow.force && pageState.connectionState === "open" && Date.now() < deadline;
      if (busyAction || (pageState.attached && mayEnd)) {
        follow.timer = setTimeout(attempt, 300);
        return;
      }
      const { force } = follow;
      follow = null;
      if (!pageState.attached || (!force && pageState.connectionState === "open")) return;
      void attachToChatGPT({
        serverUrl: signal.serverUrl,
        channelId: signal.channelId,
        params: signal.params || undefined,
      }).catch(() => {});
    };
    // The app ends its old connection at about the same time as it asks for a new one.
    follow.timer = setTimeout(attempt, 700);
  }

  async function disconnectFromChatGPT() {
    busyAction = "disconnecting";
    lastActionError = null;
    renderHud();
    try {
      const res = await callPageHook("DISCONNECT_MCP");
      if (res.state) pageState = res.state;
      latestPreviewFrame = null;

      if (res.previousSessionId && res.previousServerUrl) {
        await callBackground({
          type: "MCP_CLOSE_CHANNEL",
          serverUrl: res.previousServerUrl,
          sessionId: res.previousSessionId,
        }).catch(() => {});
      }
      return getFullBridgeState();
    } catch (err) {
      lastActionError = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      busyAction = null;
      renderHud();
    }
  }

  async function sendChannelCommand(command) {
    const res = await callPageHook("SEND_CHANNEL_COMMAND", { command });
    return res;
  }

  async function attachPicture(sheet) {
    lastActionError = null;
    try {
      return await callPageHook("ATTACH_PICTURE", { sheet });
    } catch (err) {
      lastActionError = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      renderHud();
    }
  }

  function getFullBridgeState() {
    return {
      settings,
      discoveredServerInfo,
      discoveredChannels,
      pageState,
      latestPreviewFrame,
      pendingIframeSignal,
      busyAction,
      lastActionError,
    };
  }

  // =========================================================================
  // 3. Listen for MAIN-World Events & Popup Commands
  // =========================================================================

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || typeof data !== "object" || data.source !== BRIDGE_SOURCE_PAGE) return;

    if (data.type === "RESPONSE" && data.requestId) {
      const pending = pendingRequests.get(data.requestId);
      if (!pending) return;
      pendingRequests.delete(data.requestId);
      clearTimeout(pending.timer);
      if (data.payload?.ok) {
        pending.resolve(data.payload.result);
      } else {
        pending.reject(new Error(data.payload?.error || "Page hook command failed"));
      }
      return;
    }

    if (data.type === "HOOK_READY" || data.type === "STATE_UPDATE") {
      pageState = data.payload;
      renderHud();
      broadcastToExtension("MCP_TAB_STATE_PUSH", getFullBridgeState());
      return;
    }

    if (data.type === "PREVIEW_FRAME") {
      latestPreviewFrame = data.payload;
      broadcastToExtension("MCP_TAB_PREVIEW_FRAME", data.payload);
      return;
    }

    if (data.type === "IFRAME_SIGNAL") {
      const sig = data.payload;
      if (pageState.attached && sig.serverUrl) followApp(sig);
      if (!pageState.attached) {
        pendingIframeSignal = {
          ...sig,
          timestamp: Date.now(),
        };
        if (settings.autoAttachOnIframeSignal && !busyAction) {
          void attachToChatGPT({
            serverUrl: sig.serverUrl || settings.serverUrl,
            channelId: sig.channelId || settings.selectedChannelId,
            params: sig.params || undefined,
          }).catch(() => {});
        } else {
          renderHud();
          broadcastToExtension("MCP_TAB_STATE_PUSH", getFullBridgeState());
        }
      }
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== "object" || typeof message.type !== "string") {
      return false;
    }

    const handle = async () => {
      switch (message.type) {
        case "TAB_GET_STATE": {
          try {
            pageState = await callPageHook("GET_STATE");
          } catch {
            // Keep cached pageState if page-hook not yet ready
          }
          return { ok: true, state: getFullBridgeState() };
        }

        case "TAB_DISCOVER": {
          const discovery = await discoverChannels(message.serverUrl);
          return { ok: true, discovery, state: getFullBridgeState() };
        }

        case "TAB_ATTACH": {
          const state = await attachToChatGPT(message.options ?? {});
          return { ok: true, state };
        }

        case "TAB_DISCONNECT": {
          const state = await disconnectFromChatGPT();
          return { ok: true, state };
        }

        case "TAB_SEND_COMMAND": {
          const result = await sendChannelCommand(message.command);
          return { ok: true, result };
        }

        case "TAB_ATTACH_PICTURE": {
          const result = await attachPicture(Boolean(message.sheet));
          return { ok: true, result };
        }

        case "TAB_RESYNC_SENDERS": {
          pageState = await callPageHook("RESYNC_SENDERS");
          renderHud();
          return { ok: true, state: getFullBridgeState() };
        }

        case "TAB_SET_PREVIEW_STREAMING": {
          await callPageHook("SET_POPUP_PREVIEW", { enabled: Boolean(message.enabled) });
          return { ok: true };
        }

        case "TAB_UPDATE_SETTINGS": {
          await updateSettings(message.patch ?? {});
          return { ok: true, state: getFullBridgeState() };
        }

        default:
          return { ok: false, error: `Unknown tab message: ${message.type}` };
      }
    };

    handle()
      .then((res) => sendResponse(res))
      .catch((err) => {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      });

    return true;
  });

  // =========================================================================
  // 4. Floating In-Page HUD Pill + Expandable Drawer (Open Shadow DOM)
  // =========================================================================

  let shadowRoot = null;
  let hudEls = null;

  const HUD_CSS = `
    :host {
      all: initial;
      position: fixed;
      right: 18px;
      bottom: 76px;
      z-index: 2147483640;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      color: #f3f4f6;
      font-size: 12px;
      line-height: 1.4;
    }
    * { box-sizing: border-box; }
    .hidden { display: none !important; }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      border-radius: 999px;
      background: rgba(17, 20, 27, 0.92);
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
      backdrop-filter: blur(12px);
      color: #f3f4f6;
      cursor: pointer;
      user-select: none;
      transition: transform 0.12s ease, border-color 0.15s ease;
    }
    .pill:hover {
      border-color: rgba(16, 185, 129, 0.55);
      transform: translateY(-1px);
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #6b7280;
      flex-shrink: 0;
    }
    .dot.active { background: #10b981; box-shadow: 0 0 8px #10b981; }
    .dot.waiting { background: #f59e0b; box-shadow: 0 0 8px #f59e0b; }
    .dot.error { background: #ef4444; box-shadow: 0 0 8px #ef4444; }
    .pill-title { font-weight: 600; letter-spacing: 0.01em; }
    .pill-sub { color: #9ca3af; font-size: 11px; }

    .drawer {
      width: 336px;
      max-height: calc(100vh - 110px);
      overflow-y: auto;
      background: rgba(15, 18, 25, 0.96);
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 14px;
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55);
      backdrop-filter: blur(16px);
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .header-left {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
      font-size: 13px;
    }
    .icon-btn {
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.12);
      color: #d1d5db;
      border-radius: 7px;
      padding: 3px 8px;
      font-size: 11px;
      cursor: pointer;
    }
    .icon-btn:hover { background: rgba(255, 255, 255, 0.12); color: #fff; }
    .badge {
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 6px 9px;
      border-radius: 8px;
      font-size: 11px;
      font-weight: 600;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(255, 255, 255, 0.1);
    }
    .badge.active {
      background: rgba(16, 185, 129, 0.14);
      border-color: rgba(16, 185, 129, 0.45);
      color: #6ee7b7;
    }
    .badge.waiting {
      background: rgba(245, 158, 11, 0.14);
      border-color: rgba(245, 158, 11, 0.4);
      color: #fcd34d;
    }
    .badge.error {
      background: rgba(239, 68, 68, 0.14);
      border-color: rgba(239, 68, 68, 0.4);
      color: #fca5a5;
    }
    .signal-banner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 9px;
      border-radius: 8px;
      background: rgba(59, 130, 246, 0.16);
      border: 1px solid rgba(59, 130, 246, 0.4);
      color: #bfdbfe;
      font-size: 11px;
    }
    .row { display: flex; gap: 6px; align-items: center; }
    .col { display: flex; flex-direction: column; gap: 4px; }
    label {
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #9ca3af;
      font-weight: 600;
    }
    input, select {
      width: 100%;
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 7px;
      color: #f9fafb;
      padding: 6px 8px;
      font-size: 12px;
      outline: none;
    }
    input:focus, select:focus { border-color: #10b981; }
    select option { background: #111827; color: #f9fafb; }
    button.btn {
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(255, 255, 255, 0.07);
      color: #f3f4f6;
      border-radius: 7px;
      padding: 6px 10px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.12s ease;
    }
    button.btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.14); }
    button.btn:disabled { opacity: 0.45; cursor: not-allowed; }
    button.btn-primary {
      background: #10b981;
      border-color: #059669;
      color: #042f2e;
      flex: 1;
    }
    button.btn-primary:hover:not(:disabled) { background: #34d399; }
    button.btn-danger {
      background: rgba(239, 68, 68, 0.18);
      border-color: rgba(239, 68, 68, 0.5);
      color: #fecaca;
      flex: 1;
    }
    button.btn-danger:hover:not(:disabled) { background: rgba(239, 68, 68, 0.3); }
    button.btn-accent {
      background: rgba(245, 158, 11, 0.18);
      border-color: rgba(245, 158, 11, 0.5);
      color: #fde68a;
    }
    .check { display: flex; align-items: center; gap: 6px; text-transform: none; letter-spacing: 0; font-size: 11px; }
    .check input { width: auto; }
    .preview-box {
      position: relative;
      width: 100%;
      aspect-ratio: 16 / 9;
      background: #030712;
      border-radius: 9px;
      overflow: hidden;
      border: 1px solid rgba(255, 255, 255, 0.12);
    }
    .preview-box video {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .preview-overlay {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #6b7280;
      font-size: 11px;
      pointer-events: none;
      background: rgba(3, 7, 18, 0.6);
    }
    .preview-tag {
      position: absolute;
      top: 6px;
      left: 6px;
      padding: 2px 6px;
      border-radius: 5px;
      background: rgba(0, 0, 0, 0.65);
      font-size: 10px;
      font-weight: 600;
      color: #e5e7eb;
    }
    .anomaly-tag {
      position: absolute;
      bottom: 6px;
      left: 6px;
      right: 6px;
      padding: 3px 7px;
      border-radius: 5px;
      background: rgba(220, 38, 38, 0.85);
      color: #fff;
      font-size: 10px;
      font-weight: 700;
      text-align: center;
    }
    .telemetry {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 6px;
      padding: 7px 8px;
      border-radius: 8px;
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(255, 255, 255, 0.08);
      font-size: 11px;
    }
    .telemetry span { color: #9ca3af; font-size: 10px; display: block; }
    .telemetry strong { color: #f3f4f6; font-weight: 600; }
    .controls-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 4px;
    }
    .events-grid {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .events-grid button { font-size: 10px; padding: 4px 7px; }
    .err-text {
      color: #fca5a5;
      font-size: 11px;
      background: rgba(239, 68, 68, 0.12);
      border: 1px solid rgba(239, 68, 68, 0.35);
      border-radius: 7px;
      padding: 6px 8px;
      word-break: break-word;
    }
  `;

  function mountHud() {
    if (document.getElementById(HUD_HOST_ID)) return;
    const host = document.createElement("div");
    host.id = HUD_HOST_ID;
    shadowRoot = host.attachShadow({ mode: "open" });

    shadowRoot.innerHTML = `
      <style>${HUD_CSS}</style>
      <div id="pill" class="pill" title="Toggle MCP Channels Polyfill HUD">
        <span id="pill-dot" class="dot"></span>
        <span id="pill-title" class="pill-title">MCP Channels</span>
        <span id="pill-sub" class="pill-sub">Idle</span>
      </div>
      <div id="drawer" class="drawer hidden">
        <div class="header">
          <div class="header-left">
            <span id="hdr-dot" class="dot"></span>
            <span>MCP Channels Polyfill</span>
          </div>
          <div class="row">
            <button id="btn-hide" class="icon-btn" title="Hide floating HUD (re-enable in popup)">Hide</button>
            <button id="btn-collapse" class="icon-btn" title="Collapse">–</button>
          </div>
        </div>

        <div id="hook-badge" class="badge">
          <span id="badge-dot" class="dot"></span>
          <span id="badge-text">Not attached</span>
        </div>

        <div id="signal-banner" class="signal-banner hidden">
          <span id="signal-text">MCP App requested feed</span>
          <button id="btn-signal-attach" class="btn btn-primary" style="flex:0">Attach</button>
        </div>

        <div id="error-box" class="err-text hidden"></div>

        <div class="col">
          <label for="input-url">MCP Server URL</label>
          <div class="row">
            <input id="input-url" type="url" placeholder="http://localhost:3114/mcp" />
            <button id="btn-discover" class="btn">Discover</button>
          </div>
        </div>

        <div class="row">
          <div class="col" style="flex:1">
            <label for="select-channel">Live source</label>
            <select id="select-channel"></select>
          </div>
        </div>

        <div class="row">
          <button id="btn-attach" class="btn btn-primary">Attach to ChatGPT</button>
          <button id="btn-disconnect" class="btn btn-danger hidden">Disconnect &amp; Restore</button>
        </div>

        <div id="live-section" class="col hidden" style="gap:8px">
          <div class="preview-box">
            <video id="${HUD_VIDEO_ID}" autoplay muted playsinline></video>
            <div id="preview-overlay" class="preview-overlay">Connecting WebRTC video…</div>
            <div id="preview-tag" class="preview-tag">LIVE</div>
            <div id="anomaly-tag" class="anomaly-tag hidden"></div>
          </div>

          <div class="row">
            <button id="btn-picture" class="btn" style="flex:1" title="Adds the current picture to your message">Add picture</button>
            <button id="btn-sheet" class="btn" style="flex:1" title="Adds the last nine seconds to your message, as a grid">Add last 9 s</button>
          </div>
          <label class="check"><input id="check-typing" type="checkbox" /> Add the last 9 s when I start a message</label>
          <label id="row-speaks" class="check hidden"><input id="check-speaks" type="checkbox" /> <span>Let ChatGPT speak first. <span id="speaks-host"></span> can send messages in this chat for you during Voice.</span></label>

          <div id="camera-controls" class="col" style="gap:8px">
          <div class="telemetry">
            <div><span>Camera</span><strong id="tel-cam">—</strong></div>
            <div><span>PTZ</span><strong id="tel-ptz">0° / 0° / 1×</strong></div>
            <div><span>Spotlight</span><strong id="tel-spot">Off</strong></div>
          </div>

          <div class="col">
            <label>PTZ &amp; Camera Controls (WebRTC DataChannel)</label>
            <div class="controls-grid">
              <button class="btn" data-ptz="left">← Pan</button>
              <button class="btn" data-ptz="up">↑ Tilt</button>
              <button class="btn" data-ptz="down">↓ Tilt</button>
              <button class="btn" data-ptz="right">Pan →</button>
              <button class="btn" data-ptz="zoom_in">Zoom +</button>
              <button class="btn" data-ptz="zoom_out">Zoom −</button>
              <button class="btn" data-ptz="reset">Reset</button>
              <button id="btn-spotlight" class="btn">Spot: Off</button>
            </div>
          </div>

          <div class="col">
            <label>Inject Scene Event</label>
            <div class="events-grid">
              <button class="btn" data-event="person_at_door">Person</button>
              <button class="btn" data-event="delivery_van">Delivery Van</button>
              <button class="btn" data-event="package_left">Package</button>
              <button class="btn" data-event="motion_alert">Motion Alert</button>
              <button class="btn" data-event="clear">Clear</button>
            </div>
          </div>
          </div>
        </div>
      </div>
    `;

    const q = (id) => shadowRoot.getElementById(id);
    hudEls = {
      host,
      pill: q("pill"),
      pillDot: q("pill-dot"),
      pillTitle: q("pill-title"),
      pillSub: q("pill-sub"),
      drawer: q("drawer"),
      hdrDot: q("hdr-dot"),
      btnHide: q("btn-hide"),
      btnCollapse: q("btn-collapse"),
      hookBadge: q("hook-badge"),
      badgeDot: q("badge-dot"),
      badgeText: q("badge-text"),
      signalBanner: q("signal-banner"),
      signalText: q("signal-text"),
      btnSignalAttach: q("btn-signal-attach"),
      errorBox: q("error-box"),
      inputUrl: q("input-url"),
      btnDiscover: q("btn-discover"),
      selectChannel: q("select-channel"),
      btnPicture: q("btn-picture"),
      btnSheet: q("btn-sheet"),
      checkTyping: q("check-typing"),
      checkSpeaks: q("check-speaks"),
      rowSpeaks: q("row-speaks"),
      speaksHost: q("speaks-host"),
      cameraControls: q("camera-controls"),
      btnAttach: q("btn-attach"),
      btnDisconnect: q("btn-disconnect"),
      liveSection: q("live-section"),
      video: q(HUD_VIDEO_ID),
      previewOverlay: q("preview-overlay"),
      previewTag: q("preview-tag"),
      anomalyTag: q("anomaly-tag"),
      telCam: q("tel-cam"),
      telPtz: q("tel-ptz"),
      telSpot: q("tel-spot"),
      btnSpotlight: q("btn-spotlight"),
    };

    hudEls.pill.addEventListener("click", () => {
      hudExpanded = true;
      renderHud();
      void callPageHook("ATTACH_HUD_VIDEO").catch(() => {});
    });

    hudEls.btnCollapse.addEventListener("click", () => {
      hudExpanded = false;
      renderHud();
    });

    hudEls.btnHide.addEventListener("click", () => {
      hudExpanded = false;
      void updateSettings({ hudVisible: false });
    });

    hudEls.inputUrl.addEventListener("change", () => {
      void updateSettings({ serverUrl: hudEls.inputUrl.value.trim() });
    });

    hudEls.selectChannel.addEventListener("change", () => {
      void updateSettings({ selectedChannelId: hudEls.selectChannel.value });
    });

    hudEls.btnPicture.addEventListener("click", () => void attachPicture(false).catch(() => {}));
    hudEls.btnSheet.addEventListener("click", () => void attachPicture(true).catch(() => {}));
    hudEls.checkSpeaks.addEventListener("change", () => {
      void updateSettings({ speaksFirst: hudEls.checkSpeaks.checked ? speakingServer() : "" });
    });
    hudEls.checkTyping.addEventListener("change", () => {
      void updateSettings({ attachWhileTyping: hudEls.checkTyping.checked });
    });

    hudEls.btnDiscover.addEventListener("click", () => {
      void discoverChannels(hudEls.inputUrl.value).catch(() => {});
    });

    hudEls.btnAttach.addEventListener("click", () => {
      void attachToChatGPT({
        serverUrl: hudEls.inputUrl.value,
        channelId: hudEls.selectChannel.value,
      }).catch(() => {});
    });

    hudEls.btnDisconnect.addEventListener("click", () => {
      void disconnectFromChatGPT().catch(() => {});
    });

    hudEls.btnSignalAttach.addEventListener("click", () => {
      const sig = pendingIframeSignal;
      void attachToChatGPT({
        serverUrl: sig?.serverUrl || hudEls.inputUrl.value,
        channelId: sig?.channelId || hudEls.selectChannel.value,
        params: sig?.params || undefined,
      }).catch(() => {});
    });

    shadowRoot.querySelectorAll("[data-ptz]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const direction = btn.getAttribute("data-ptz");
        if (!direction) return;
        void sendChannelCommand({ type: "ptz:move", direction, actor: "human" }).catch(() => {});
      });
    });

    hudEls.btnSpotlight.addEventListener("click", () => {
      const enabled = !Boolean(pageState.sceneState?.spotlight);
      void sendChannelCommand({ type: "camera:spotlight", enabled, actor: "human" }).catch(() => {});
    });

    shadowRoot.querySelectorAll("[data-event]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const eventName = btn.getAttribute("data-event");
        if (!eventName) return;
        void sendChannelCommand({ type: "scene:inject_event", event: eventName, actor: "human" }).catch(
          () => {},
        );
      });
    });

    (document.body || document.documentElement).appendChild(host);
    renderHud();
  }

  function getHookBadgeInfo() {
    const hook = pageState.hook || {};
    if (pageState.connectionState === "error") {
      return { cls: "error", label: pageState.error || "WebRTC connection error", short: "Error" };
    }
    if (pageState.attached && pageState.connectionState === "closed") {
      return { cls: "error", label: "The source ended or cannot be reached. Disconnect, and attach it again", short: "Lost" };
    }
    if (pageState.attached && pageState.videoOffer === "refused") {
      return {
        cls: "error",
        label: "This Voice session takes no video. Add pictures to your messages instead",
        short: "Pictures only",
      };
    }
    if (pageState.attached && pageState.videoOffer === "accepted") {
      return {
        cls: pageState.videoReceived ? "active" : "waiting",
        label: `Sending live video to ChatGPT: ${pageState.videoFramesSent} frames${pageState.videoReceived ? ", and it receives them" : ""}`,
        short: "Video on",
      };
    }
    if (hook.activeSwappedSenderCount > 0) {
      return {
        cls: "active",
        label: "Connecting the video to ChatGPT",
        short: "Active",
      };
    }
    if (pageState.attached) {
      return {
        cls: "waiting",
        label: "Attached. Now start Voice in ChatGPT, or add a picture to a message",
        short: "Attached",
      };
    }
    if (hook.trackedVideoSenderCount > 0) {
      return {
        cls: "",
        label: "Voice is on. Attach a feed to show it",
        short: "ChatGPT Ready",
      };
    }
    return {
      cls: "",
      label: "Attach a feed, and then start Voice",
      short: "Idle",
    };
  }

  function renderHud() {
    if (!hudEls) return;

    hudEls.host.style.display = settings.hudVisible ? "block" : "none";
    if (!settings.hudVisible) return;

    hudEls.pill.classList.toggle("hidden", hudExpanded);
    hudEls.drawer.classList.toggle("hidden", !hudExpanded);

    const badge = getHookBadgeInfo();
    hudEls.pillDot.className = `dot ${badge.cls}`;
    hudEls.hdrDot.className = `dot ${badge.cls}`;
    hudEls.badgeDot.className = `dot ${badge.cls}`;
    hudEls.hookBadge.className = `badge ${badge.cls}`;
    hudEls.badgeText.textContent = badge.label;
    hudEls.pillSub.textContent = busyAction ? `${busyAction}…` : badge.short;

    // Sync inputs only when not focused
    if (shadowRoot.activeElement !== hudEls.inputUrl) {
      hudEls.inputUrl.value = settings.serverUrl;
    }

    // Channel select options
    const webrtcChannels = discoveredChannels.filter(
      (c) => Array.isArray(c.profiles) && c.profiles.includes("webrtc"),
    );
    const channelList =
      webrtcChannels.length > 0
        ? webrtcChannels
        : [{ id: settings.selectedChannelId ?? "", title: settings.selectedChannelId ? "" : "First live source" }];

    const currentOptionsKey = Array.from(hudEls.selectChannel.options)
      .map((o) => o.value)
      .join("|");
    const nextOptionsKey = channelList.map((c) => c.id).join("|");
    if (currentOptionsKey !== nextOptionsKey) {
      hudEls.selectChannel.innerHTML = "";
      for (const ch of channelList) {
        const opt = document.createElement("option");
        opt.value = ch.id;
        opt.textContent = ch.title || ch.id;
        hudEls.selectChannel.appendChild(opt);
      }
    }
    hudEls.selectChannel.value = settings.selectedChannelId || channelList[0].id;
    hudEls.checkTyping.checked = settings.attachWhileTyping;
    hudEls.checkSpeaks.checked = speaksFirst();
    hudEls.rowSpeaks.classList.toggle("hidden", !pageState.wantsToSpeak && !speaksFirst());
    hudEls.speaksHost.textContent = URL.canParse(speakingServer()) ? new URL(speakingServer()).host : "The source";

    // Iframe signal banner
    if (pendingIframeSignal && !pageState.attached) {
      hudEls.signalBanner.classList.remove("hidden");
      hudEls.signalText.textContent = `MCP App requested "${pendingIframeSignal.channelId}"`;
    } else {
      hudEls.signalBanner.classList.add("hidden");
    }

    // Error box
    const errMsg = lastActionError || pageState.error;
    if (errMsg) {
      hudEls.errorBox.classList.remove("hidden");
      hudEls.errorBox.textContent = errMsg;
    } else {
      hudEls.errorBox.classList.add("hidden");
    }

    // Buttons
    const isBusy = Boolean(busyAction);
    hudEls.btnDiscover.disabled = isBusy;
    hudEls.btnDiscover.textContent = busyAction === "discovering" ? "…" : "Discover";
    hudEls.btnAttach.disabled = isBusy;
    hudEls.btnAttach.textContent =
      busyAction === "attaching" ? "Connecting…" : "Attach to ChatGPT";
    hudEls.btnAttach.classList.toggle("hidden", pageState.attached);
    hudEls.btnDisconnect.classList.toggle("hidden", !pageState.attached);
    hudEls.btnDisconnect.disabled = isBusy;

    // Live video & scene:state HUD
    hudEls.liveSection.classList.toggle("hidden", !pageState.attached);
    if (pageState.attached) {
      hudEls.previewOverlay.classList.toggle("hidden", Boolean(pageState.videoReady));
      const scene = pageState.sceneState;
      hudEls.previewTag.textContent = scene
        ? (scene.footage ?? scene.source ?? "").toUpperCase()
        : pageState.connectionState;
      hudEls.cameraControls.classList.toggle("hidden", !scene?.ptz);

      if (scene?.anomaly) {
        hudEls.anomalyTag.classList.remove("hidden");
        hudEls.anomalyTag.textContent = `ANOMALY: ${scene.anomaly}`;
      } else {
        hudEls.anomalyTag.classList.add("hidden");
      }

      hudEls.telCam.textContent = scene?.cameraName ?? pageState.channelId ?? "—";
      hudEls.telPtz.textContent = scene?.ptz
        ? `${scene.ptz.pan}° / ${scene.ptz.tilt}° / ${scene.ptz.zoom}×`
        : "—";
      hudEls.telSpot.textContent = scene?.spotlight ? "On" : "Off";
      hudEls.btnSpotlight.textContent = scene?.spotlight ? "Spot: On" : "Spot: Off";
      hudEls.btnSpotlight.classList.toggle("btn-accent", Boolean(scene?.spotlight));

      void callPageHook("ATTACH_HUD_VIDEO").catch(() => {});
    }
  }

  // Initialize on document_idle
  mountHud();
  void loadSettings();
  void callPageHook("GET_STATE")
    .then((snap) => {
      pageState = snap;
      renderHud();
    })
    .catch(() => {});
})();
