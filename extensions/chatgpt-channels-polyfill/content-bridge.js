/**
 * ISOLATED-world content bridge + toggleable floating in-page HUD on https://chatgpt.com/*.
 *
 * Bridges commands & state between:
 *  - popup.js / background.js (chrome.runtime messaging)
 *  - page-hook.js in MAIN world (window.postMessage)
 *  - MCP Apps in the chat that ask for a live source
 */
(() => {
  if (window.__MCP_CHANNELS_CONTENT_BRIDGE_INSTALLED__) return;
  window.__MCP_CHANNELS_CONTENT_BRIDGE_INSTALLED__ = true;

  const BRIDGE_SOURCE_PAGE = "mcp-channels-page";
  const BRIDGE_SOURCE_CONTENT = "mcp-channels-content";
  const HUD_HOST_ID = "mcp-channels-hud-root";
  const HUD_VIDEO_ID = "mcp-channels-hud-video";
  const HUD_AUDIO_ID = "mcp-channels-hud-audio";
  /** The user may take a while to answer Chrome. */
  const PROMPT_TIMEOUT_MS = 120_000;
  /** The source of the Computer Ears server. The user has to choose which app it hears. */
  const COMPUTER_SOUND = "computer-audio";

  const DEFAULT_SETTINGS = {
    serverUrl: "http://localhost:3120/mcp",
    selectedChannelId: null,
    attachWhileTyping: false,
    /** The server that may send messages in the user's name, so that Voice speaks first. */
    speaksFirst: "",
    hudVisible: true,
    autoAttachOnIframeSignal: false,
    /** Seconds between turns that live changes start, or null for none. */
    followSeconds: null,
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
  /** What Computer Ears can hear: { name, playing, browser }. */
  let computerApps = [];
  let computerAppsFrom = null;
  /** Not saved: which app ChatGPT may hear is a new choice in each page. */
  let chosenApp = null;
  let latestPreviewFrame = null;
  /** Apps in the chat that asked for a source and do not have it: Map<frameId, signal>. */
  const waitingApps = new Map();
  /** What the App that the user chose has asked for, when it has its own server. */
  const followedParams = new Set();
  let follow = null;
  /** The one the user is asked about. */
  let pendingIframeSignal = null;
  let signalTimer = null;
  let socketPort = null;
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
    applyToPage();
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

  function applyToPage() {
    applySpeaksFirst();
    void callPageHook("SET_ATTACH_WHILE_TYPING", { enabled: settings.attachWhileTyping }).catch(() => {});
    void callPageHook("SET_FOLLOW", { seconds: settings.followSeconds }).catch(() => {});
  }

  async function updateSettings(patch) {
    settings = { ...settings, ...patch };
    if ("attachWhileTyping" in patch || "followSeconds" in patch || "speaksFirst" in patch) applyToPage();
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

      if (discoveredChannels.length > 0 && !discoveredChannels.some((ch) => ch.id === settings.selectedChannelId)) {
        settings.selectedChannelId = discoveredChannels[0].id;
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

  /** The server may have changed since the last time, so this lists its sources again. */
  async function findSource(serverUrl, ids) {
    const { discovery } = await callBackground({ type: "MCP_DISCOVER_CHANNELS", serverUrl });
    discoveredServerInfo = discovery.serverInfo;
    discoveredChannels = discovery.channels ?? [];
    const wanted = ids.filter(Boolean);
    return discoveredChannels.find(({ id }) => id === wanted[0])
      // A source that an App asked for must not turn into another one.
      ?? (ids[0] ? undefined : discoveredChannels.find(({ id }) => id === wanted[1]) ?? discoveredChannels[0]);
  }

  const choosesApp = () => !pageState.attached && settings.selectedChannelId === COMPUTER_SOUND
    && discoveredChannels.some(({ id }) => id === COMPUTER_SOUND);
  const hearsApp = () => pageState.attached && pageState.channelId === COMPUTER_SOUND ? chosenApp : null;

  async function loadComputerApps(serverUrl = settings.serverUrl) {
    computerAppsFrom = serverUrl;
    const { apps } = await callBackground({ type: "MCP_LIST_COMPUTER_APPS", serverUrl });
    computerApps = apps;
    if (!apps.some(({ name }) => name === chosenApp)) chosenApp = null;
    renderHud();
  }

  function refreshComputerApps() {
    lastActionError = null;
    void loadComputerApps().catch((err) => {
      lastActionError = err instanceof Error ? err.message : String(err);
      renderHud();
    });
  }

  const takesMicrophone = (source) =>
    Boolean(source?.media?.some(({ kind, direction }) => kind === "audio" && direction === "host-to-server"));

  /** Opens a WebSocket source in the service worker, and resolves once messages can flow. */
  function openSocket({ serverUrl, source, params, frameId }) {
    const port = chrome.runtime.connect({ name: "mcp-realtime-socket" });
    const linkId = crypto.randomUUID();
    socketPort = { port, linkId };
    const toPage = (payload) => window.postMessage({ source: BRIDGE_SOURCE_CONTENT, type: "SOCKET_EVENT", payload: { linkId, ...payload } }, window.location.origin);
    return new Promise((resolve, reject) => {
      port.onMessage.addListener((message) => {
        if (message.type === "opened") {
          callPageHook("ATTACH_SOCKET", { linkId, serverUrl, source, params, frameId, sessionId: message.connectionId }).then(resolve, reject);
        } else if (message.type === "text") toPage({ data: message.text });
        else if (message.type === "binary") toPage({ data: Uint8Array.from(atob(message.base64), (char) => char.charCodeAt(0)).buffer });
        else if (message.type === "failed") reject(new Error(message.error));
        else if (message.type === "closed") {
          reject(new Error("The WebSocket connection failed."));
          toPage({ closed: true });
        }
      });
      // The extension was reloaded, or Chrome stopped its service worker.
      port.onDisconnect.addListener(() => {
        reject(new Error("The WebSocket connection failed."));
        toPage({ closed: true });
      });
      port.postMessage({ type: "open", serverUrl, channelId: source.id, params });
    });
  }

  function closeSocket() {
    socketPort?.port.disconnect();
    socketPort = null;
  }

  /** Closes the open source, if there is one. */
  async function release() {
    const res = await callPageHook("DISCONNECT_MCP");
    if (res.state) pageState = res.state;
    latestPreviewFrame = null;
    closeSocket();
    if (res.previousSessionId && res.previousServerUrl) {
      // A closed WebSocket ends the connection by itself, and then this has nothing left to close.
      await callBackground({
        type: "MCP_CLOSE_CHANNEL",
        serverUrl: res.previousServerUrl,
        sessionId: res.previousSessionId,
      }).catch(() => {});
    }
  }

  async function attachToChatGPT(options = {}) {
    const serverUrl = (options.serverUrl ?? settings.serverUrl).trim();
    if (options.params) followedParams.add(JSON.stringify(options.params));

    busyAction = "attaching";
    lastActionError = null;
    pendingIframeSignal = null;
    renderHud();

    try {
      const source = await findSource(serverUrl, [options.channelId, settings.selectedChannelId]);
      if (!source) throw new Error(options.channelId ? `This server has no source “${options.channelId}”.` : "This server has no live source.");
      await updateSettings({ serverUrl, selectedChannelId: source.id });
      // Choosing a source by hand is also a yes to the App that waits for it.
      const app = waitingApps.get(options.frameId) ?? [...waitingApps.values()].filter(({ channelId }) => channelId === source.id).at(-1);
      const target = { serverUrl, source, params: options.params ?? app?.params ?? {}, frameId: app?.frameId };
      if (source.id === COMPUTER_SOUND) {
        chosenApp = target.params.app ?? chosenApp;
        await loadComputerApps(serverUrl);
        if (!chosenApp) throw new Error("Choose which app ChatGPT may hear. An app is only in the list while it has sound open.");
        target.params = { app: chosenApp };
      }
      await release();

      if (source.profiles.includes("webrtc")) {
        // The WebRTC offer comes from the MAIN world (same browsing context as ChatGPT)
        const { offerSdp } = await callPageHook("PREPARE_WEBRTC_OFFER", { ...target, microphone: Boolean(options.microphone) },
          options.microphone ? PROMPT_TIMEOUT_MS : undefined);
        const { opened } = await callBackground({
          type: "MCP_OPEN_WEBRTC", serverUrl, channelId: source.id, offerSdp, params: target.params,
        });
        pageState = await callPageHook("APPLY_WEBRTC_ANSWER", {
          sessionId: opened.connectionId, answerSdp: opened.answer, frameId: target.frameId,
        });
      } else {
        pageState = await openSocket(target);
      }
      if (app) waitingApps.delete(app.frameId);
      return getFullBridgeState();
    } catch (err) {
      await callPageHook("ABORT_WEBRTC").catch(() => {});
      closeSocket();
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
    clearTimeout(follow?.timer);
    follow = null;
    busyAction = "disconnecting";
    lastActionError = null;
    renderHud();
    try {
      await release();
      return getFullBridgeState();
    } catch (err) {
      lastActionError = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      busyAction = null;
      renderHud();
    }
  }

  /** The user agreed to what an App asked for. */
  async function acceptSignal(microphone = false) {
    const signal = pendingIframeSignal;
    if (!signal) return;
    if (!signal.isOpen || !pageState.attached) {
      return attachToChatGPT({ serverUrl: signal.serverUrl ?? undefined, channelId: signal.channelId, params: signal.params ?? undefined, frameId: signal.frameId, microphone });
    }
    pendingIframeSignal = null;
    waitingApps.delete(signal.frameId);
    await pageAction("GRANT_APP", { frameId: signal.frameId });
  }

  /** A command to the page that changes its state. Shows what went wrong. */
  async function pageAction(type, payload, timeoutMs) {
    lastActionError = null;
    try {
      const result = await callPageHook(type, payload, timeoutMs);
      if (result?.connectionState) pageState = result;
      return result;
    } catch (err) {
      lastActionError = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      renderHud();
    }
  }

  /** Several Apps can ask at once, when a chat is opened again. The user is asked about the last. */
  function onAppSignal(signal) {
    if (signal.serverUrl && pageState.attached && signal.serverUrl === settings.serverUrl && signal.channelId === settings.selectedChannelId) {
      return followApp(signal);
    }
    waitingApps.set(signal.frameId, signal);
    clearTimeout(signalTimer);
    // Its tool result usually follows, and says which source it wants.
    signalTimer = setTimeout(async () => {
      if (!waitingApps.has(signal.frameId)) return;
      // An App's own server gets no request before the user agrees to it.
      const source = signal.channelId && !signal.serverUrl && await findSource(settings.serverUrl, [signal.channelId]).catch((err) => {
        lastActionError = err instanceof Error ? err.message : String(err);
      });
      pendingIframeSignal = { ...signal, title: source?.title ?? signal.channelId, microphone: takesMicrophone(source), missing: Boolean(signal.channelId && !signal.serverUrl && !source) };
      if (settings.autoAttachOnIframeSignal && (source || signal.serverUrl) && !busyAction) return void acceptSignal().catch(() => {});
      hudExpanded = true;
      renderHud();
      broadcastToExtension("MCP_TAB_STATE_PUSH", getFullBridgeState());
    }, signal.channelId ? 400 : 4000);
  }

  async function sendChannelCommand(command) {
    const res = await callPageHook("SEND_CHANNEL_COMMAND", { command });
    return res;
  }

  const attachPicture = (sheet) => pageAction("ATTACH_PICTURE", { sheet });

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

    if (data.type === "IFRAME_SIGNAL") return onAppSignal(data.payload);

    if (data.type === "SOCKET_SEND" && data.payload.linkId === socketPort?.linkId) {
      const { data: message } = data.payload;
      let binary = "";
      if (typeof message !== "string") for (const byte of new Uint8Array(message)) binary += String.fromCharCode(byte);
      socketPort.port.postMessage(typeof message === "string" ? { type: "text", text: message } : { type: "binary", base64: btoa(binary) });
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

        case "TAB_ACCEPT_APP": {
          await acceptSignal(Boolean(message.microphone));
          return { ok: true, state: getFullBridgeState() };
        }

        case "TAB_PAGE_ACTION": {
          await pageAction(message.action, message.payload);
          return { ok: true, state: getFullBridgeState() };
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
    .hint { color: #9ca3af; font-size: 11px; }
    .signal-banner { flex-wrap: wrap; }
    .signal-banner .row { width: 100%; }
    audio { width: 100%; height: 32px; }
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
      object-fit: contain;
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
          <div class="row">
            <button id="btn-signal-attach" class="btn btn-primary">Connect</button>
            <button id="btn-signal-microphone" class="btn hidden">With my microphone</button>
            <button id="btn-signal-dismiss" class="btn">Not now</button>
          </div>
        </div>

        <div id="error-box" class="err-text hidden"></div>

        <div class="col">
          <label for="input-url">MCP Server URL</label>
          <div class="row">
            <input id="input-url" type="url" placeholder="http://localhost:3120/mcp" />
            <button id="btn-discover" class="btn">Discover</button>
          </div>
        </div>

        <div class="row">
          <div class="col" style="flex:1">
            <label for="select-channel">Live source</label>
            <select id="select-channel"></select>
          </div>
        </div>

        <div id="row-app" class="col hidden">
          <label for="select-app">App that ChatGPT may hear</label>
          <div class="row">
            <select id="select-app" style="flex:1"></select>
            <button id="btn-apps" class="btn" title="An app is only in the list while it has sound open">Refresh</button>
          </div>
        </div>

        <div class="row">
          <button id="btn-attach" class="btn btn-primary">Attach to ChatGPT</button>
          <button id="btn-attach-microphone" class="btn hidden">With my microphone</button>
          <button id="btn-disconnect" class="btn btn-danger hidden">Disconnect</button>
          <button id="btn-pause" class="btn hidden" title="Stops everything this panel sends to ChatGPT. You still see the source">Pause</button>
        </div>

        <div id="live-section" class="col hidden" style="gap:8px">
          <div class="preview-box">
            <video id="${HUD_VIDEO_ID}" autoplay muted playsinline></video>
            <div id="preview-overlay" class="preview-overlay">Connecting…</div>
            <div id="preview-tag" class="preview-tag">LIVE</div>
            <div id="anomaly-tag" class="anomaly-tag hidden"></div>
          </div>
          <div id="model-status" class="hint"></div>

          <div id="audio-row" class="col hidden">
            <audio id="${HUD_AUDIO_ID}" controls></audio>
            <button id="btn-play" class="btn" aria-describedby="sound-hint">Share sound with Voice</button>
            <div id="sound-hint" class="hint hidden"></div>
          </div>
          <button id="btn-stop-microphone" class="btn btn-danger hidden">Stop my microphone for this source</button>

          <div class="row">
            <button id="btn-show-app" class="btn" style="flex:1" title="Voice sees the App itself. Chrome asks you to share this tab, and only the App's part is sent">Show the App to Voice</button>
            <button id="btn-fullscreen" class="btn" style="flex:1">Enlarge the App</button>
          </div>
          <div class="row">
            <button id="btn-state" class="btn" style="flex:1" title="Adds the live state to your message, as text">Add live state</button>
            <button id="btn-picture" class="btn" style="flex:1" title="Adds the current picture to your message">Add picture</button>
            <button id="btn-sheet" class="btn" style="flex:1" title="Adds the last nine seconds to your message, as a grid">Add last 9 s</button>
          </div>
          <label class="check"><input id="check-typing" type="checkbox" /> Add it by itself when I start a message</label>
          <label id="row-speaks" class="check hidden"><input id="check-speaks" type="checkbox" /> <span>Let ChatGPT speak first. <span id="speaks-host"></span> can send messages in this chat for you during Voice.</span></label>
          <div id="follow-row" class="col">
            <label for="select-follow">Let live changes start a turn</label>
            <select id="select-follow">
              <option value="">Off</option>
              <option value="10">At most every 10 seconds</option>
              <option value="3">At most every 3 seconds</option>
            </select>
          </div>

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
      btnSignalMicrophone: q("btn-signal-microphone"),
      btnSignalDismiss: q("btn-signal-dismiss"),
      btnAttachMicrophone: q("btn-attach-microphone"),
      btnPause: q("btn-pause"),
      modelStatus: q("model-status"),
      audioRow: q("audio-row"),
      audio: q(HUD_AUDIO_ID),
      btnPlay: q("btn-play"),
      soundHint: q("sound-hint"),
      rowApp: q("row-app"),
      selectApp: q("select-app"),
      btnApps: q("btn-apps"),
      btnStopMicrophone: q("btn-stop-microphone"),
      btnShowApp: q("btn-show-app"),
      btnFullscreen: q("btn-fullscreen"),
      btnState: q("btn-state"),
      followRow: q("follow-row"),
      selectFollow: q("select-follow"),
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

    hudEls.selectApp.addEventListener("change", () => {
      chosenApp = hudEls.selectApp.value || null;
      renderHud();
    });
    hudEls.btnApps.addEventListener("click", refreshComputerApps);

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

    for (const [button, microphone] of [[hudEls.btnAttach, false], [hudEls.btnAttachMicrophone, true]]) {
      button.addEventListener("click", () => {
        void attachToChatGPT({
          serverUrl: hudEls.inputUrl.value,
          microphone,
        }).catch(() => {});
      });
    }
    const act = (button, type, payload, timeoutMs) =>
      button.addEventListener("click", () => void pageAction(type, payload(), timeoutMs).catch(() => {}));
    act(hudEls.btnPause, "SET_PAUSED", () => ({ paused: !pageState.paused }));
    hudEls.btnPlay.addEventListener("click", () => {
      const action = pageState.playingToVoice ? "STOP_PLAYING_TO_VOICE" : "PLAY_TO_VOICE";
      const echoes = Boolean(computerApps.find(({ name }) => name === hearsApp())?.browser);
      void pageAction(action, { echoes }).catch(() => {});
    });
    act(hudEls.btnStopMicrophone, "STOP_MICROPHONE", () => ({}));
    act(hudEls.btnState, "ATTACH_STATE", () => ({}));
    act(hudEls.btnFullscreen, "OPEN_FULLSCREEN", () => ({}));
    hudEls.btnShowApp.addEventListener("click", () => {
      const enabled = pageState.voiceView !== "app";
      // The panel would cover the App.
      void pageAction("SHOW_APP_TO_VOICE", { enabled }, PROMPT_TIMEOUT_MS).then(() => {
        if (enabled) hudExpanded = false;
        renderHud();
      }).catch(() => {});
    });
    hudEls.selectFollow.addEventListener("change", () => {
      void updateSettings({ followSeconds: Number(hudEls.selectFollow.value) || null });
    });

    hudEls.btnDisconnect.addEventListener("click", () => {
      void disconnectFromChatGPT().catch(() => {});
    });

    hudEls.btnSignalAttach.addEventListener("click", () => void acceptSignal().catch(() => {}));
    hudEls.btnSignalMicrophone.addEventListener("click", () => void acceptSignal(true).catch(() => {}));
    hudEls.btnSignalDismiss.addEventListener("click", () => {
      pendingIframeSignal = null;
      renderHud();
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
      return { cls: "error", label: pageState.error || "Connection error", short: "Error" };
    }
    if (pageState.attached && pageState.connectionState === "closed") {
      return { cls: "error", label: "The source ended or cannot be reached. Disconnect, and attach it again", short: "Lost" };
    }
    if (pageState.attached && pageState.paused) {
      return { cls: "waiting", label: "Paused. ChatGPT gets nothing from here, but it can still use the demo's tools", short: "Paused" };
    }
    if (pageState.attached && pageState.videoOffer === "refused") {
      return {
        cls: "error",
        label: "This Voice session takes no video. Add pictures or the live state to your messages instead",
        short: "Pictures only",
      };
    }
    if (pageState.attached && pageState.videoOffer === "accepted") {
      return {
        cls: pageState.videoReceived ? "active" : "waiting",
        label: `Sending ${{ state: "the live state", app: "the App" }[pageState.voiceView] ?? "live video"} to ChatGPT as video: ${pageState.videoFramesSent} frames${pageState.videoReceived ? ", and it receives them" : ""}`,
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
        label: pageState.appCount ? "Attached to the App in this chat. You can also start Voice" : "Attached. Now start Voice in ChatGPT, or add it to a message",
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
    const channelList =
      discoveredChannels.length > 0
        ? discoveredChannels
        : [{ id: settings.selectedChannelId ?? "", title: settings.selectedChannelId ? "" : "First source" }];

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
    hudEls.rowApp.classList.toggle("hidden", !choosesApp());
    if (choosesApp()) {
      if (computerAppsFrom !== settings.serverUrl) refreshComputerApps();
      const options = [["", "Choose an app…"], ...computerApps.map(({ name, playing }) => [name, playing ? `${name} (playing)` : name])];
      const key = JSON.stringify(options);
      if (hudEls.selectApp.dataset.key !== key) {
        hudEls.selectApp.dataset.key = key;
        hudEls.selectApp.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
      }
      hudEls.selectApp.value = chosenApp ?? "";
    }
    hudEls.checkTyping.checked = settings.attachWhileTyping;
    hudEls.checkSpeaks.checked = speaksFirst();
    hudEls.rowSpeaks.classList.toggle("hidden", !pageState.wantsToSpeak && !speaksFirst());
    hudEls.speaksHost.textContent = URL.canParse(speakingServer()) ? new URL(speakingServer()).host : "The source";

    // Iframe signal banner
    const signal = pendingIframeSignal;
    hudEls.signalBanner.classList.toggle("hidden", !signal);
    if (signal) {
      hudEls.signalText.textContent = signal.missing
        ? `An App in this chat asks for “${signal.title}”, but ${settings.serverUrl} does not have it. Check the MCP server URL.`
        : signal.channelId
          ? `An App in this chat asks for “${signal.title}”${signal.serverUrl ? ` from ${signal.serverUrl}` : ""}.${pageState.attached && !signal.isOpen ? " It replaces the open source." : ""}`
          : "An App in this chat waits for a live source. Connect it to the source chosen below?";
      hudEls.btnSignalAttach.classList.toggle("hidden", signal.missing);
      hudEls.btnSignalMicrophone.classList.toggle("hidden", !signal.microphone || signal.missing);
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
    hudEls.btnAttachMicrophone.disabled = isBusy;
    hudEls.btnAttachMicrophone.classList.toggle("hidden",
      pageState.attached || !takesMicrophone(discoveredChannels.find(({ id }) => id === hudEls.selectChannel.value)));
    hudEls.btnPause.classList.toggle("hidden", !pageState.attached);
    hudEls.btnPause.textContent = pageState.paused ? "Resume" : "Pause";

    // Live video & scene:state HUD
    hudEls.liveSection.classList.toggle("hidden", !pageState.attached);
    if (pageState.attached) {
      hudEls.previewOverlay.classList.toggle("hidden", Boolean(pageState.videoReady));
      const scene = pageState.sceneState;
      hudEls.previewTag.textContent = { state: "WHAT VOICE SEES", app: "THE APP", lost: "LOST" }[pageState.voiceView]
        ?? ((scene?.footage ?? scene?.source ?? "").toUpperCase() || pageState.connectionState);
      hudEls.modelStatus.textContent = !pageState.appCount
        ? "In text chats, ChatGPT sees this only if you add it to a message, or if its App is in the chat."
        : { accepted: "ChatGPT gets the live state with your next message.", refused: "ChatGPT did not take the live state. Add it to your message instead." }[pageState.contextStatus]
          ?? "Giving ChatGPT the live state…";
      const isDiscoStudio = pageState.channelId === "disco-synth-studio";
      const audioReady = pageState.hasAudio || pageState.hasAppAudio;
      hudEls.audioRow.classList.toggle("hidden", !audioReady && !isDiscoStudio);
      // The user hears the computer already, and playing it again could make a loop.
      hudEls.audio.classList.toggle("hidden", !pageState.hasAudio || Boolean(hearsApp()));
      const isAppMusic = isDiscoStudio || (pageState.hasAppAudio && !pageState.hasAudio);
      hudEls.btnPlay.disabled = pageState.paused || !audioReady;
      hudEls.btnPlay.textContent = pageState.playingToVoice
        ? `Stop sharing ${hearsApp() ?? (isAppMusic ? "music" : "sound")}`
        : `Share ${hearsApp() ?? (isAppMusic ? "live music" : "sound")} with Voice`;
      hudEls.btnPlay.classList.toggle("btn-danger", pageState.playingToVoice);
      const waitingForDiscoAudio = isDiscoStudio && !audioReady;
      const musicStatus = {
        waiting: "Waiting for audio from Disco Studio.",
        quiet: "Disco Studio’s mix is quiet. Check that the groove is playing and its stems are on.",
        connecting: "The studio is connected. Waiting for Chrome to send audio on the Voice call.",
        sending: "Chrome is sending music on the Voice call. Waiting for a receiver report.",
        received: "Chrome is sending music. The Voice connection reports receiving audio.",
      }[pageState.voiceMusicStatus];
      hudEls.soundHint.classList.toggle("hidden", !pageState.playingToVoice && !waitingForDiscoAudio);
      hudEls.soundHint.textContent = waitingForDiscoAudio
        ? (pageState.appCount ? "Press Start Audio in Disco Studio to enable sharing." : "Open Disco Studio in this chat and press Start Audio.")
        : musicStatus ?? ("ChatGPT hears this as if you said it. To keep it quiet, say: “Listen, and wait until I ask.”"
        + (computerApps.find(({ name }) => name === hearsApp())?.browser ? ` While ChatGPT speaks, it does not hear ${hearsApp()}, because its own voice is in there too.` : ""));
      hudEls.btnStopMicrophone.classList.toggle("hidden", !pageState.sendingMicrophone);
      hudEls.btnShowApp.classList.toggle("hidden", !pageState.appCount && pageState.voiceView !== "app");
      hudEls.btnShowApp.textContent = pageState.voiceView !== "app" ? "Show the App to Voice"
        : pageState.hasVideo ? "Show Voice the video" : "Show Voice the live state";
      hudEls.btnFullscreen.classList.toggle("hidden", !pageState.appCount);
      hudEls.btnState.disabled = pageState.paused || !pageState.observation;
      hudEls.btnPicture.disabled = hudEls.btnSheet.disabled = pageState.paused || !pageState.videoReady;
      hudEls.btnSheet.classList.toggle("hidden", pageState.voiceView === "state");
      hudEls.followRow.classList.toggle("hidden", !pageState.appCount);
      hudEls.selectFollow.value = settings.followSeconds ?? "";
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
