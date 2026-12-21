import { IframeChannelRelay } from "@mcp-realtime/ext-channels/app-bridge";
import type { HostChannelSession } from "@mcp-realtime/ext-channels/client";
import type { ChannelDescriptor } from "@mcp-realtime/ext-channels/protocol";
import {
  AppBridge,
  PostMessageTransport,
  type McpUiSandboxProxyReadyNotification,
} from "@modelcontextprotocol/ext-apps/app-bridge";
import {
  Activity,
  Bot,
  Cpu,
  ExternalLink,
  Lock,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Radio,
  RefreshCw,
  Satellite,
  Send,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Video,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  findUiUriForTool,
  invokeServerTool,
  openHostChannel,
  probeAndConnectServer,
  readAppUiResource,
  type ConnectedServer,
  type UiResourcePayload,
  type WireLogEntry,
} from "./mcp-client";
import {
  extractSchemaMessageTypes,
  LiveModelBridge,
  modelModes,
  SECURITY_CAM_PROMPT,
  type LiveCallState,
  type ModelFeedEntry,
  type ModelProviderKind,
} from "./model-bridge";

import { agentProviders } from "./agent-protocol";
import { mergeModelFeed, ModelFeed } from "./ModelFeed";

const PROXY_READY_METHOD: McpUiSandboxProxyReadyNotification["method"] =
  "ui/notifications/sandbox-proxy-ready";

interface CspProofState {
  tested: boolean;
  blocked: boolean;
  fetchBlocked: boolean;
  wsBlocked: boolean;
  detail: string;
  timestamp?: number;
}

