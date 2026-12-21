import type { HostChannelSession } from "@mcp-realtime/ext-channels/client";
import type { ChannelDescriptor } from "@mcp-realtime/ext-channels/protocol";
import { Activity, ArrowUpRight, Plus, RefreshCw, ShieldAlert, ShieldCheck, Video, X } from "lucide-react";
import { useLayoutEffect, useRef, type FormEvent } from "react";
import type { ConnectedServer, WireLogEntry } from "./mcp-client";

export interface CspProofState {
  tested: boolean;
  blocked: boolean;
  fetchBlocked: boolean;
  wsBlocked: boolean;
  detail: string;
}

export type ToolResult =
  | { name: string; status: "running" }
  | { name: string; status: "done"; value: unknown }
  | { name: string; status: "error"; message: string };

type Transport = ChannelDescriptor["transports"][number];

interface McpInspectorProps {
  visible: boolean;
  servers: ConnectedServer[];
  selectedServer: ConnectedServer | null;
  isRefreshing: boolean;
  customUrl: string;
  error: string | null;
  activeSession: HostChannelSession | null;
  activeTitle: string;
  appOpen: boolean;
  channelState: string;
  channelStats: { messagesIn: number; messagesOut: number };
  cspProof: CspProofState;
  connectPolicy: string;
  wireLogs: WireLogEntry[];
  toolResult: ToolResult | null;
  onSelectServer: (url: string) => void;
  onRefresh: () => void;
  onCustomUrlChange: (url: string) => void;
  onAddServer: (event: FormEvent) => void;
  onOpenChannel: (server: ConnectedServer, descriptor: ChannelDescriptor, transport: Transport) => void;
  onCloseChannel: () => void;
  onViewApp: () => void;
  onCallTool: (server: ConnectedServer, toolName: string) => void;
}

