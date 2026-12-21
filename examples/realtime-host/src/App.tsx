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
  Camera,
  Cpu,
  ExternalLink,
  Lock,
  Radio,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Video,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  type ModelFeedEntry,
  type ModelProviderKind,
} from "./model-bridge";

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
  const [activeAppUi, setActiveAppUi] = useState<UiResourcePayload | null>(null);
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
  const [apiKey, setApiKey] = useState("");
  const [envProviders, setEnvProviders] = useState({ openaiConfigured: false, geminiConfigured: false });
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
  const hostPreviewVideoRef = useRef<HTMLVideoElement | null>(null);
  const appBridgeRef = useRef<AppBridge | null>(null);
  const channelRelayRef = useRef<IframeChannelRelay | null>(null);

  const appendWireLog = useCallback((entry: WireLogEntry) => {
    setWireLogs((prev) => [entry, ...prev].slice(0, 80));
  }, []);

  const modelBridgeRef = useRef<LiveModelBridge | null>(null);
  if (!modelBridgeRef.current) {
    modelBridgeRef.current = new LiveModelBridge({
      onEntry: (entry) => setModelFeed((prev) => [...prev, entry].slice(-80)),
      onStatusChange: (status) => setModelStatus(status),
    });
  }

  useEffect(() => {
    modelBridgeRef.current?.configure({ provider, apiKey, autoReact });
  }, [provider, apiKey, autoReact]);

  const refreshServers = useCallback(
    async (urls: string[]) => {
      setIsRefreshing(true);
      try {
        const results = await Promise.all(urls.map((u) => probeAndConnectServer(u, appendWireLog)));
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

  // Bind host-side raw WebRTC video preview (for inspection even before iframe mounts)
  useEffect(() => {
    if (!activeSession) {
      if (hostPreviewVideoRef.current) hostPreviewVideoRef.current.srcObject = null;
      return;
    }
    const unsub = activeSession.onMediaStream((stream) => {
      if (hostPreviewVideoRef.current) {
        hostPreviewVideoRef.current.srcObject = stream;
        hostPreviewVideoRef.current.play().catch(() => {});
      }
    });
    return unsub;
  }, [activeSession]);

  // Mount official SEP-1865 AppBridge + IframeChannelRelay whenever activeAppUi or activeSession changes
  useEffect(() => {
    if (!activeAppUi || !selectedServer?.client) return;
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
      if (disposed || !iframe.contentWindow || !selectedServer.client) return;

      window.removeEventListener("message", onProxyReady);

      const bridge = new AppBridge(
        selectedServer.client,
        { name: "MCP Realtime Host Playground", version: "0.1.0" },
        { openLinks: {}, serverTools: {}, logging: {} },
      );
      appBridgeRef.current = bridge;

      const transport = new PostMessageTransport(iframe.contentWindow, iframe.contentWindow);
      await bridge.connect(transport);

      // Push single-file MCP App HTML into the double-sandboxed inner iframe
      iframe.contentWindow.postMessage(
        {
          jsonrpc: "2.0",
          method: "ui/notifications/sandbox-resource-ready",
          params: {
            html: activeAppUi.html,
            sandbox: "allow-scripts allow-same-origin allow-forms",
            permissions: activeAppUi.permissions,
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
  }, [activeAppUi, activeSession, iframeKey, sandboxOrigin, selectedServer]);

  // If a session opens AFTER the iframe is already mounted, attach relay immediately
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!activeSession || !activeAppUi || !iframe?.contentWindow) return;
    if (channelRelayRef.current) return;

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

    return () => {
      channelRelayRef.current?.dispose();
      channelRelayRef.current = null;
    };
  }, [activeSession, activeAppUi, sandboxOrigin]);

  const handleCloseChannel = useCallback(async () => {
    channelRelayRef.current?.dispose();
    channelRelayRef.current = null;
    modelBridgeRef.current?.detachSession();
    if (activeSession) {
      await activeSession.close();
      appendWireLog({
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        serverName: selectedServer?.name ?? "host",
        method: `channels/close (${activeSession.sessionId})`,
        direction: "control-http",
        summary: `Closed ${activeSession.transport.toUpperCase()} channel ${activeSession.channelId}`,
      });
    }
    setActiveSession(null);
    setActiveDescriptor(null);
    setChannelState("idle");
    setChannelStats({ messagesIn: 0, messagesOut: 0 });
    setModelStatus("Channel closed");
  }, [activeSession, appendWireLog, selectedServer]);

  const handleOpenChannel = useCallback(
    async (
      server: ConnectedServer,
      descriptor: ChannelDescriptor,
      transport: "websocket" | "webrtc",
    ) => {
      await handleCloseChannel();
      setSelectedServerUrl(server.url);
      setChannelState("connecting");

      try {
        // Load associated SEP-1865 MCP App UI resource if advertised
        if (descriptor.appUri) {
          const uiRes = await readAppUiResource(server, descriptor.appUri);
          setActiveAppUi(uiRes);
          setIframeKey((k) => k + 1);
        } else {
          setActiveAppUi(null);
        }

        const session = await openHostChannel(
          server,
          descriptor,
          transport,
          descriptor.defaultParams,
          appendWireLog,
        );
        setActiveSession(session);
        setActiveDescriptor(descriptor);
        setChannelState(session.state);
        session.onStateChange((next) => setChannelState(next));

        // Dual Fan-Out: attach the exact same Host-Owned session + discovered schema to the Live Model Bridge!
        modelBridgeRef.current?.attachSession(session, descriptor);
      } catch (err) {
        setChannelState("error");
        setModelFeed((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            timestamp: Date.now(),
            role: "system",
            provider,
            text: `Failed to open channel "${descriptor.id}": ${err instanceof Error ? err.message : String(err)}`,
          },
        ]);
      }
    },
    [appendWireLog, handleCloseChannel, provider],
  );

  const handleRunSecurityCamQuickScenario = useCallback(async () => {
    const camServer = servers.find(
      (s) => s.status === "online" && (s.name.includes("security") || s.url.includes("3101")),
    );
    if (!camServer) {
      setModelFeed((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          timestamp: Date.now(),
          role: "system",
          provider,
          text: "Security Cam server (http://localhost:3101/mcp) is offline. Start it with `pnpm start` and click Refresh.",
        },
      ]);
      return;
    }

    const camTool = camServer.tools.find((t) => t.name.includes("connect") || t.name.includes("camera"));
    if (camTool) {
      await invokeServerTool(camServer, camTool.name, {}, appendWireLog).catch(() => {});
    }

    const webrtcChannel =
      camServer.channels.find((c) => c.transports.includes("webrtc")) ?? camServer.channels[0];
    if (!webrtcChannel) {
      setModelFeed((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          timestamp: Date.now(),
          role: "system",
          provider,
          text: `Connected to ${camServer.name}, but no realtime channel was advertised by channels/list.`,
        },
      ]);
      return;
    }

    await handleOpenChannel(
      camServer,
      webrtcChannel,
      webrtcChannel.transports.includes("webrtc") ? "webrtc" : "websocket",
    );

    setTimeout(() => {
      modelBridgeRef.current?.sendUserPrompt(
        "Connect to my security cam feed and tell me what you see.",
      );
    }, 600);
  }, [appendWireLog, handleOpenChannel, provider, servers]);

  const handleCallTool = useCallback(
    async (server: ConnectedServer, toolName: string) => {
      const tool = server.tools.find((t) => t.name === toolName);
      if (!tool) return;
      const res = await invokeServerTool(server, toolName, {}, appendWireLog);
      const uiUri = findUiUriForTool(tool);
      if (uiUri) {
        const uiPayload = await readAppUiResource(server, uiUri);
        setActiveAppUi(uiPayload);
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
    [appendWireLog, provider],
  );

  const handlePromptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = promptInput.trim();
    if (!text) return;
    setPromptInput("");

    // Natural-language trigger for the killer security cam scenario!
    if (
      !activeSession &&
      /security|camera|cam feed|what you see/i.test(text)
    ) {
      await handleRunSecurityCamQuickScenario();
      return;
    }

    await modelBridgeRef.current?.sendUserPrompt(text);
  };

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
          <button className="btn-primary" onClick={handleRunSecurityCamQuickScenario}>
            <Camera size={14} />
            <span>Ask Astra: Security Cam</span>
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
                      onClick={() => handleCallTool(selectedServer, t.name)}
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
                    <video ref={hostPreviewVideoRef} autoPlay playsInline muted className="raw-video" />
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
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value as ModelProviderKind)}
            >
              <option value="mock-astra">Mock Astra / Agent (Zero-Key Local)</option>
              <option value="openai-astra-webrtc">
                GPT-6.3 Astra WebRTC {envProviders.openaiConfigured ? "(Env Key Ready)" : "(Key Needed)"}
              </option>
              <option value="gemini-vision-http">
                Gemini Vision (1-frame HTTP fallback){" "}
                {envProviders.geminiConfigured ? "(Env Key Ready)" : "(Key Needed)"}
              </option>
            </select>

            {provider !== "mock-astra" && (
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={
                  provider === "openai-astra-webrtc"
                    ? "Optional OPENAI_API_KEY override"
                    : "Optional GEMINI_API_KEY override"
                }
              />
            )}

            <div className="row-between small muted">
              <span>{modelStatus}</span>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={autoReact}
                  onChange={(e) => setAutoReact(e.target.checked)}
                />
                Auto-react
              </label>
            </div>
          </div>

          <div className="model-feed">
            {modelFeed.map((item) => (
              <div key={item.id} className={`feed-item ${item.role}`}>
                <div className="feed-meta">
                  <span>{item.role.toUpperCase()}</span>
                  <span>{new Date(item.timestamp).toLocaleTimeString()}</span>
                </div>
                <div className="feed-text">{item.text}</div>
              </div>
            ))}
          </div>

          {/* Quick prompts contextual to active channel */}
          <div className="quick-prompts">
            <button
              type="button"
              className="chip"
              onClick={() =>
                modelBridgeRef.current?.sendUserPrompt(
                  "Connect to my security cam feed and tell me what you see.",
                )
              }
            >
              Tell me what you see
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
            <button type="submit" className="btn-primary">
              <Send size={14} />
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
