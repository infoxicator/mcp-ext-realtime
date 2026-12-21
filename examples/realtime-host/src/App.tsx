import { RealtimeAppRelay } from "@mcp-realtime/ext-realtime/app-bridge";
import type { RealtimeConnection } from "@mcp-realtime/ext-realtime/client";
import type { RealtimeSource } from "@mcp-realtime/ext-realtime/protocol";
import {
  AppBridge,
  PostMessageTransport,
  type McpUiSandboxProxyReadyNotification,
} from "@modelcontextprotocol/ext-apps/app-bridge";
import {
  Activity,
  ArrowUp,
  Check,
  ChevronDown,
  Lock,
  Mic,
  MicOff,
  PanelLeftClose,
  PanelLeftOpen,
  Phone,
  PhoneOff,
  Radio,
  Settings2,
  Sparkles,
  SquarePen,
  Video,
  X,
} from "lucide-react";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  findUiUriForTool,
  invokeServerTool,
  openHostSource,
  probeAndConnectServer,
  readAppUiResource,
  type ConnectedServer,
  type UiResourcePayload,
  type WireLogEntry,
} from "./mcp-client";
import {
  LiveModelBridge,
  modelModes,
  type LiveCallState,
  type ModelFeedEntry,
  type ModelProviderKind,
} from "./model-bridge";

import { agentProviders } from "./agent-protocol";
import { mergeModelFeed, ModelFeed } from "./ModelFeed";
import { McpInspector, type CspProofState, type ToolResult } from "./McpInspector";
import { activeModelLabel, modelLabels, ModelSettings, providerModelPresets } from "./ModelSettings";
import { Popover } from "./Popover";

const PROXY_READY_METHOD: McpUiSandboxProxyReadyNotification["method"] =
  "ui/notifications/sandbox-proxy-ready";

const initialCspProof: CspProofState = {
  tested: false,
  blocked: true,
  fetchBlocked: true,
  wsBlocked: true,
  detail: "Run the network test inside an MCP App to verify the policy.",
};

type View = "chat" | "mcp-client";