export function McpInspector({
  visible, servers, selectedServer, isRefreshing, customUrl, error, activeSession, activeTitle,
  appOpen, channelState, channelStats, cspProof, connectPolicy, wireLogs, toolResult, onSelectServer, onRefresh,
  onCustomUrlChange, onAddServer, onOpenChannel, onCloseChannel, onViewApp, onCallTool,
}: McpInspectorProps) {
  return (
    <section id="mcp-client-view" className="inspector" aria-label="MCP Client" hidden={!visible}>
      <div className="inspector-inner">
        {(activeSession || appOpen) && (
          <div className="active-channel">
            <div className="active-channel-info">
              <span className={`status-dot ${channelState}`} aria-hidden="true" />
              <div>
                <div className="active-channel-title">
                  <strong>{activeTitle}</strong>
                  {activeSession && <span className="muted">{activeSession.transport.toUpperCase()} · {channelState}</span>}
                </div>
                {activeSession && (
                  <span className="muted" title={activeSession.sessionId}>
                    {channelStats.messagesIn} received · {channelStats.messagesOut} sent
                  </span>
                )}
              </div>
            </div>
            <div className="button-row">
              {appOpen && (
                <button type="button" className="button quiet" onClick={onViewApp}>View app <ArrowUpRight size={14} /></button>
              )}
              <button type="button" className="button quiet" onClick={onCloseChannel}><X size={14} /> Close</button>
            </div>
          </div>
        )}

        <p className="inspector-error inline-error" role="status">{error}</p>
        <div className="inspector-grid">
          <div className="inspector-column">
            <section className="inspector-panel">
              <div className="section-heading">
                <h2>Servers</h2>
                <button type="button" className="button icon-button quiet" disabled={isRefreshing} onClick={onRefresh}
                  aria-label="Refresh MCP servers" title="Refresh servers">
                  <RefreshCw size={15} className={isRefreshing ? "spin" : ""} />
                </button>
              </div>
              {servers.length === 0 && (
                <p className="inspector-note">{isRefreshing ? "Discovering servers…" : "Add a server to get started."}</p>
              )}
              <div className="server-list">
                {servers.map((server) => (
                  <button
                    key={server.url}
                    type="button"
                    className="server-row"
                    aria-pressed={server.url === selectedServer?.url}
                    onClick={() => onSelectServer(server.url)}
                    title={server.error ?? server.url}
                  >
                    <span className={`status-dot ${server.status}`} aria-hidden="true" />
                    <span className="server-name">
                      <strong>{server.name}</strong>
                      <span className="muted">{server.url}</span>
                    </span>
                    <span className="server-status muted">{server.status === "online" ? "Online" : "Offline"}</span>
                  </button>
                ))}
              </div>
              <form className="add-server" onSubmit={onAddServer}>
                <input type="url" required value={customUrl} onChange={(event) => onCustomUrlChange(event.target.value)}
                  aria-label="MCP server URL" placeholder="https://server.example/mcp" />
                <button type="submit" className="button secondary" disabled={isRefreshing}><Plus size={14} /> Add</button>
              </form>
            </section>

            <section className="inspector-panel">
              <h2>Advertised Channels</h2>
              {!selectedServer || selectedServer.status === "offline" ? (
                <p className="inspector-note">{selectedServer?.error ?? "Select an online server."}</p>
              ) : selectedServer.channels.length === 0 ? (
                <p className="inspector-note">This server advertises no channels.</p>
              ) : (
                <div className="channel-list">
                  {selectedServer.channels.map((channel) => (
                    <article key={`${selectedServer.url}:${channel.id}`} className="channel-card">
                      <h3>{channel.title}</h3>
                      {channel.description && <p>{channel.description}</p>}
                      <div className="channel-id">
                        <code>{channel.id}</code>
                        {channel.appUri && <code>{channel.appUri}</code>}
                        {channel.media.length > 0 && <span>{channel.media.join(" · ")}</span>}
                      </div>
                      {(channel.clientMessageSchema || channel.serverMessageSchema) && (
                        <details className="schema-details">
                          <summary>JSON schemas</summary>
                          {channel.clientMessageSchema && (
                            <div>
                              <h4>Client → Server</h4>
                              <pre>{JSON.stringify(channel.clientMessageSchema, null, 2)}</pre>
                            </div>
                          )}
                          {channel.serverMessageSchema && (
                            <div>
                              <h4>Server → Host</h4>
                              <pre>{JSON.stringify(channel.serverMessageSchema, null, 2)}</pre>
                            </div>
                          )}
                        </details>
                      )}
                      <div className="button-row">
                        {channel.transports.map((transport) => (
                          <button key={transport} type="button" className="button secondary"
                            onClick={() => onOpenChannel(selectedServer, channel, transport)}>
                            {transport === "webrtc" ? <Video size={14} /> : <Activity size={14} />}
                            Open {transport.toUpperCase()}
                          </button>
                        ))}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>

            <section className="inspector-panel">
              <h2>Stateless MCP Tools</h2>
              {selectedServer?.tools.length ? (
                <div className="button-row">
                  {selectedServer.tools.map((tool) => (
                    <button key={tool.name} type="button" className="button tool-chip" title={tool.description}
                      disabled={toolResult?.status === "running"} onClick={() => onCallTool(selectedServer, tool.name)}>
                      {tool.name}
                    </button>
                  ))}
                </div>
              ) : <p className="inspector-note">No tools available.</p>}
            </section>
          </div>

          <div className="inspector-column">
            <section className="inspector-panel">
              <div className="section-heading">
                <h2>Sandbox CSP Proof</h2>
                <span className={`csp-state ${cspProof.blocked ? "safe" : "unsafe"}`}>
                  {cspProof.blocked ? <ShieldCheck size={15} /> : <ShieldAlert size={15} />}
                  {cspProof.tested ? (cspProof.blocked ? "Verified" : "Check failed") : "Enforced"}
                </span>
              </div>
              <p><code>{connectPolicy}</code></p>
              <p className="inspector-note">{cspProof.detail}</p>
              {cspProof.tested && (
                <p className="inspector-note">
                  Fetch {cspProof.fetchBlocked ? "blocked" : "allowed"} · WebSocket {cspProof.wsBlocked ? "blocked" : "allowed"}
                </p>
              )}
            </section>

            <section className="inspector-panel">
              <h2>Protocol Wire Trace</h2>
              <WireTrace logs={wireLogs} visible={visible} />
            </section>

            <section className="inspector-panel tool-result" aria-live="polite">
              <h2>Tool Result</h2>
              {toolResult ? (
                <>
                  <code>{toolResult.name}</code>
                  {toolResult.status === "running" && <p className="inspector-note">Running tool…</p>}
                  {toolResult.status === "error" && <p className="inline-error">{toolResult.message}</p>}
                  {toolResult.status === "done" && <pre>{JSON.stringify(toolResult.value, null, 2)}</pre>}
                </>
              ) : <p className="inspector-note">Run a tool to inspect its response.</p>}
            </section>
          </div>
        </div>
      </div>
    </section>
  );
}

function WireTrace({ logs, visible }: { logs: WireLogEntry[]; visible: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const followTail = useRef(true);

  useLayoutEffect(() => {
    const trace = ref.current;
    if (trace && visible && followTail.current) trace.scrollTop = trace.scrollHeight;
  }, [logs, visible]);

  return (
    <div className="wire-log" ref={ref} onScroll={({ currentTarget: trace }) => {
      followTail.current = trace.scrollHeight - trace.clientHeight - trace.scrollTop < 24;
    }}>
      {logs.length === 0 && <p className="inspector-note">Protocol events will appear here.</p>}
      {[...logs].reverse().map((entry) => (
        <article className={`wire-entry ${entry.direction}`} key={entry.id}>
          <div className="wire-heading">
            <code>{entry.method}</code>
            <time dateTime={new Date(entry.timestamp).toISOString()}>{new Date(entry.timestamp).toLocaleTimeString()}</time>
          </div>
          <div className="wire-description">
            <span>{entry.serverName}</span>
            <span>{entry.summary}</span>
          </div>
        </article>
      ))}
    </div>
  );
}
