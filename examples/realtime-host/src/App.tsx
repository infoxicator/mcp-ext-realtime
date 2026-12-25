import { RealtimeAppRelay } from "@mcp-realtime/ext-realtime/app-bridge";
import type { RealtimeConnection } from "@mcp-realtime/ext-realtime/client";
import type { ObservationContent, RealtimeProfile, RealtimeSource } from "@mcp-realtime/ext-realtime/protocol";
import {
  AppBridge,
  PostMessageTransport,
  type McpUiSandboxProxyReadyNotification,
  type McpUiToolResultNotification,
} from "@modelcontextprotocol/ext-apps/app-bridge";
import {
  Activity,
  ArrowUp,
  Check,
  ChevronDown,
  Lock,
  Maximize2,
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
  Volume2,
  X,
} from "lucide-react";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CallToolResult, Tool } from "@modelcontextprotocol/client";
import {
  findUiUriForTool,
  invokeServerTool,
  onlyAppUri,
  probeAndConnectServer,
  readAppUiResource,
  type ConnectedServer,
  type UiResourcePayload,
  type WireLogEntry,
} from "./mcp-client";
import {
  AUTOMATIC_INTERVAL_MS,
  LiveModelBridge,
  modelModes,
  type LiveCallState,
  type ModelFeedEntry,
  type ModelProviderKind,
} from "./model-bridge";
import { appPrompt } from "./model-context";

import { agentProviders } from "./agent-protocol";
import { mergeModelFeed, ModelFeed } from "./ModelFeed";
import { McpInspector, type CspProofState, type ToolResult } from "./McpInspector";
import { activeModelLabel, modelLabels, ModelSettings, providerModelPresets } from "./ModelSettings";
import { Popover } from "./Popover";
import { ConsentDialog } from "./ConsentDialog";
import { LiveBar } from "./LiveBar";
import { FollowedBar } from "./FollowedBar";
import { FollowedSources, type Followed } from "./followed";
import { Compare } from "./Compare";
import { offeredWays, type StateWay } from "@mcp-realtime/state-compare";
import { STATE_WAY_LABELS, type ModelState, SourceController, type ConsentRequest, type SourceState } from "./sources";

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
interface ActiveApp {
  ui: UiResourcePayload;
  server: ConnectedServer;
  title?: string;
  /** Missing when the user opened a source by hand. */
  call?: { args: Record<string, unknown>; result: CallToolResult };
}

async function getMicrophone(): Promise<MediaStreamTrack> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("It needs HTTPS or localhost.");
  return (await navigator.mediaDevices.getUserMedia({ audio: true })).getAudioTracks()[0];
}