export function App() {
  const [sandboxOrigin, setSandboxOrigin] = useState("http://localhost:8081");
  const [serverUrls, setServerUrls] = useState<string[]>([]);
  const [servers, setServers] = useState<ConnectedServer[]>([]);
  const [selectedServerUrl, setSelectedServerUrl] = useState<string>("");
  const [customUrlInput, setCustomUrlInput] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [activeSession, setActiveSession] = useState<HostChannelSession | null>(null);
  const [activeDescriptor, setActiveDescriptor] = useState<ChannelDescriptor | null>(null);
  const [channelState, setChannelState] = useState<string>("idle");
  const [channelStats, setChannelStats] = useState({ messagesIn: 0, messagesOut: 0 });
  const [activeApp, setActiveApp] = useState<{ ui: UiResourcePayload; server: ConnectedServer } | null>(null);
  const activeAppUi = activeApp?.ui;
  const [iframeKey, setIframeKey] = useState(0);

  const [wireLogs, setWireLogs] = useState<WireLogEntry[]>([]);
  const [cspProof, setCspProof] = useState<CspProofState>({
    tested: false,
    blocked: true,
    fetchBlocked: true,
    wsBlocked: true,
    detail: "Sandbox enforces HTTP Content-Security-Policy: connect-src 'none'. Click the exfiltration test button inside any MCP App to verify.",
  });

  const [provider, setProvider] = useState<ModelProviderKind>("mock-astra");
  const [modelSettings, setModelSettings] = useState<Partial<Record<ModelProviderKind, { apiKey: string; model: string }>>>({});
  const keyProvider = provider === "mock-astra" ? "openai-astra-webrtc" : provider;
  const { apiKey, model } = modelSettings[keyProvider] ?? { apiKey: "", model: "" };
  const astraSettings = modelSettings["openai-astra-webrtc"];
  const astraKeyInput = astraSettings?.apiKey ?? modelSettings["openai-agent"]?.apiKey ?? "";
  const astraKey = astraKeyInput.trim();
  const [enableMic, setEnableMic] = useState(true);
  const [micMuted, setMicMuted] = useState(false);
  const [callState, setCallState] = useState<LiveCallState>("idle");
  const callInProgress = callState === "connecting" || callState === "live";
  const [callSeconds, setCallSeconds] = useState(0);
  const [callHasVideo, setCallHasVideo] = useState(false);
  const [channelVideo, setChannelVideo] = useState<{ session: HostChannelSession; stream: MediaStream } | null>(null);
  const activeVideoStream = channelVideo && channelVideo.session === activeSession ? channelVideo.stream : null;
  const [envProviders, setEnvProviders] = useState({
    openaiConfigured: false,
    anthropicConfigured: false,
    geminiConfigured: false,
  });
  const mode = modelModes[provider];
  const serverKeyReady = mode.provider ? envProviders[`${mode.provider}Configured`] : false;
  const [autoReact, setAutoReact] = useState(true);
  const [modelStatus, setModelStatus] = useState("Idle — open a channel to start dual fan-out");
  const [modelFeed, setModelFeed] = useState<ModelFeedEntry[]>([
    {
      id: "welcome",
      timestamp: Date.now(),
      role: "system",
      provider: "mock-astra",
      text: 'Host ready. Connect to a demo server on the left, or click "Ask Astra: Security Cam" to run the end-to-end WebRTC dual fan-out demo.',
    },
  ]);
  const [promptInput, setPromptInput] = useState("");

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const appBridgeRef = useRef<AppBridge | null>(null);
  const channelRelayRef = useRef<IframeChannelRelay | null>(null);

  const serversRef = useRef<ConnectedServer[]>([]);
  const currentChannelRef = useRef<{ session: HostChannelSession; server: ConnectedServer; unsubscribe: () => void } | null>(null);
  const channelRequestRef = useRef(0);
  const openChannelRef = useRef<(
    server: ConnectedServer,
    descriptor: ChannelDescriptor,
    transport: "websocket" | "webrtc",
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<HostChannelSession>>(null);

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
      openChannel: (server, descriptor, transport, params, signal) => {
        if (!openChannelRef.current) throw new Error("Host channel controller is unavailable.");
        return openChannelRef.current(server, descriptor, transport, params, signal);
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
    channelRequestRef.current += 1;
    modelBridgeRef.current?.clearChat();
    modelBridgeRef.current?.detachSession();
    const current = currentChannelRef.current;
    if (current) {
      current.unsubscribe();
      void current.session.close();
      currentChannelRef.current = null;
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
      setChannelStats({ messagesIn: s.messagesIn, messagesOut: s.messagesOut });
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
    const clear = () => setChannelVideo((video) => video?.session === activeSession ? null : video);
    const unsubscribeMedia = activeSession.onMediaStream((stream) => {
      track?.removeEventListener("ended", clear);
      track = stream.getVideoTracks().find((candidate) => candidate.readyState === "live");
      if (!track) return clear();
      track.addEventListener("ended", clear, { once: true });
      setChannelVideo({ session: activeSession, stream });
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

  // Mount official SEP-1865 AppBridge + IframeChannelRelay whenever activeAppUi or activeSession changes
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
      channelRelayRef.current?.dispose();
      channelRelayRef.current = null;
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

      // Attach Host-Owned Channel Relay to the same iframe!
      if (activeSession) {
        channelRelayRef.current?.dispose();
        channelRelayRef.current = new IframeChannelRelay({
          targetWindow: iframe.contentWindow,
          targetOrigin: sandboxOrigin,
          session: activeSession,
          videoFps: 24,
          onHumanSend: (payload) => {
            modelBridgeRef.current?.notifyHumanChannelAction(payload);
          },
          onCspTestResult: (res) => {
            setCspProof({
              tested: true,
              blocked: res.blocked,
              fetchBlocked: res.fetchBlocked,
              wsBlocked: res.wsBlocked,
              detail: res.detail,
              timestamp: res.timestamp,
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

  const closeCurrentChannel = useCallback(async () => {
    channelRelayRef.current?.dispose();
    channelRelayRef.current = null;
    modelBridgeRef.current?.detachSession();
    const current = currentChannelRef.current;
    currentChannelRef.current = null;
    setActiveSession(null);
    setActiveDescriptor(null);
    setActiveApp(null);
    setChannelStats({ messagesIn: 0, messagesOut: 0 });
    if (!current) return;
    current.unsubscribe();
    const { session, server } = current;
    await session.close();
    appendWireLog({
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      serverName: server.name,
      method: `channels/close (${session.sessionId})`,
      direction: "control-http",
      summary: `Closed ${session.transport.toUpperCase()} channel ${session.channelId}`,
    });
  }, [appendWireLog]);

  const handleCloseChannel = useCallback(() => {
    channelRequestRef.current += 1;
    modelBridgeRef.current?.cancelAgentTurns();
    void closeCurrentChannel();
    setChannelState("idle");
    if (!callInProgress) setModelStatus("Channel closed");
  }, [callInProgress, closeCurrentChannel]);

  const openChannel = useCallback(
    async (
      server: ConnectedServer,
      descriptor: ChannelDescriptor,
      transport: "websocket" | "webrtc",
      params: Record<string, unknown>,
      signal?: AbortSignal,
    ) => {
      signal?.throwIfAborted();
      if (!signal) modelBridgeRef.current?.cancelAgentTurns();
      const request = ++channelRequestRef.current;
      const checkRequest = () => {
        signal?.throwIfAborted();
        if (request !== channelRequestRef.current) throw new DOMException("Channel selection changed", "AbortError");
      };
      setSelectedServerUrl(server.url);
      setChannelState("connecting");

      try {
        await closeCurrentChannel();
        checkRequest();
        const ui = descriptor.appUri ? await readAppUiResource(server, descriptor.appUri) : null;
        checkRequest();
        const session = await openHostChannel(server, descriptor, transport, params, appendWireLog);
        try {
          checkRequest();
        } catch (error) {
          await session.close();
          throw error;
        }

        const unsubscribe = session.onStateChange((next) => setChannelState(next));
        currentChannelRef.current = { session, server, unsubscribe };
        setActiveSession(session);
        setActiveDescriptor(descriptor);
        setChannelState(session.state);
        setActiveApp(ui ? { ui, server } : null);
        setIframeKey((k) => k + 1);
        modelBridgeRef.current?.attachSession(session, descriptor);
        return session;
      } catch (error) {
        if (request === channelRequestRef.current) setChannelState(signal?.aborted ? "idle" : "error");
        throw error;
      }
    },
    [appendWireLog, closeCurrentChannel],
  );

  useLayoutEffect(() => {
    openChannelRef.current = openChannel;
  }, [openChannel]);

  const showChannelError = useCallback((error: unknown) => {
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

  const handleOpenChannel = useCallback(
    (server: ConnectedServer, descriptor: ChannelDescriptor, transport: "websocket" | "webrtc") =>
      openChannel(server, descriptor, transport, descriptor.defaultParams ?? {}).catch(showChannelError),
    [openChannel, showChannelError],
  );

  const handleRunSecurityCamQuickScenario = useCallback(async (prompt = SECURITY_CAM_PROMPT) => {
    if (provider !== "mock-astra") {
      await modelBridgeRef.current?.sendUserPrompt(prompt);
      return;
    }
    const camServer = servers.find(
      (server) => server.status === "online" && (server.name.includes("security") || server.url.includes("3101")),
    );
    try {
      if (!camServer) throw new Error("Security Cam server is offline. Start it with `pnpm start` and click Refresh.");
      const channel = camServer.channels.find((item) => item.transports.includes("webrtc"));
      if (!channel) throw new Error(`${camServer.name} did not advertise a WebRTC channel.`);
      if (currentChannelRef.current?.server.url !== camServer.url ||
          currentChannelRef.current.session.channelId !== channel.id) {
        const tool = camServer.tools.find((item) => item.name === "connect_camera_feed");
        if (tool) await invokeServerTool(camServer, tool.name, {}, appendWireLog);
        await openChannel(camServer, channel, "webrtc", channel.defaultParams ?? {});
      }
      await modelBridgeRef.current?.sendUserPrompt(prompt);
    } catch (error) {
      showChannelError(error);
    }
  }, [appendWireLog, openChannel, provider, servers, showChannelError]);

  const handleCallTool = useCallback(
    async (server: ConnectedServer, toolName: string) => {
      const tool = server.tools.find((t) => t.name === toolName);
      if (!tool) return;
      const res = await invokeServerTool(server, toolName, {}, appendWireLog);
      const uiUri = findUiUriForTool(tool);
      if (uiUri) {
        const uiPayload = await readAppUiResource(server, uiUri);
        if (currentChannelRef.current && (currentChannelRef.current.server.url !== server.url ||
            activeAppUi?.uri !== uiUri)) {
          handleCloseChannel();
        }
        setActiveApp({ ui: uiPayload, server });
        setIframeKey((k) => k + 1);
      }
      setModelFeed((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          timestamp: Date.now(),
          role: "system",
          provider,
          text: `Tool ${toolName} returned: ${JSON.stringify(res.content ?? res).slice(0, 240)}`,
        },
      ]);
    },
    [activeAppUi?.uri, appendWireLog, handleCloseChannel, provider],
  );

  const handlePromptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = promptInput.trim();
    if (!text) return;
    setPromptInput("");

    if (provider === "mock-astra" && !activeSession && /security|camera|cam feed|what you see/i.test(text)) {
      await handleRunSecurityCamQuickScenario(text);
      return;
    }

    await modelBridgeRef.current?.sendUserPrompt(text);
  };

  const handleAttachNasaFeed = useCallback(async () => {
    const channelId = "nasa-live-video";
    const server = serversRef.current.find((candidate) => candidate.status === "online" &&
      candidate.channels.some((channel) => channel.id === channelId && channel.transports.includes("webrtc")));
    const channel = server?.channels.find((candidate) => candidate.id === channelId);
    const current = currentChannelRef.current;
    if (server && channel && current?.server.url === server.url &&
        current.session.channelId === channelId && !["closed", "error"].includes(current.session.state)) return;
    try {
      if (!server || !channel) throw new Error("NASA live feed is unavailable. Start the demo servers with pnpm start, then refresh.");
      await openChannel(server, channel, "webrtc", channel.defaultParams ?? {});
    } catch (error) {
      showChannelError(error);
    }
  }, [openChannel, showChannelError]);

  const handleToggleLiveCall = () => {
    const bridge = modelBridgeRef.current;
    if (!bridge || callState === "ending") return;
    if (callInProgress) {
      bridge.endLiveCall();
      return;
    }
    setProvider("openai-astra-webrtc");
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
    if (!url || serverUrls.includes(url)) return;
    const next = [...serverUrls, url];
    setServerUrls(next);
    setCustomUrlInput("");
    await refreshServers(next);
  };

  const sandboxSrc = useMemo(() => {
    const cspParam = activeAppUi?.csp ? `?csp=${encodeURIComponent(JSON.stringify(activeAppUi.csp))}` : "";
    return `${sandboxOrigin}/sandbox.html${cspParam}`;
  }, [activeAppUi?.csp, sandboxOrigin]);

  return (
    <div className="app-shell">
      {/* Top Bar */}
      <header className="topbar">
        <div className="brand">
          <Radio size={18} className="accent" />
          <div>
            <div className="brand-title">MCP Realtime Channels Playground</div>
            <div className="brand-sub">
              Stateless HTTP Control Plane + Host-Owned WS/WebRTC + Locked-Down SEP-1865 Apps
            </div>
          </div>
        </div>

        <div className="server-pills">
          {servers.map((srv) => (
            <button
              key={srv.url}
              className={`pill ${srv.url === selectedServerUrl ? "selected" : ""} ${srv.status}`}
              onClick={() => setSelectedServerUrl(srv.url)}
              title={srv.error ?? srv.url}
            >
              {srv.status === "online" ? <Wifi size={13} /> : <WifiOff size={13} />}
              <span>{srv.name}</span>
              <span className="pill-meta">
                {srv.status === "online" ? `${srv.channels.length} ch` : "offline"}
              </span>
            </button>
          ))}
          <button
            className="btn-ghost"
            onClick={() => refreshServers(serverUrls)}
            disabled={isRefreshing}
            title="Re-probe MCP servers"
          >
            <RefreshCw size={14} className={isRefreshing ? "spin" : ""} />
          </button>
        </div>

        <div className="topbar-actions">
          <button
            type="button"
            className={callInProgress ? "btn-call-end" : "btn-call-start"}
            disabled={callState === "ending"}
            onClick={handleToggleLiveCall}
          >
            {callInProgress ? <PhoneOff size={14} /> : <Phone size={14} />}
            <span>
              {callState === "live" ? `End Call · ${callTime}` :
                callState === "connecting" ? "Cancel Call" :
                callState === "ending" ? "Ending Call…" : "Start Live Call"}
            </span>
          </button>
          {callState === "live" && enableMic && (
            <button
              type="button"
              className={`btn-ghost ${micMuted ? "mic-muted" : ""}`}
              onClick={handleToggleMicMute}
              aria-label={micMuted ? "Unmute microphone" : "Mute microphone"}
            >
              {micMuted ? <MicOff size={14} /> : <Mic size={14} />}
            </button>
          )}
          <button
            type="button"
            className="btn-primary"
            disabled={channelState === "connecting" || (activeSession?.channelId === "nasa-live-video" && channelState === "open")}
            onClick={() => void handleAttachNasaFeed()}
          >
            <Satellite size={14} />
            <span>{activeSession?.channelId === "nasa-live-video" && channelState === "open" ? "NASA Attached" : "Attach NASA Feed"}</span>
          </button>
        </div>
      </header>

      {/* Main 3-Pane Workbench */}
      <main className="workbench">
        {/* LEFT PANE: Stateless Control Plane & Security Proof */}
        <section className="pane pane-left">
          <div className="pane-header">
            <Cpu size={15} />
            <span>MCP Control Plane &amp; CSP Proof</span>
          </div>

          <div className="pane-body">
            {/* CSP Enforcement Badge */}
            <div className={`csp-card ${cspProof.blocked ? "ok" : "warn"}`}>
              <div className="csp-card-header">
                {cspProof.blocked ? <ShieldCheck size={16} /> : <ShieldAlert size={16} />}
                <strong>Iframe Sandbox: connect-src &apos;none&apos;</strong>
                <span className="badge">{cspProof.tested ? "VERIFIED" : "ENFORCED"}</span>
              </div>
              <p className="muted small">{cspProof.detail}</p>
            </div>

            {/* Active Channel Banner */}
            {activeSession && (
              <div className="active-session-card">
                <div className="row-between">
                  <div className="row-gap">
                    <span className={`dot ${channelState}`} />
                    <strong>{activeSession.channelId}</strong>
                    <span className="badge">{activeSession.transport.toUpperCase()}</span>
                  </div>
                  <button className="btn-danger-xs" onClick={handleCloseChannel}>
                    <X size={12} /> Close
                  </button>
                </div>
                <div className="stats-row">
                  <span>Session: {activeSession.sessionId}</span>
                  <span>In: {channelStats.messagesIn}</span>
                  <span>Out: {channelStats.messagesOut}</span>
                </div>
              </div>
            )}

            {/* Discovered Channels */}
            <div className="section-label">
              Channels ({selectedServer?.channels.length ?? 0})
            </div>
            {!selectedServer || selectedServer.status === "offline" ? (
              <div className="empty-box">
                Server offline ({selectedServer?.url ?? "none selected"}). Start demo servers with{" "}
                <code>pnpm start</code>.
              </div>
            ) : selectedServer.channels.length === 0 ? (
              <div className="empty-box">
                No channels returned by <code>channels/list</code>.
              </div>
            ) : (
              selectedServer.channels.map((ch) => (
                <div key={ch.id} className="channel-card">
                  <div className="row-between">
                    <strong>{ch.title}</strong>
                    <span className="badge-subtle">{ch.media.join(" + ")}</span>
                  </div>
                  {ch.description && <p className="muted small">{ch.description}</p>}
                  <div className="channel-meta">
                    <code>{ch.id}</code>
                    {ch.appUri && <code>{ch.appUri}</code>}
                  </div>
                  {(ch.clientMessageSchema || ch.serverMessageSchema) && (
                    <details className="schema-details">
                      <summary>
                        Channel Schemas ({extractSchemaMessageTypes(ch.clientMessageSchema).length} client /{" "}
                        {extractSchemaMessageTypes(ch.serverMessageSchema).length} server ops)
                      </summary>
                      {ch.clientMessageSchema && (
                        <div className="schema-block">
                          <div className="small muted">Client → Server ops:</div>
                          <div className="schema-tags">
                            {extractSchemaMessageTypes(ch.clientMessageSchema).map((op) => (
                              <code key={op}>{op}</code>
                            ))}
                          </div>
                        </div>
                      )}
                      {ch.serverMessageSchema && (
                        <div className="schema-block">
                          <div className="small muted">Server → Host events:</div>
                          <div className="schema-tags">
                            {extractSchemaMessageTypes(ch.serverMessageSchema).map((op) => (
                              <code key={op}>{op}</code>
                            ))}
                          </div>
                        </div>
                      )}
                    </details>
                  )}
                  <div className="btn-row">
                    {ch.transports.map((t: "websocket" | "webrtc") => (
                      <button
                        key={t}
                        className="btn-secondary"
                        onClick={() => handleOpenChannel(selectedServer, ch, t)}
                      >
                        {t === "webrtc" ? <Video size={13} /> : <Activity size={13} />}
                        <span>Open {t.toUpperCase()}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ))
            )}

            {/* Discovered Tools */}
            {selectedServer && selectedServer.tools.length > 0 && (
              <>
                <div className="section-label">Stateless MCP Tools ({selectedServer.tools.length})</div>
                <div className="tool-list">
                  {selectedServer.tools.map((t) => (
                    <button
                      key={t.name}
                      className="tool-chip"
                      onClick={() => void handleCallTool(selectedServer, t.name).catch(showChannelError)}
                      title={t.description}
                    >
                      <Terminal size={12} />
                      <span>{t.name}</span>
                    </button>
                  ))}
                </div>
              </>
            )}

            {/* Add Custom Server */}
            <form className="inline-form" onSubmit={handleAddCustomServer}>
              <input
                value={customUrlInput}
                onChange={(e) => setCustomUrlInput(e.target.value)}
                placeholder="Add MCP URL (http://localhost:3104/mcp)"
              />
              <button type="submit" className="btn-ghost">
                <ExternalLink size={13} />
              </button>
            </form>

            {/* Stateless HTTP + Channel Wire Log */}
            <div className="section-label">Protocol Wire Trace</div>
            <div className="wire-log">
              {wireLogs.map((log) => (
                <div key={log.id} className={`wire-entry ${log.direction}`}>
                  <div className="wire-top">
                    <span className="wire-method">{log.method}</span>
                    <span className="wire-time">
                      {new Date(log.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                  <div className="wire-summary">{log.summary}</div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* CENTER PANE: Sandboxed MCP App Iframe (SEP-1865) */}
        <section className="pane pane-center">
          <div className="pane-header">
            <Lock size={15} />
            <span>
              Sandboxed MCP App <code>&lt;iframe&gt;</code>
              {activeAppUi ? ` — ${activeAppUi.uri}` : ""}
            </span>
            <span className="origin-tag">{sandboxOrigin}</span>
          </div>

          <div className="iframe-stage">
            {activeAppUi ? (
              <iframe
                key={iframeKey}
                ref={iframeRef}
                src={sandboxSrc}
                title="Sandboxed MCP App"
                className="sandbox-iframe"
                sandbox="allow-scripts allow-same-origin allow-forms"
              />
            ) : (
              <div className="stage-placeholder">
                <Lock size={34} className="muted" />
                <h3>Locked-Down MCP App Viewport</h3>
                <p className="muted">
                  Open any channel on the left to mount its <code>ui://</code> MCP App inside the
                  cross-origin sandbox (<code>{sandboxOrigin}</code>) with{" "}
                  <code>connect-src &apos;none&apos;</code>.
                </p>
                {activeSession?.transport === "webrtc" && (
                  <div className="raw-preview-wrap">
                    <div className="small muted">Host-Owned WebRTC Track Preview (no UI resource):</div>
                    <video ref={bindPreview} autoPlay playsInline muted className="raw-video" />
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* RIGHT PANE: Live Multimodal Model / Astra Bridge */}
        <section className="pane pane-right">
          <div className="pane-header">
            <Bot size={15} />
            <span>Live Model / Astra Bridge</span>
          </div>

          <div className="model-controls">
            <label className="model-field">
              <span>Model Bridge</span>
              <select value={provider} onChange={(e) => setProvider(e.target.value as ModelProviderKind)}>
                {Object.entries(modelModes).map(([id, option]) => (
                  <option key={id} value={id}>{option.label}</option>
                ))}
              </select>
            </label>

            <div className="provider-readiness" aria-label="Server key readiness">
              {Object.entries(agentProviders).map(([id, option]) => {
                const ready = envProviders[`${id as keyof typeof agentProviders}Configured`];
                return <span key={id} className={ready ? "key-ready" : ""} title={option.key}>
                  {option.label} {ready ? "ready" : "key unset"}
                </span>;
              })}
            </div>

            <div className="model-fields">
              {mode.provider && (
                <label className="model-field">
                  <span>{provider === "openai-astra-webrtc" ? "Delegation model" : "Model ID"}</span>
                  <input
                    value={model}
                    placeholder={mode.model}
                    disabled={callInProgress}
                    onChange={(e) => {
                      const value = e.target.value;
                      const key = provider === "openai-astra-webrtc" ? astraKeyInput : apiKey;
                      setModelSettings((prev) => ({ ...prev, [provider]: { apiKey: key, model: value } }));
                    }}
                    onBlur={() => modelBridgeRef.current?.activateLive()}
                  />
                </label>
              )}
              <label className="model-field">
                <span>{keyProvider === "openai-astra-webrtc" ? "OpenAI API Key" : "API Key"}</span>
                <input
                  type="password"
                  autoComplete="off"
                  value={keyProvider === "openai-astra-webrtc" ? astraKeyInput : apiKey}
                  disabled={callInProgress}
                  onChange={(e) => {
                    const value = e.target.value;
                    setModelSettings((prev) => ({ ...prev, [keyProvider]: { apiKey: value, model } }));
                  }}
                  onBlur={() => modelBridgeRef.current?.activateLive()}
                  placeholder={provider === "gemini-live-ws" ? "Browser key for Live" : "Optional override"}
                />
              </label>
            </div>

            <div className="model-options">
              <label className="checkbox-row">
                <input type="checkbox" checked={autoReact} onChange={(e) => setAutoReact(e.target.checked)} />
                Auto-react
              </label>
              {provider === "openai-astra-webrtc" && (
                <label className="checkbox-row">
                  <input type="checkbox" checked={enableMic} disabled={callInProgress} onChange={(e) => setEnableMic(e.target.checked)} />
                  Enable Mic
                </label>
              )}
              <button type="button" className="btn-ghost clear-chat" onClick={() => {
                modelBridgeRef.current?.clearChat(true);
                setModelFeed([]);
              }}>
                Clear Chat
              </button>
            </div>
            {activeVideoStream && (
              <div className="live-pip-row">
                <div className="live-pip-square">
                  <video ref={bindPreview} autoPlay muted playsInline className="live-pip-video" />
                  <span className={`live-pip-badge ${callHasVideo ? "streaming" : ""}`}>
                    {callHasVideo ? "Sharing to Astra" : "Feed preview"}
                  </span>
                  <button
                    type="button"
                    className="live-pip-close"
                    onClick={handleCloseChannel}
                    aria-label="Detach live video feed"
                  >
                    <X size={12} />
                  </button>
                </div>
                <div className="live-pip-info">
                  <strong>{activeDescriptor?.title ?? activeSession?.channelId}</strong>
                  {callHasVideo && <span className="muted">Ask Astra, “Can you see this?”</span>}
                </div>
              </div>
            )}

            <p className="small muted" role="status">{modelStatus}</p>
          </div>

          <ModelFeed entries={modelFeed} />

          {/* Quick prompts contextual to active channel */}
          <div className="quick-prompts">
            <button
              type="button"
              className="chip"
              onClick={() => void handleRunSecurityCamQuickScenario()}
            >
              Security Cam: What do you see?
            </button>
            <button
              type="button"
              className="chip"
              onClick={() =>
                modelBridgeRef.current?.sendUserPrompt("Pan left and toggle the spotlight.")
              }
            >
              Pan left + spotlight
            </button>
            <button
              type="button"
              className="chip"
              onClick={() =>
                modelBridgeRef.current?.sendUserPrompt(
                  "Add a Redis cache and Postgres database and connect them to the API.",
                )
              }
            >
              + Cache &amp; DB
            </button>
            <button
              type="button"
              className="chip"
              onClick={() =>
                modelBridgeRef.current?.sendUserPrompt("Hit E-STOP immediately!")
              }
            >
              Trigger E-STOP
            </button>
          </div>

          <form className="prompt-bar" onSubmit={handlePromptSubmit}>
            <input
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              placeholder={
                activeDescriptor?.modelHints?.samplePrompt ??
                'Ask Astra: "Connect to my security cam feed and tell me what you see"'
              }
            />
            <button type="submit" className="btn-primary" aria-label="Send prompt">
              <Send size={14} />
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