export function App() {
  const [view, setView] = useState<View>("chat");
  const [openPopover, setOpenPopover] = useState<"settings" | "call-key" | "feeds" | "model" | null>(null);
  const closePopover = useCallback(() => setOpenPopover(null), []);
  const settingsOpen = openPopover === "settings" || openPopover === "call-key";
  const feedsOpen = openPopover === "feeds";
  const modelPickerOpen = openPopover === "model";
  const [stageCollapsed, setStageCollapsed] = useState(false);
  const [inspectorError, setInspectorError] = useState<string | null>(null);
  const [toolResult, setToolResult] = useState<ToolResult | null>(null);
  const feedsButtonRef = useRef<HTMLButtonElement>(null);
  const modelButtonRef = useRef<HTMLButtonElement>(null);

  const [sandboxOrigin, setSandboxOrigin] = useState("http://localhost:8081");
  const [serverUrls, setServerUrls] = useState<string[]>([]);
  const [servers, setServers] = useState<ConnectedServer[]>([]);
  const [selectedServerUrl, setSelectedServerUrl] = useState<string>("");
  const [customUrlInput, setCustomUrlInput] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [activeSession, setActiveSession] = useState<RealtimeConnection | null>(null);
  const [activeDescriptor, setActiveDescriptor] = useState<RealtimeSource | null>(null);
  const [sourceState, setSourceState] = useState<string>("idle");
  const [sourceStats, setSourceStats] = useState({ messagesIn: 0, messagesOut: 0 });
  const [activeApp, setActiveApp] = useState<{ ui: UiResourcePayload; server: ConnectedServer; title?: string } | null>(null);
  const activeAppUi = activeApp?.ui;
  const [iframeKey, setIframeKey] = useState(0);

  const [wireLogs, setWireLogs] = useState<WireLogEntry[]>([]);
  const [cspProof, setCspProof] = useState(initialCspProof);

  const [provider, setProvider] = useState<ModelProviderKind>("mock-astra");
  const [modelSettings, setModelSettings] = useState<Partial<Record<ModelProviderKind, { apiKey: string; model: string }>>>({});
  const keyProvider = provider === "mock-astra" ? "openai-agent" : provider;
  const resolveApiKey = useCallback((target: ModelProviderKind): string => {
    const direct = modelSettings[target]?.apiKey;
    if (direct !== undefined && direct !== "") return direct;
    if (target === "openai-astra-webrtc") return modelSettings["openai-agent"]?.apiKey ?? "";
    if (target === "openai-agent") return modelSettings["openai-astra-webrtc"]?.apiKey ?? "";
    if (target === "gemini-live-ws") return modelSettings["gemini-agent"]?.apiKey ?? "";
    if (target === "gemini-agent") return modelSettings["gemini-live-ws"]?.apiKey ?? "";
    return "";
  }, [modelSettings]);
  const apiKey = resolveApiKey(keyProvider);
  const model = modelSettings[provider]?.model ?? "";
  const astraSettings = modelSettings["openai-astra-webrtc"];
  const astraKeyInput = resolveApiKey("openai-astra-webrtc");
  const astraKey = astraKeyInput.trim();
  const [enableMic, setEnableMic] = useState(true);
  const [micMuted, setMicMuted] = useState(false);
  const [callState, setCallState] = useState<LiveCallState>("idle");
  const callInProgress = callState === "connecting" || callState === "live";
  const callLocked = callInProgress || callState === "ending";
  const [callSeconds, setCallSeconds] = useState(0);
  const [callHasVideo, setCallHasVideo] = useState(false);
  const [sourceVideo, setSourceVideo] = useState<{ session: RealtimeConnection; stream: MediaStream } | null>(null);
  const activeVideoStream = sourceVideo && sourceVideo.session === activeSession ? sourceVideo.stream : null;
  const [envProviders, setEnvProviders] = useState({
    openaiConfigured: false,
    anthropicConfigured: false,
    geminiConfigured: false,
  });
  const mode = modelModes[provider];
  const serverKeyReady = mode.provider ? envProviders[`${mode.provider}Configured`] : false;
  const [autoReact, setAutoReact] = useState(true);
  const [modelStatus, setModelStatus] = useState("Ready");
  const [modelFeed, setModelFeed] = useState<ModelFeedEntry[]>([]);
  const [promptInput, setPromptInput] = useState("");

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const appBridgeRef = useRef<AppBridge | null>(null);
  const sourceRelayRef = useRef<RealtimeAppRelay | null>(null);

  const serversRef = useRef<ConnectedServer[]>([]);
  const currentSourceRef = useRef<{ session: RealtimeConnection; server: ConnectedServer; unsubscribe: () => void } | null>(null);
  const sourceRequestRef = useRef(0);
  const openSourceRef = useRef<(
    server: ConnectedServer,
    descriptor: RealtimeSource,
    transport: "websocket" | "webrtc",
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<RealtimeConnection>>(null);

  const appendWireLog = useCallback((entry: WireLogEntry) => {
    setWireLogs((prev) => [entry, ...prev].slice(0, 80));
  }, []);

  const modelBridgeRef = useRef<LiveModelBridge | null>(null);
  if (!modelBridgeRef.current) {
    modelBridgeRef.current = new LiveModelBridge({
      onEntry: (entry) => setModelFeed((prev) => mergeModelFeed(prev, entry)),
      onStatusChange: (status) => setModelStatus(status),
      onCallStateChange: (state) => {
        setCallState(state);
        if (state === "idle" || state === "ended") {
          setMicMuted(false);
        }
      },
      onCallVideoChange: setCallHasVideo,
      getServers: () => serversRef.current,
      callTool: (server, name, args) => invokeServerTool(server, name, args, appendWireLog),
      openSource: (server, descriptor, transport, params, signal) => {
        if (!openSourceRef.current) throw new Error("Host source controller is unavailable.");
        return openSourceRef.current(server, descriptor, transport, params, signal);
      },
    });
  }

  const modelApiKey = provider === "openai-astra-webrtc" ? astraKey : provider === "mock-astra" ? "" : apiKey;
  useEffect(() => {
    modelBridgeRef.current?.configure({
      provider, apiKey: modelApiKey, model: provider === "mock-astra" ? "" : model,
      autoReact, enableMic: provider === "openai-astra-webrtc" && enableMic, serverKeyReady,
    });
  }, [provider, modelApiKey, model, autoReact, enableMic, serverKeyReady]);

  useEffect(() => {
    modelBridgeRef.current?.activateLive();
  }, [provider, enableMic, serverKeyReady]);

  useEffect(() => () => {
    sourceRequestRef.current += 1;
    modelBridgeRef.current?.clearChat();
    modelBridgeRef.current?.detachSession();
    const current = currentSourceRef.current;
    if (current) {
      current.unsubscribe();
      void current.session.close();
      currentSourceRef.current = null;
    }
  }, []);

  const refreshServers = useCallback(
    async (urls: string[]) => {
      setIsRefreshing(true);
      try {
        const results = await Promise.all(urls.map((u) => probeAndConnectServer(u, appendWireLog)));
        serversRef.current = results;
        setServers(results);
        setSelectedServerUrl((curr) => {
          if (curr && results.some((r) => r.url === curr)) return curr;
          return results.find((r) => r.status === "online")?.url ?? results[0]?.url ?? "";
        });
      } finally {
        setIsRefreshing(false);
      }
    },
    [appendWireLog],
  );

  // Initial boot: fetch configured demo servers + provider flags
  useEffect(() => {
    (async () => {
      try {
        const [srvRes, provRes] = await Promise.all([
          fetch("/api/servers").then((r) => r.json()),
          fetch("/api/providers").then((r) => r.json()),
        ]);
        if (srvRes.sandboxOrigin) setSandboxOrigin(srvRes.sandboxOrigin);
        setEnvProviders(provRes);
        const urls: string[] = srvRes.servers ?? [];
        setServerUrls(urls);
        await refreshServers(urls);
      } catch (err) {
        console.error("Failed to bootstrap host config:", err);
      }
    })();
  }, [refreshServers]);

  const selectedServer = useMemo(
    () => servers.find((s) => s.url === selectedServerUrl) ?? null,
    [servers, selectedServerUrl],
  );

  // Poll lightweight session stats while active
  useEffect(() => {
    if (!activeSession) return;
    const timer = setInterval(() => {
      const s = activeSession.getStats();
      setSourceStats({ messagesIn: s.messagesIn, messagesOut: s.messagesOut });
    }, 350);
    return () => clearInterval(timer);
  }, [activeSession]);

  // Live call duration timer
  useEffect(() => {
    if (callState !== "live") {
      setCallSeconds(0);
      return;
    }
    const timer = setInterval(() => setCallSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [callState]);

  useEffect(() => {
    if (!activeSession) return;
    let track: MediaStreamTrack | undefined;
    const clear = () => setSourceVideo((video) => video?.session === activeSession ? null : video);
    const unsubscribeMedia = activeSession.onMediaStream((stream) => {
      track?.removeEventListener("ended", clear);
      track = stream.getVideoTracks().find((candidate) => candidate.readyState === "live");
      if (!track) return clear();
      track.addEventListener("ended", clear, { once: true });
      setSourceVideo({ session: activeSession, stream });
    });
    const unsubscribeState = activeSession.onStateChange((state) => {
      if (state === "closed" || state === "error") clear();
    });
    return () => {
      track?.removeEventListener("ended", clear);
      unsubscribeMedia();
      unsubscribeState();
      clear();
    };
  }, [activeSession]);

  const bindPreview = useCallback((video: HTMLVideoElement | null) => {
    if (!video) return;
    video.srcObject = activeVideoStream;
    if (activeVideoStream) void video.play().catch(() => {});
    return () => { video.srcObject = null; };
  }, [activeVideoStream]);

  // Mount official SEP-1865 AppBridge + RealtimeAppRelay whenever activeAppUi or activeSession changes
  useLayoutEffect(() => {
    if (!activeApp?.server.client) return;
    const { ui, server } = activeApp;
    const client = server.client;
    if (!client) return;
    const iframe = iframeRef.current;
    if (!iframe) return;

    let disposed = false;

    const cleanup = () => {
      disposed = true;
      sourceRelayRef.current?.dispose();
      sourceRelayRef.current = null;
      appBridgeRef.current?.close().catch(() => {});
      appBridgeRef.current = null;
    };

    const onProxyReady = async (event: MessageEvent) => {
      if (event.origin !== sandboxOrigin) return;
      if (event.source !== iframe.contentWindow) return;
      if (event.data?.method !== PROXY_READY_METHOD) return;
      if (disposed || !iframe.contentWindow) return;

      window.removeEventListener("message", onProxyReady);

      const bridge = new AppBridge(
        client,
        { name: "MCP Realtime Host Playground", version: "0.1.0" },
        { openLinks: {}, serverTools: {}, logging: {} },
      );
      appBridgeRef.current = bridge;

      const transport = new PostMessageTransport(iframe.contentWindow, iframe.contentWindow);
      await bridge.connect(transport);
      if (disposed) return;

      // Push single-file MCP App HTML into the double-sandboxed inner iframe
      iframe.contentWindow.postMessage(
        {
          jsonrpc: "2.0",
          method: "ui/notifications/sandbox-resource-ready",
          params: {
            html: ui.html,
            sandbox: "allow-scripts allow-same-origin allow-forms",
            permissions: ui.permissions,
          },
        },
        sandboxOrigin,
      );

      // Attach Host-Owned Connection Relay to the same iframe!
      if (activeSession) {
        sourceRelayRef.current?.dispose();
        sourceRelayRef.current = new RealtimeAppRelay({
          targetWindow: iframe.contentWindow,
          targetOrigin: sandboxOrigin,
          session: activeSession,
          videoFps: 24,
          onHumanSend: (payload) => {
            modelBridgeRef.current?.notifyHumanSourceAction(payload);
          },
          onCspTestResult: (res) => {
            setCspProof({
              tested: true,
              blocked: res.blocked,
              fetchBlocked: res.fetchBlocked,
              wsBlocked: res.wsBlocked,
              detail: res.detail,
            });
          },
        });
      }
    };

    window.addEventListener("message", onProxyReady);
    return () => {
      window.removeEventListener("message", onProxyReady);
      cleanup();
    };
  }, [activeApp, activeSession, iframeKey, sandboxOrigin]);

  const closeCurrentSource = useCallback(async () => {
    sourceRelayRef.current?.dispose();
    sourceRelayRef.current = null;
    modelBridgeRef.current?.detachSession();
    const current = currentSourceRef.current;
    currentSourceRef.current = null;
    setActiveSession(null);
    setActiveDescriptor(null);
    setActiveApp(null);
    setSourceStats({ messagesIn: 0, messagesOut: 0 });
    setCspProof(initialCspProof);
    if (!current) return;
    current.unsubscribe();
    const { session, server } = current;
    await session.close();
    appendWireLog({
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      serverName: server.name,
      method: `realtime/close (${session.connectionId})`,
      direction: "control-http",
      summary: `Closed ${session.transport.toUpperCase()} source ${session.sourceId}`,
    });
  }, [appendWireLog]);

  const handleCloseSource = useCallback(() => {
    sourceRequestRef.current += 1;
    modelBridgeRef.current?.cancelAgentTurns();
    void closeCurrentSource();
    setSourceState("idle");
    if (!callInProgress) setModelStatus("Source closed");
  }, [callInProgress, closeCurrentSource]);

  const openSource = useCallback(
    async (
      server: ConnectedServer,
      descriptor: RealtimeSource,
      transport: "websocket" | "webrtc",
      params: Record<string, unknown>,
      signal?: AbortSignal,
    ) => {
      signal?.throwIfAborted();
      if (!signal) modelBridgeRef.current?.cancelAgentTurns();
      const request = ++sourceRequestRef.current;
      const checkRequest = () => {
        signal?.throwIfAborted();
        if (request !== sourceRequestRef.current) throw new DOMException("Source selection changed", "AbortError");
      };
      setSelectedServerUrl(server.url);
      setSourceState("connecting");

      try {
        await closeCurrentSource();
        checkRequest();
        const ui = descriptor.appUri ? await readAppUiResource(server, descriptor.appUri) : null;
        checkRequest();
        const session = await openHostSource(server, descriptor, transport, params, appendWireLog);
        try {
          checkRequest();
        } catch (error) {
          await session.close();
          throw error;
        }

        const unsubscribe = session.onStateChange((next) => setSourceState(next));
        currentSourceRef.current = { session, server, unsubscribe };
        setActiveSession(session);
        setActiveDescriptor(descriptor);
        setSourceState(session.state);
        setActiveApp(ui ? { ui, server } : null);
        setStageCollapsed(false);
        setIframeKey((k) => k + 1);
        modelBridgeRef.current?.attachSession(session, descriptor);
        return session;
      } catch (error) {
        if (request === sourceRequestRef.current) setSourceState(signal?.aborted ? "idle" : "error");
        throw error;
      }
    },
    [appendWireLog, closeCurrentSource],
  );

  useLayoutEffect(() => {
    openSourceRef.current = openSource;
  }, [openSource]);

  const showSourceError = useCallback((error: unknown) => {
    if (error instanceof DOMException && error.name === "AbortError") return;
    setModelFeed((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        role: "system",
        provider,
        text: error instanceof Error ? error.message : String(error),
      },
    ]);
  }, [provider]);

  const handleRunSecurityCamScenario = useCallback(async (prompt: string) => {
    const camServer = servers.find(
      (server) => server.status === "online" && (server.name.includes("security") || server.url.includes("3101")),
    );
    try {
      if (!camServer) throw new Error("Security Cam server is offline. Start it with `pnpm start` and click Refresh.");
      const source = camServer.sources.find((item) => item.transports.includes("webrtc"));
      if (!source) throw new Error(`${camServer.name} did not advertise a WebRTC source.`);
      if (currentSourceRef.current?.server.url !== camServer.url ||
          currentSourceRef.current.session.sourceId !== source.id) {
        const tool = camServer.tools.find((item) => item.name === "connect_camera_feed");
        if (tool) await invokeServerTool(camServer, tool.name, {}, appendWireLog);
        await openSource(camServer, source, "webrtc", source.defaultParams ?? {});
      }
      await modelBridgeRef.current?.sendUserPrompt(prompt);
    } catch (error) {
      showSourceError(error);
    }
  }, [appendWireLog, openSource, servers, showSourceError]);

  const handleCallTool = useCallback(
    async (server: ConnectedServer, toolName: string) => {
      const tool = server.tools.find((t) => t.name === toolName);
      if (!tool) return;
      const sourceRequest = sourceRequestRef.current;
      setToolResult({ name: toolName, status: "running" });
      try {
        const value = await invokeServerTool(server, toolName, {}, appendWireLog);
        const uiUri = findUiUriForTool(tool);
        if (uiUri && !value.isError && sourceRequest === sourceRequestRef.current) {
          const ui = await readAppUiResource(server, uiUri);
          if (sourceRequest === sourceRequestRef.current) {
            if (currentSourceRef.current && (currentSourceRef.current.server.url !== server.url ||
                activeAppUi?.uri !== uiUri)) {
              handleCloseSource();
            }
            setActiveApp({ ui, server, title: tool.title ?? tool.name });
            setStageCollapsed(false);
            setCspProof(initialCspProof);
            setIframeKey((k) => k + 1);
          }
        }
        setToolResult({ name: toolName, status: "done", value });
      } catch (error) {
        setToolResult({ name: toolName, status: "error", message: error instanceof Error ? error.message : String(error) });
      }
    },
    [activeAppUi?.uri, appendWireLog, handleCloseSource],
  );

  const handlePromptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = promptInput.trim();
    if (!text) return;
    setPromptInput("");

    if (provider === "mock-astra" && !activeSession && /security|camera|cam feed|what you see/i.test(text)) {
      await handleRunSecurityCamScenario(text);
      return;
    }

    await modelBridgeRef.current?.sendUserPrompt(text);
  };

  const feeds = useMemo(() => servers
    .filter((server) => server.status === "online")
    .flatMap((server) => server.sources
      .filter((source) => source.transports.length > 0)
      .map((source) => ({ server, source })))
    .sort((a, b) => Number(b.source.id === "nasa-live-video") - Number(a.source.id === "nasa-live-video")),
  [servers]);

  const handleAttachFeed = (server: ConnectedServer, source: RealtimeSource) => {
    closePopover();
    feedsButtonRef.current?.focus();
    const transport = source.transports.includes("webrtc") ? "webrtc" : source.transports[0];
    void openSource(server, source, transport, source.defaultParams ?? {}).catch(showSourceError);
  };

  const handleInspectorOpen = (server: ConnectedServer, source: RealtimeSource, transport: "webrtc" | "websocket") => {
    setInspectorError(null);
    void openSource(server, source, transport, source.defaultParams ?? {}).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setInspectorError(error instanceof Error ? error.message : String(error));
    });
  };

  const handleToggleLiveCall = () => {
    const bridge = modelBridgeRef.current;
    if (!bridge || callState === "ending") return;
    if (callInProgress) {
      bridge.endLiveCall();
      return;
    }
    setProvider("openai-astra-webrtc");
    if (!astraKey && !envProviders.openaiConfigured) {
      setOpenPopover("call-key");
      return;
    }
    bridge.configure({
      provider: "openai-astra-webrtc",
      apiKey: astraKey,
      model: astraSettings?.model ?? "",
      autoReact,
      enableMic,
      serverKeyReady: envProviders.openaiConfigured,
    });
    bridge.startLiveCall();
  };

  const handleToggleMicMute = () => {
    modelBridgeRef.current?.setMicMuted(!micMuted);
    setMicMuted(!micMuted);
  };

  const callTime = `${String(Math.floor(callSeconds / 60)).padStart(2, "0")}:${String(callSeconds % 60).padStart(2, "0")}`;

  const handleAddCustomServer = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = customUrlInput.trim();
    if (!url || isRefreshing) return;
    if (!/^https?:\/\//i.test(url)) {
      setInspectorError("Enter an HTTP or HTTPS MCP server URL.");
      return;
    }
    setInspectorError(null);
    setSelectedServerUrl(url);
    if (serverUrls.includes(url)) {
      setCustomUrlInput("");
      return;
    }
    const next = [...serverUrls, url];
    setServerUrls(next);
    setCustomUrlInput("");
    await refreshServers(next);
  };

  const sandboxSrc = useMemo(() => {
    const cspParam = activeAppUi?.csp ? `?csp=${encodeURIComponent(JSON.stringify(activeAppUi.csp))}` : "";
    return `${sandboxOrigin}/sandbox.html${cspParam}`;
  }, [activeAppUi?.csp, sandboxOrigin]);

  const stageAvailable = Boolean(activeAppUi || activeSession || activeVideoStream);
  const stageVisible = stageAvailable && !stageCollapsed;
  const title = activeDescriptor?.id === "nasa-live-video"
    ? "NASA Live"
    : activeDescriptor?.title ?? activeApp?.title ?? activeSession?.sourceId ?? "MCP App";
  const selectedKey = keyProvider === "openai-astra-webrtc" ? astraKeyInput : apiKey;
  const settingsServerKeyReady = keyProvider === "openai-astra-webrtc" ? envProviders.openaiConfigured : serverKeyReady;
  const apiKeyLabel = `${agentProviders[modelModes[keyProvider].provider].label} API Key`;
  const feedAttached = Boolean(activeSession && sourceState === "open");
  const connectPolicy = activeAppUi?.csp?.connectDomains?.length ? "Custom connect-src" : "connect-src 'none'";
  const callLabel = callState === "live" ? `End Call · ${callTime}`
    : callState === "connecting" ? "Cancel Call"
    : callState === "ending" ? "Ending Call…" : "Start Call";
  const showModelStatus = modelStatus !== "Ready" && !modelStatus.startsWith("Watching ") &&
    modelStatus !== "Live call · Speak to Astra";

  const handleNewChat = useCallback(() => {
    modelBridgeRef.current?.clearChat(true);
    setModelFeed([]);
    setPromptInput("");
  }, []);

  const selectView = (nextView: View) => {
    closePopover();
    setView(nextView);
  };

  const showAstraCallControl = provider === "openai-astra-webrtc" || callLocked;
  const composerPlaceholder = provider === "openai-astra-webrtc"
    ? "Ask Astra or type a message…"
    : `Message ${modelLabels[provider].short}…`;
  const activePresets = providerModelPresets[provider] ?? [];
  const providerHasKey = useCallback((target: ModelProviderKind) => {
    const prov = modelModes[target].provider;
    if (!prov) return true;
    return Boolean(resolveApiKey(target).trim() || envProviders[`${prov}Configured`]);
  }, [envProviders, resolveApiKey]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark"><Radio size={16} aria-hidden="true" /></span>
          <span className="brand-title">MCP Realtime</span>
        </div>

        <nav className="view-switcher" aria-label="Host views">
          <button type="button" aria-controls="chat-view" aria-pressed={view === "chat"} onClick={() => selectView("chat")}>Chat</button>
          <button type="button" aria-controls="mcp-client-view" aria-pressed={view === "mcp-client"} onClick={() => selectView("mcp-client")}>MCP Client</button>
        </nav>

        <div className="topbar-actions">
          {view === "chat" && (
            <button
              type="button"
              className="button quiet new-chat-button"
              onClick={handleNewChat}
              disabled={modelFeed.length === 0 && !promptInput.trim()}
              title="Start a new chat"
            >
              <SquarePen size={15} aria-hidden="true" />
              <span>New chat</span>
            </button>
          )}
          <div className="popover-anchor settings-anchor">
            <button type="button" className="button quiet settings-trigger" aria-label={`Settings · ${modelLabels[provider].short}`}
              aria-controls="model-settings" aria-haspopup="dialog" aria-expanded={settingsOpen}
              onClick={() => setOpenPopover(settingsOpen ? null : "settings")}
            >
              <Settings2 size={16} aria-hidden="true" />
              <span className="mode-label">Settings</span>
              {(selectedKey.trim() || settingsServerKeyReady) && <span className="status-dot online" aria-hidden="true" />}
            </button>

            {settingsOpen && (
              <Popover key={openPopover} id="model-settings" label="Model settings" className="settings-popover" onDismiss={closePopover}>
                <ModelSettings
                  provider={provider}
                  apiKey={selectedKey}
                  apiKeyLabel={apiKeyLabel}
                  model={model}
                  serverKeyReady={settingsServerKeyReady}
                  callLocked={callLocked}
                  missingCallKey={openPopover === "call-key" && provider === "openai-astra-webrtc" && !astraKey}
                  enableMic={enableMic}
                  autoReact={autoReact}
                  onProviderChange={setProvider}
                  onKeyChange={(value) => setModelSettings((prev) => ({ ...prev, [keyProvider]: { apiKey: value, model: prev[keyProvider]?.model ?? "" } }))}
                  onModelChange={(value) => setModelSettings((prev) => ({ ...prev, [provider]: { apiKey: prev[provider]?.apiKey ?? selectedKey, model: value } }))}
                  onActivateLive={() => modelBridgeRef.current?.activateLive()}
                  onEnableMicChange={setEnableMic}
                  onAutoReactChange={setAutoReact}
                  onClearChat={handleNewChat}
                />
              </Popover>
            )}
          </div>
        </div>
      </header>

      <main className="host-main">
        <section id="chat-view" aria-label="Chat" className={`chat-view ${stageVisible ? "split-view" : ""}`} hidden={view !== "chat"}>
          {/* Keep the same iframe node attached across view and stage visibility changes. */}
          <section id="app-stage" className="app-stage" aria-label="App stage" hidden={!stageVisible}>
            <div className="stage-toolbar">
              <strong className="stage-title" title={title}>{title}</strong>
              {activeAppUi && (
                <details className="sandbox-policy">
                  <summary className="button icon-button quiet" aria-label="Sandbox connection policy" title={connectPolicy}>
                    <Lock size={13} aria-hidden="true" />
                  </summary>
                  <code>{connectPolicy}</code>
                </details>
              )}
              <button type="button" className="button icon-button quiet" aria-label="Close app or source" title="Close app or source" onClick={handleCloseSource}>
                <X size={15} aria-hidden="true" />
              </button>
            </div>
            <div className="stage-content">
              {activeAppUi ? (
                <iframe
                  key={iframeKey}
                  ref={iframeRef}
                  src={sandboxSrc}
                  title={`Sandboxed MCP App · ${title}`}
                  className="sandbox-iframe"
                  sandbox="allow-scripts allow-same-origin allow-forms"
                />
              ) : activeVideoStream ? (
                <video ref={bindPreview} autoPlay muted playsInline className="stage-video" aria-label={title} />
              ) : (
                <div className="stage-placeholder">{sourceState === "open" ? "Source connected" : `Source ${sourceState}`}</div>
              )}
            </div>
          </section>

          <section className="chat-column" aria-label="Conversation">
            {stageAvailable && (
              <div className="chat-toolbar">
                <button type="button" className="button quiet stage-toggle" aria-controls="app-stage"
                  aria-expanded={stageVisible} onClick={() => setStageCollapsed(!stageCollapsed)}>
                  {stageVisible ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
                  <span>{stageVisible ? "Hide stage" : "Show stage"}</span>
                </button>
              </div>
            )}

            {activeVideoStream && (
              <div className="live-pip-row">
                <div className="live-pip-square">
                  <video ref={bindPreview} autoPlay muted playsInline className="live-pip-video" aria-label={title} />
                  {callHasVideo && (
                    <span className="live-pip-badge" title="Streaming to Astra">
                      <span className="status-dot online" aria-hidden="true" /> Live
                    </span>
                  )}
                  <button type="button" className="button live-pip-close" onClick={handleCloseSource}
                    aria-label="Detach live video feed" title="Detach feed">
                    <X size={14} aria-hidden="true" />
                  </button>
                  <span className="live-pip-title" title={title}>{title}</span>
                </div>
              </div>
            )}

            <ModelFeed entries={modelFeed} visible={view === "chat"} emptyTitle={callState === "live" ? "You’re on a call" : "Start a conversation"}
              emptyMessage={callState === "live"
                ? (enableMic ? "Speak to Astra or type a message." : "Type a message to Astra.")
                : "Attach a feed, choose a model, or type a message."}
            />

            <div className="composer-dock">
              {showModelStatus && <p className="model-status" role="status">{modelStatus}</p>}
              <form className="composer" onSubmit={handlePromptSubmit}>
                <div className="composer-input">
                  <input value={promptInput} onChange={(event) => setPromptInput(event.target.value)}
                    aria-label="Message" placeholder={composerPlaceholder} />
                  <button type="submit" className="button send-button" aria-label="Send message" title="Send message" disabled={!promptInput.trim()}>
                    <ArrowUp size={18} aria-hidden="true" />
                  </button>
                </div>
                <div className="composer-actions">
                  <div className="composer-left">
                    <div className="popover-anchor model-anchor">
                      <button
                        type="button"
                        ref={modelButtonRef}
                        className="button quiet model-trigger"
                        disabled={callLocked}
                        aria-controls="model-picker"
                        aria-haspopup="dialog"
                        aria-expanded={modelPickerOpen}
                        onClick={() => setOpenPopover(modelPickerOpen ? null : "model")}
                      >
                        <Sparkles size={14} aria-hidden="true" />
                        <span className="model-trigger-label">{activeModelLabel(provider, model)}</span>
                        <span className={`status-dot ${providerHasKey(provider) ? "online" : ""}`} aria-hidden="true" />
                        <ChevronDown size={13} aria-hidden="true" />
                      </button>
                      {modelPickerOpen && (
                        <Popover id="model-picker" label="Choose model" className="model-popover" onDismiss={closePopover}>
                          <h2>Model</h2>
                          <div className="model-option-list">
                            {(Object.keys(modelLabels) as ModelProviderKind[]).map((id) => {
                              const selected = provider === id;
                              const ready = providerHasKey(id);
                              return (
                                <button
                                  key={id}
                                  type="button"
                                  className={`feed-option model-option ${selected ? "selected" : ""}`}
                                  onClick={() => {
                                    setProvider(id);
                                    if (!ready) setOpenPopover("settings");
                                  }}
                                >
                                  <span>
                                    <strong>{modelLabels[id].full}</strong>
                                    <small>
                                      {modelLabels[id].vision}
                                      {modelModes[id].provider && !ready ? " · Needs API key" : ""}
                                    </small>
                                  </span>
                                  {selected && <Check size={15} className="feed-check" />}
                                </button>
                              );
                            })}
                          </div>
                          {activePresets.length > 0 && (
                            <div className="model-presets">
                              <span className="model-presets-label">
                                {provider === "openai-astra-webrtc" ? "Delegation model" : "Model ID"}
                              </span>
                              <div className="preset-chips">
                                {activePresets.map((preset) => {
                                  const activePreset = (model.trim() || modelModes[provider].model) === preset;
                                  return (
                                    <button
                                      key={preset}
                                      type="button"
                                      className={`preset-chip ${activePreset ? "active" : ""}`}
                                      onClick={() => {
                                        setModelSettings((prev) => ({
                                          ...prev,
                                          [provider]: { apiKey: prev[provider]?.apiKey ?? selectedKey, model: preset },
                                        }));
                                        closePopover();
                                        modelButtonRef.current?.focus();
                                      }}
                                    >
                                      {preset}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                          {modelModes[provider].provider && !providerHasKey(provider) && (
                            <button
                              type="button"
                              className="button secondary model-key-cta"
                              onClick={() => setOpenPopover("settings")}
                            >
                              Add {agentProviders[modelModes[provider].provider].label} API key…
                            </button>
                          )}
                        </Popover>
                      )}
                    </div>

                    {showAstraCallControl && (
                      <div className="call-controls">
                        <button type="button" className={`button call-button ${callLocked ? "end" : "start"}`}
                          disabled={callState === "ending"} onClick={handleToggleLiveCall}>
                          {callLocked ? <PhoneOff size={15} /> : <Phone size={15} />}
                          <span>{callLabel}</span>
                        </button>
                        {callState === "live" && enableMic && (
                          <button type="button" className={`button icon-button quiet ${micMuted ? "mic-muted" : ""}`}
                            onClick={handleToggleMicMute} aria-pressed={micMuted}
                            aria-label="Mute microphone" title={micMuted ? "Unmute microphone" : "Mute microphone"}>
                            {micMuted ? <MicOff size={16} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="popover-anchor feeds-anchor">
                    <button type="button" ref={feedsButtonRef} className="button quiet feeds-trigger"
                      aria-controls="feed-picker" aria-haspopup="dialog" aria-expanded={feedsOpen}
                      onClick={() => setOpenPopover(feedsOpen ? null : "feeds")}>
                      <Video size={15} aria-hidden="true" />
                      <span>Feeds</span>
                      {feedAttached
                        ? <span className="status-dot online" title="Feed attached" />
                        : <ChevronDown size={13} aria-hidden="true" />}
                    </button>
                    {feedsOpen && (
                      <Popover id="feed-picker" label="Available feeds" className="feeds-popover" onDismiss={closePopover}>
                        <h2>Available feeds</h2>
                        {feeds.length === 0 && (
                          <p className="inspector-note">{isRefreshing ? "Discovering feeds…" : "No online feeds found."}</p>
                        )}
                        {feeds.map(({ server, source }) => {
                          const attached = feedAttached && activeSession?.sourceId === source.id && currentSourceRef.current?.server.url === server.url;
                          return (
                            <button key={`${server.url}:${source.id}`} type="button" className="feed-option"
                              disabled={attached || sourceState === "connecting"} onClick={() => handleAttachFeed(server, source)}>
                              {source.transports.includes("webrtc") ? <Video size={15} /> : <Activity size={15} />}
                              <span>
                                <strong>{source.id === "nasa-live-video" ? "NASA Live" : source.title}</strong>
                                <small>{attached ? "Attached" : server.name}</small>
                              </span>
                              {attached && <Check size={15} className="feed-check" />}
                            </button>
                          );
                        })}
                      </Popover>
                    )}
                  </div>
                </div>
              </form>
            </div>
          </section>
        </section>

        <McpInspector
          visible={view === "mcp-client"}
          servers={servers}
          selectedServer={selectedServer}
          isRefreshing={isRefreshing}
          customUrl={customUrlInput}
          error={inspectorError}
          activeSession={activeSession}
          activeTitle={title}
          appOpen={Boolean(activeAppUi)}
          sourceState={sourceState}
          sourceStats={sourceStats}
          cspProof={cspProof}
          connectPolicy={connectPolicy}
          wireLogs={wireLogs}
          toolResult={toolResult}
          onSelectServer={(url) => {
            setInspectorError(null);
            setSelectedServerUrl(url);
          }}
          onRefresh={() => void refreshServers(serverUrls)}
          onCustomUrlChange={setCustomUrlInput}
          onAddServer={handleAddCustomServer}
          onOpenSource={handleInspectorOpen}
          onCloseSource={handleCloseSource}
          onViewApp={() => {
            setStageCollapsed(false);
            selectView("chat");
          }}
          onCallTool={(server, name) => void handleCallTool(server, name)}
        />
      </main>
    </div>
  );
}