export function App() {
  const [view, setView] = useState<View>("chat");
  const [openPopover, setOpenPopover] = useState<"settings" | "call-key" | "feeds" | "model" | null>(null);
  const closePopover = useCallback(() => setOpenPopover(null), []);
  const settingsOpen = openPopover === "settings" || openPopover === "call-key";
  const feedsOpen = openPopover === "feeds";
  const modelPickerOpen = openPopover === "model";
  const [stageCollapsed, setStageCollapsed] = useState(false);
  /** Shows both ways to give a model the live state of the open source, below its App. */
  const [comparing, setComparing] = useState(false);
  /** Opened from a link to one App. The chat is out of the way until the person wants it. */
  const [appOnly, setAppOnly] = useState(() => new URLSearchParams(location.search).has("open"));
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

  const [live, setLive] = useState<SourceState>({ status: "idle" });
  const activeSession = live.status === "open" ? live.connection ?? null : null;
  const modelState = live.status === "open" ? live.model : undefined;
  const [stateWay, setStateWay] = useState<StateWay>("resource");
  const stateUsedRef = useRef<(() => void) | null>(null);
  const [consent, setConsent] = useState<{ request: ConsentRequest; answer: (agreed: boolean) => void } | null>(null);
  const [observation, setObservation] = useState<{ from: ModelState; content: ObservationContent[] } | null>(null);
  const [appDataFrom, setAppDataFrom] = useState<RealtimeConnection | null>(null);
  const [sharing, setSharing] = useState(!appOnly);
  const [soundOn, setSoundOn] = useState(true);
  const [sourceStats, setSourceStats] = useState({ messagesIn: 0, messagesOut: 0 });
  const [activeApp, setActiveApp] = useState<ActiveApp | null>(null);
  const activeAppUi = activeApp?.ui;
  const [iframeKey, setIframeKey] = useState(0);
  const [appReady, setAppReady] = useState(false);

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
  const [sourceMedia, setSourceMedia] = useState<{ session: RealtimeConnection; stream: MediaStream; video: boolean; audio: boolean } | null>(null);
  const activeStream = sourceMedia && sourceMedia.session === activeSession ? sourceMedia : null;
  const activeVideoStream = activeStream?.video ? activeStream.stream : null;
  const activeAudioStream = activeStream?.audio ? activeStream.stream : null;
  const [envProviders, setEnvProviders] = useState({
    openaiConfigured: false,
    anthropicConfigured: false,
    geminiConfigured: false,
    scripted: false,
  });
  const mode = modelModes[provider];
  const serverKeyReady = mode.provider ? envProviders[`${mode.provider}Configured`] : false;
  const [autoReact, setAutoReact] = useState(false);
  const [autoIntervalMs, setAutoIntervalMs] = useState(AUTOMATIC_INTERVAL_MS);
  const [modelStatus, setModelStatus] = useState("Ready");
  const [modelFeed, setModelFeed] = useState<ModelFeedEntry[]>([]);
  const [promptInput, setPromptInput] = useState("");
  /** An App asked the model for something, which may take more than one turn. */
  const [appAsked, setAppAsked] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const appBridgeRef = useRef<AppBridge | null>(null);

  const serversRef = useRef<ConnectedServer[]>([]);
  const activeAppRef = useRef<ActiveApp | null>(null);
  const appendWireLog = useCallback((entry: WireLogEntry) => {
    setWireLogs((prev) => [entry, ...prev].slice(0, 80));
  }, []);

  const showNotice = useCallback((error: unknown) => {
    if (error instanceof DOMException && error.name === "AbortError") return;
    const text = error instanceof Error ? error.message : String(error);
    setModelFeed((prev) => [...prev, { id: crypto.randomUUID(), timestamp: Date.now(), role: "system", provider: "mock-astra", text }]);
  }, []);

  // Without the chat, no model runs here, so none gets anything until the person shows the chat and allows it.
  const appOnlyRef = useRef(appOnly);
  appOnlyRef.current = appOnly;
  const [followed, setFollowed] = useState<Followed[]>([]);
  const lastConsentRef = useRef<Promise<unknown>>(Promise.resolve());
  /** One question at a time, because there is one dialog. */
  const askConsent = useCallback((request: ConsentRequest, signal: AbortSignal) => {
    const answer = lastConsentRef.current.catch(() => {}).then(() => new Promise<boolean>((resolve, reject) => {
      signal.throwIfAborted();
      const finish = () => {
        signal.removeEventListener("abort", onAbort);
        setConsent(null);
      };
      const onAbort = () => { finish(); reject(signal.reason); };
      signal.addEventListener("abort", onAbort, { once: true });
      setConsent({ request, answer: (agreed) => {
        finish();
        if (agreed && request.kind === "connect") setSharing(!appOnlyRef.current);
        resolve(agreed);
      } });
    }));
    lastConsentRef.current = answer;
    return answer;
  }, []);

  const followedRef = useRef<FollowedSources | null>(null);
  if (!followedRef.current) {
    followedRef.current = new FollowedSources({ servers: () => serversRef.current, consent: askConsent, onChange: setFollowed,
      withheld: (server) => modelBridgeRef.current?.withheld(server) });
  }

  const modelBridgeRef = useRef<LiveModelBridge | null>(null);
  const sourcesRef = useRef<SourceController | null>(null);
  if (!sourcesRef.current) {
    sourcesRef.current = new SourceController({
      consent: askConsent,
      getMicrophone,
      onNotice: showNotice,
      onChange: (state) => {
        setLive(state);
        const bridge = modelBridgeRef.current;
        if (state.status === "open") {
          bridge?.attach(state);
        } else {
          bridge?.detach(state.status === "ended" ? state.reason : "");
        }
        if (state.status === "connecting") return;
        appendWireLog({
          id: crypto.randomUUID(), timestamp: Date.now(), serverName: state.status === "idle" ? "host" : state.server.name,
          method: state.status === "open" ? `${state.connection ? "realtime/open" : "subscribed"} (${state.source.id})` : `connection ${state.status === "ended" ? "ended" : "closed"}`,
          direction: state.status !== "open" || !state.connection ? "control-http" : state.connection.profile === "webrtc" ? "realtime-webrtc" : "realtime-ws",
          summary: state.status === "open"
            ? [state.connection ? `The host owns ${state.connection.connectionId} over ${state.connection.profile}` : "No realtime connection",
              state.sendingMicrophone && "it sends the microphone", state.model && `the model's live state comes from ${STATE_WAY_LABELS[state.model.way]}`].filter(Boolean).join(", ")
            : state.status === "ended" ? state.reason : "Nothing is received or sent",
        });
      },
    });
  }
  const handleToolResultRef = useRef<((server: ConnectedServer, tool: Tool, args: Record<string, unknown>, result: CallToolResult, signal?: AbortSignal) => Promise<string | undefined>)>(null);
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
      onStateUsed: () => stateUsedRef.current?.(),
      getServers: () => serversRef.current,
      hostTools: () => followedRef.current!.tools(),
      callTool: ({ server, tool }, args) => invokeServerTool(server, tool.name, args, "model", appendWireLog),
      onToolResult: async ({ server, tool }, args, result, signal) => handleToolResultRef.current?.(server, tool, args, result, signal),
    });
  }

  const modelApiKey = provider === "openai-astra-webrtc" ? astraKey : provider === "mock-astra" ? "" : apiKey;
  useEffect(() => {
    modelBridgeRef.current?.configure({
      provider, apiKey: modelApiKey, model: provider === "mock-astra" ? "" : model,
      autoReact, autoIntervalMs, enableMic: provider === "openai-astra-webrtc" && enableMic, serverKeyReady, scripted: envProviders.scripted,
    });
  }, [provider, modelApiKey, model, autoReact, autoIntervalMs, enableMic, serverKeyReady, envProviders.scripted]);

  useEffect(() => {
    modelBridgeRef.current?.activateLive();
  }, [provider, enableMic, serverKeyReady]);

  useEffect(() => {
    const leave = () => {
      modelBridgeRef.current?.clearChat();
      void sourcesRef.current?.close();
      void followedRef.current?.close();
    };
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, []);

  useEffect(() => modelBridgeRef.current?.setSharing(sharing), [sharing]);
  useEffect(() => { void sourcesRef.current?.setStateWay(stateWay); }, [stateWay]);

  const refreshServers = useCallback(
    async (urls: string[]) => {
      setIsRefreshing(true);
      try {
        const results = await Promise.all(urls.map((u) => probeAndConnectServer(u, appendWireLog)));
        serversRef.current = results;
        setServers(results);
        modelBridgeRef.current?.updateTools();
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
    let tracks: MediaStreamTrack[] = [];
    const update = () => {
      const stream = activeSession.mediaStream;
      for (const track of tracks) track.removeEventListener("ended", update);
      tracks = stream?.getTracks().filter(({ readyState }) => readyState === "live") ?? [];
      for (const track of tracks) track.addEventListener("ended", update);
      setSourceMedia(stream && {
        session: activeSession, stream,
        video: tracks.some(({ kind }) => kind === "video"), audio: tracks.some(({ kind }) => kind === "audio"),
      });
    };
    const removeMedia = activeSession.onMediaStream(update);
    // Only that it arrives. The content is between the server and its App.
    const showAppData = () => setAppDataFrom(activeSession);
    const removeApp = activeSession.onApp(showAppData);
    const removeBinary = activeSession.onBinary(showAppData);
    if (activeSession.getStats().messagesIn > (activeSession.observation ? 1 : 0)) showAppData();
    return () => {
      for (const track of tracks) track.removeEventListener("ended", update);
      removeMedia();
      removeApp();
      removeBinary();
      setAppDataFrom(null);
      setSourceMedia(null);
    };
  }, [activeSession]);

  useEffect(() => {
    if (!modelState) return;
    const { state } = modelState;
    const show = () => { if (state.observation) setObservation({ from: modelState, content: state.observation.content }); };
    show();
    return state.onObservation(show);
  }, [modelState]);

  const bindPreview = useCallback((video: HTMLVideoElement | null) => {
    if (!video) return;
    video.srcObject = activeVideoStream;
    if (activeVideoStream) void video.play().catch(() => {});
    return () => { video.srcObject = null; };
  }, [activeVideoStream]);

  const bindAudio = useCallback((audio: HTMLAudioElement | null) => {
    if (!audio) return;
    audio.srcObject = activeAudioStream;
    if (activeAudioStream) void audio.play().catch(() => setSoundOn(false));
    return () => { audio.srcObject = null; };
  }, [activeAudioStream]);

  // Mount the official SEP-1865 AppBridge
  useLayoutEffect(() => {
    if (!activeApp?.server.client) return;
    const { ui, server, call } = activeApp;
    const client = server.client;
    if (!client) return;
    const iframe = iframeRef.current;
    if (!iframe) return;

    let disposed = false;

    const cleanup = () => {
      disposed = true;
      setAppReady(false);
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
        { openLinks: {}, serverTools: {}, logging: {}, message: { text: {} } },
      );
      appBridgeRef.current = bridge;
      if (call) {
        bridge.oninitialized = () => {
          void bridge.sendToolInput({ arguments: call.args });
          void bridge.sendToolResult(call.result as McpUiToolResultNotification["params"]);
        };
      }

      bridge.onmessage = async ({ content }) => {
        const prompt = appPrompt(server.name, content);
        if (!prompt) return { isError: true };
        // The App gets its answer now. The chat shows the message and what the model does with it.
        void modelBridgeRef.current?.sendUserPrompt(prompt);
        setAppAsked(true);
        return {};
      };

      const transport = new PostMessageTransport(iframe.contentWindow, iframe.contentWindow);
      await bridge.connect(transport);
      if (disposed) return;
      // The bridge forwards an App's requests to its server. A result can refer to a source here too.
      bridge.oncalltool = async ({ name, arguments: args = {} }) => {
        const result = await invokeServerTool(server, name, args, "app", appendWireLog);
        void sourcesRef.current?.follow(server, result).catch(showNotice);
        return result;
      };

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

      setAppReady(true);
    };

    window.addEventListener("message", onProxyReady);
    return () => {
      window.removeEventListener("message", onProxyReady);
      cleanup();
    };
  }, [activeApp, appendWireLog, iframeKey, sandboxOrigin, showNotice]);

  // Pass the connection to the App, but never to an App of another server.
  const relaySession = live.status === "open" && live.server.url === activeApp?.server.url ? live.connection : null;
  useEffect(() => {
    const targetWindow = iframeRef.current?.contentWindow;
    if (!appReady || !relaySession || !targetWindow) return;
    const relay = new RealtimeAppRelay({
      targetWindow, targetOrigin: sandboxOrigin, connection: relaySession, videoFps: 24,
      onCspTestResult: ({ blocked, fetchBlocked, wsBlocked, detail }) => setCspProof({ tested: true, blocked, fetchBlocked, wsBlocked, detail }),
    });
    // The relay tells the App that the connection ended before this runs.
    return () => relay.dispose();
  }, [appReady, relaySession, sandboxOrigin]);

  const mountApp = useCallback((app: ActiveApp) => {
    setAppAsked(false);
    setActiveApp(app);
    setStageCollapsed(false);
    setCspProof(initialCspProof);
    setIframeKey((key) => key + 1);
  }, []);

  /** Closes the connection. The App and the conversation stay. */
  const handleDisconnect = useCallback(() => {
    modelBridgeRef.current?.cancelAgentTurns();
    void sourcesRef.current?.close();
  }, []);

  const handleCloseStage = useCallback(() => {
    handleDisconnect();
    setActiveApp(null);
    setComparing(false);
    setCspProof(initialCspProof);
  }, [handleDisconnect]);

  /** The user chose this source, so there is nothing to ask except about the microphone. */
  const openSource = useCallback(async (
    server: ConnectedServer, source: RealtimeSource, { profile, stateOnly }: { profile?: RealtimeProfile; stateOnly?: boolean } = {},
  ) => {
    modelBridgeRef.current?.cancelAgentTurns();
    setSelectedServerUrl(server.url);
    await sourcesRef.current!.open(server, source.id, { profile, stateOnly });
    // An App has nothing to show without the connection.
    if (stateOnly) return setActiveApp(null);
    const uri = onlyAppUri(server);
    if (activeAppRef.current?.server.url === server.url) setStageCollapsed(false);
    else if (uri) mountApp({ ui: await readAppUiResource(server, uri), server });
    else setActiveApp(null);
  }, [mountApp]);

  /** The same for a tool that the model called and one that the user ran. */
  const handleToolResult = useCallback(async (
    server: ConnectedServer, tool: Tool, args: Record<string, unknown>, result: CallToolResult, signal?: AbortSignal,
  ) => {
    const uri = result.isError ? undefined : findUiUriForTool(tool);
    if (uri) {
      try {
        mountApp({ ui: await readAppUiResource(server, uri), server, title: tool.title ?? tool.name, call: { args, result } });
      } catch (error) {
        showNotice(error);
      }
    }
    return sourcesRef.current!.follow(server, result, signal);
  }, [mountApp, showNotice]);

  useLayoutEffect(() => {
    handleToolResultRef.current = handleToolResult;
    activeAppRef.current = activeApp;
  }, [activeApp, handleToolResult]);

  const handleReopen = useCallback(() => {
    void sourcesRef.current?.reopen().catch(showNotice);
  }, [showNotice]);

  const handleCallTool = useCallback(
    async (server: ConnectedServer, toolName: string, args: Record<string, unknown> = {}) => {
      const tool = server.tools.find((t) => t.name === toolName);
      if (!tool) return;
      setToolResult({ name: toolName, status: "running" });
      try {
        const value = await invokeServerTool(server, toolName, args, "user", appendWireLog);
        setToolResult({ name: toolName, status: "done", value });
        await handleToolResult(server, tool, args, value);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setToolResult({ name: toolName, status: "error", message: error instanceof Error ? error.message : String(error) });
      }
    },
    [appendWireLog, handleToolResult],
  );

  // `?open=<tool>` shows the App of one tool. A link can come from anywhere, so this runs only tools that change nothing.
  const linkOpened = useRef(false);
  useEffect(() => {
    const name = new URLSearchParams(location.search).get("open");
    if (!name || linkOpened.current || !servers.length) return;
    linkOpened.current = true;
    const found = servers.flatMap((server) => server.tools.map((tool) => ({ server, tool })))
      .find(({ tool }) => tool.name === name && tool.annotations?.readOnlyHint && findUiUriForTool(tool));
    if (found) return void handleCallTool(found.server, name);
    setAppOnly(false);
    showNotice(new Error(`No connected server has an App to open with “${name}”.`));
  }, [servers, handleCallTool, showNotice]);

  const handlePromptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = promptInput.trim();
    if (!text) return;
    setPromptInput("");

    await modelBridgeRef.current?.sendUserPrompt(text);
  };

  const feeds = useMemo(() => servers
    .filter((server) => server.status === "online")
    .flatMap((server) => server.sources
      .filter((source) => source.profiles.length > 0)
      .map((source) => ({ server, source }))),
  [servers]);

  const handleAttachFeed = (server: ConnectedServer, source: RealtimeSource, { stateOnly = false, compare = false } = {}) => {
    closePopover();
    setComparing(compare);
    if (compare) setStageCollapsed(false);
    feedsButtonRef.current?.focus();
    void openSource(server, source, { stateOnly }).catch(showNotice);
  };

  const handleInspectorOpen = (server: ConnectedServer, source: RealtimeSource, profile: RealtimeProfile) => {
    setInspectorError(null);
    void openSource(server, source, { profile }).catch((error: unknown) => {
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
      autoIntervalMs,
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

  const stageAvailable = Boolean(activeAppUi || live.status === "open");
  const stageVisible = stageAvailable && !stageCollapsed;
  const canCompare = live.status === "open" && offeredWays(live.source).length === 2;
  const compareVisible = canCompare && comparing && view === "chat" && stageVisible;
  const observed = observation && observation.from === modelState ? observation.content : null;
  const stateFrom = modelState && STATE_WAY_LABELS[modelState.way];
  const receiving = [activeVideoStream && "video", activeAudioStream && "audio", observed && `live state (${stateFrom})`,
    activeSession && appDataFrom === activeSession && "app data"].filter((part) => typeof part === "string");
  const sharedWithModel = modelShare(provider, { state: Boolean(observed), video: Boolean(activeVideoStream), audio: Boolean(activeAudioStream), callLive: callState === "live" });
  const title = (live.status === "idle" ? activeApp?.title : live.source.title) ?? "MCP App";
  const selectedKey = keyProvider === "openai-astra-webrtc" ? astraKeyInput : apiKey;
  const settingsServerKeyReady = keyProvider === "openai-astra-webrtc" ? envProviders.openaiConfigured : serverKeyReady;
  const apiKeyLabel = `${agentProviders[modelModes[keyProvider].provider].label} API Key`;
  const feedAttached = live.status === "open";
  const connectPolicy = activeAppUi?.csp?.connectDomains?.length ? "Custom connect-src" : "connect-src 'none'";
  const callLabel = callState === "live" ? `End Call · ${callTime}`
    : callState === "connecting" ? "Cancel Call"
    : callState === "ending" ? "Ending Call…" : "Start Call";
  /** What the person has to do before a model can go on with what an App asked for. */
  const nextStep = live.status !== "open" ? null : provider === "mock-astra" && !envProviders.scripted ? "model" : modelState && !autoReact && sharing ? "follow" : null;
  const showModelStatus = modelStatus !== "Ready" && modelStatus !== "Live call · Speak to Astra";

  const handleNewChat = useCallback(() => {
    modelBridgeRef.current?.clearChat(true);
    setModelFeed([]);
    setPromptInput("");
    setAppAsked(false);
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
                  autoIntervalMs={autoIntervalMs}
                  stateWay={stateWay}
                  onStateWayChange={setStateWay}
                  onProviderChange={setProvider}
                  onKeyChange={(value) => setModelSettings((prev) => ({ ...prev, [keyProvider]: { apiKey: value, model: prev[keyProvider]?.model ?? "" } }))}
                  onModelChange={(value) => setModelSettings((prev) => ({ ...prev, [provider]: { apiKey: prev[provider]?.apiKey ?? selectedKey, model: value } }))}
                  onActivateLive={() => modelBridgeRef.current?.activateLive()}
                  onEnableMicChange={setEnableMic}
                  onAutoReactChange={setAutoReact}
                  onAutoIntervalChange={setAutoIntervalMs}
                  onClearChat={handleNewChat}
                />
              </Popover>
            )}
          </div>
        </div>
      </header>

      <LiveBar state={live} receiving={receiving} sharedWithModel={sharedWithModel} sharing={sharing} modelInUse={!appOnly}
        hasAudio={Boolean(activeAudioStream)} soundOn={soundOn}
        comparing={canCompare ? compareVisible : undefined} onCompare={() => {
          setComparing(!compareVisible);
          if (compareVisible) return;
          setStageCollapsed(false);
          selectView("chat");
        }}
        onSharingChange={setSharing} onSoundChange={setSoundOn}
        onStopMicrophone={() => sourcesRef.current?.stopMicrophone()} onReopen={handleReopen} onClose={handleDisconnect}
        onConnect={() => { if (live.status === "open") void openSource(live.server, live.source).catch(showNotice); }} />
      <FollowedBar followed={followed} onStop={(name) => void followedRef.current?.stop(name)} />
      {activeAudioStream && <audio ref={bindAudio} autoPlay muted={!soundOn} />}
      {consent && <ConsentDialog key={consent.request.kind} request={consent.request} modelInUse={!appOnly} onAnswer={consent.answer} />}

      <main className="host-main">
        <section id="chat-view" aria-label="Chat" className={`chat-view ${appOnly && stageAvailable ? "app-only" : stageVisible ? "split-view" : ""}`} hidden={view === "mcp-client"}>
          {/* Keep the same iframe node attached across view and stage visibility changes. */}
          <section id="app-stage" className={`app-stage ${compareVisible ? "comparing" : ""}`} aria-label="App stage" hidden={!stageVisible}>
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
              {appOnly && <button type="button" className="button quiet" onClick={() => setAppOnly(false)}>Show chat</button>}
              <button type="button" className="button icon-button quiet" aria-label="Close app and source" title="Close app and source" onClick={handleCloseStage}>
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
                <LiveState source={live.status === "open" ? live.source : undefined} content={observed} />
              )}
            </div>
            {compareVisible && live.status === "open" && (
              <Compare live={live} sharing={sharing} modelLabel={activeModelLabel(provider, model)} stateUsedRef={stateUsedRef}
                onClose={() => setComparing(false)}
                ask={(question, state, signal) => modelBridgeRef.current!.ask(question, state, signal)} />
            )}
          </section>

          <section className="chat-column" aria-label="Conversation" hidden={appOnly && stageAvailable}>
            {stageAvailable && (
              <div className="chat-toolbar">
                <button type="button" className="button quiet stage-toggle" aria-controls="app-stage"
                  aria-expanded={stageVisible} onClick={() => setStageCollapsed(!stageCollapsed)}>
                  {stageVisible ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
                  <span>{stageVisible ? "Hide stage" : "Show stage"}</span>
                </button>
              </div>
            )}

            {activeVideoStream && !stageVisible && (
              <div className="live-pip-row">
                <div className="live-pip-square">
                  <video ref={bindPreview} autoPlay muted playsInline className="live-pip-video" aria-label={title} />
                  {callHasVideo && (
                    <span className="live-pip-badge" title="Streaming to Astra">
                      <span className="status-dot online" aria-hidden="true" /> Live
                    </span>
                  )}
                  <button type="button" className="button live-pip-close" onClick={() => setStageCollapsed(false)}
                    aria-label="Show the stage" title="Show the stage">
                    <Maximize2 size={13} aria-hidden="true" />
                  </button>
                  <span className="live-pip-title" title={title}>{title}</span>
                </div>
              </div>
            )}

            <ModelFeed entries={modelFeed} visible={view === "chat"} emptyTitle={callState === "live" ? "You’re on a call" : "Start a conversation"}
              emptyMessage={callState === "live"
                ? (enableMic ? "Speak to Astra or type a message." : "Type a message to Astra.")
                : feedAttached ? "Ask about what is live, or what you see on the stage." : "Open a live feed, choose a model, or type a message."}
            />

            <div className="composer-dock">
              {appAsked && nextStep && (
                <div className="next-step" role="status">
                  <p>{nextStep === "model" ? "The App asked a model for help, and Mock is not one." : "The model answered once. To keep up with what happens, it has to run when the live state changes."}</p>
                  <button type="button" className="button secondary" onClick={() => {
                    if (nextStep === "model") return setOpenPopover("model");
                    setAutoIntervalMs(0);
                    setAutoReact(true);
                  }}>{nextStep === "model" ? "Choose a model" : "Let it follow"}</button>
                  <button type="button" className="button icon-button quiet" aria-label="Dismiss" onClick={() => setAppAsked(false)}><X size={14} aria-hidden="true" /></button>
                </div>
              )}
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
                        {provider !== "mock-astra" && <span className={`status-dot ${providerHasKey(provider) ? "online" : ""}`} aria-hidden="true" />}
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
                        <h2>Live feeds</h2>
                        {feeds.length === 0 && (
                          <p className="inspector-note">{isRefreshing ? "Discovering feeds…" : "No online feeds found."}</p>
                        )}
                        {feeds.map(({ server, source }) => {
                          const following = followed.find((one) => one.server.url === server.url && one.source.id === source.id);
                          const attached = live.status === "open" && live.source.id === source.id && live.server.url === server.url;
                          const offered = offeredWays(source);
                          return (
                            <div key={`${server.url}:${source.id}`} className={`feed-row ${attached ? "attached" : ""}`}>
                              <button type="button" className="feed-option" title={source.description}
                                disabled={(attached && Boolean(activeSession)) || live.status === "connecting"} onClick={() => handleAttachFeed(server, source)}>
                                {source.media?.some(({ kind }) => kind === "video") ? <Video size={15} /> : source.media?.length ? <Volume2 size={15} /> : <Activity size={15} />}
                                <span>
                                  <strong>{source.title}</strong>
                                  <small>{!attached ? server.name : activeSession ? "Open now" : "Following its state only"}</small>
                                </span>
                              </button>
                              <div className="feed-actions">
                                {offered.includes("resource") && !attached && (
                                  <button type="button" className="button quiet" disabled={live.status === "connecting"}
                                    title="Follow its state for the model, without a live connection" onClick={() => handleAttachFeed(server, source, { stateOnly: true })}>
                                    State only
                                  </button>
                                )}
                                {offered.length === 2 && !attached && (
                                  <button type="button" className="button quiet" disabled={live.status === "connecting"}
                                    title="Open it, and see two ways to give a model its live state next to each other" onClick={() => handleAttachFeed(server, source, { compare: true })}>
                                    Compare
                                  </button>
                                )}
                                <button type="button" className="button quiet" aria-pressed={Boolean(following)}
                                  title={following ? "Stop, and delete what was kept" : "Follow it in the background, next to others, so that the model can look back at it"}
                                  onClick={() => {
                                    const name = following?.name ?? followedRef.current?.nameOf(server, source);
                                    if (name) void (following ? followedRef.current!.stop(name) : followedRef.current!.follow(name, { confirm: false })).catch(showNotice);
                                  }}>
                                  {following ? "Stop following" : "Follow"}
                                </button>
                              </div>
                            </div>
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
          sourceState={live.status}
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
          onCloseSource={handleCloseStage}
          onViewApp={() => {
            setStageCollapsed(false);
            selectView("chat");
          }}
          onCallTool={(server, name, args) => void handleCallTool(server, name, args)}
        />
      </main>
    </div>
  );
}

/** What a source shows without an App or video: what it is, and the state it describes for the model. */
function LiveState({ source, content }: { source?: RealtimeSource; content: ObservationContent[] | null }) {
  return (
    <div className="stage-state" aria-label="Live state">
      {source && <h2>{source.title}</h2>}
      {source?.description && <p className="muted">{source.description}</p>}
      {content ? content.map((block, index) => block.type === "text"
        ? <pre key={index}>{block.text}</pre>
        : <img key={index} src={`data:${block.mimeType};base64,${block.data}`} alt="Live state from the server" />)
        : <p className="muted">Connected. The server has not described its state.</p>}
    </div>
  );
}

function modelShare(provider: ModelProviderKind, { state, video, audio, callLive }: { state: boolean; video: boolean; audio: boolean; callLive: boolean }): string {
  if (provider === "openai-astra-webrtc" && !callLive) return "nothing until you call";
  const live = provider === "openai-astra-webrtc" || provider === "gemini-live-ws";
  const parts = [
    state && "live state",
    video && provider !== "mock-astra" && (provider === "openai-astra-webrtc" ? "video" : live ? "1 fps video" : "video frames"),
    audio && provider === "gemini-live-ws" && "audio",
  ].filter(Boolean);
  if (!parts.length) return "nothing yet";
  return `${parts.join(", ")}${live ? "" : " when it runs"}`;
}
