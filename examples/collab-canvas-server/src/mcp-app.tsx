import { useApp } from "@modelcontextprotocol/ext-apps/react";
import { useRealtimeApp } from "@mcp-realtime/ext-realtime/react";
import {
  Boxes, Database, GitBranch, Layers, LayoutGrid, ListOrdered,
  RotateCcw, Send, ShieldCheck, Sparkles, StickyNote, Trash2, Zap,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  BOARD_HEIGHT, BOARD_WIDTH, SOURCE_ID, NODE_HEIGHT, NODE_WIDTH, SAMPLE_PROMPT,
  clampPosition, nodeKinds, openPosition,
  type Author, type BoardEvent, type BoardInput, type BoardSnapshot, type CollabMetrics,
  type Edge, type NodeKind, type Point, type Shape,
} from "./board-protocol.js";
import "./styles.css";

const kinds = {
  service: { label: "Service", icon: Boxes },
  db: { label: "Database", icon: Database },
  cache: { label: "Cache", icon: Zap },
  queue: { label: "Queue", icon: ListOrdered },
  note: { label: "Note", icon: StickyNote },
};

interface Drag {
  id: string;
  pointerId: number;
  offset: Point;
  origin: Point;
  position: Point;
  width: number;
  height: number;
  moved: boolean;
}

function applyEvent(
  board: BoardSnapshot | null,
  event: Exclude<BoardEvent, CollabMetrics | { type: "board:error" }>,
): BoardSnapshot | null {
  if (event.type === "board:snapshot") return event;
  if (!board) return board;

  switch (event.type) {
    case "shape:upsert": {
      const nodes = board.nodes.some(({ id }) => id === event.shape.id)
        ? board.nodes.map((node) => node.id === event.shape.id ? event.shape : node)
        : [...board.nodes, event.shape];
      return { ...board, nodes };
    }
    case "shape:move":
      return { ...board, nodes: board.nodes.map((node) =>
        node.id === event.id ? { ...node, x: event.x, y: event.y } : node,
      ) };
    case "shape:delete":
      return {
        ...board,
        nodes: board.nodes.filter(({ id }) => id !== event.id),
        edges: board.edges.filter(({ from, to }) => from !== event.id && to !== event.id),
      };
    case "edge:upsert": {
      const edges = board.edges.some(({ id }) => id === event.edge.id)
        ? board.edges.map((edge) => edge.id === event.edge.id ? event.edge : edge)
        : [...board.edges, event.edge];
      return { ...board, edges };
    }
    case "cursor:move":
      return { ...board, cursors: { ...board.cursors, [event.actor]: { x: event.x, y: event.y } } };
    default:
      return board;
  }
}

function WhiteboardApp() {
  const { app, error: appError } = useApp({
    appInfo: { name: "Collaborative whiteboard", version: "0.1.0" },
    capabilities: {},
    autoResize: false,
  });
  const [board, setBoard] = useState<BoardSnapshot | null>(null);
  const [metrics, setMetrics] = useState<CollabMetrics | null>(null);
  const [selectedId, setSelectedId] = useState<string>();
  const [connecting, setConnecting] = useState(false);
  const [connectFrom, setConnectFrom] = useState<string>();
  const [prompt, setPrompt] = useState("");
  const [notice, setNotice] = useState("");
  const [testingCsp, setTestingCsp] = useState(false);
  const [roundTripMs, setRoundTripMs] = useState<number>();
  const [preview, setPreview] = useState<{ id: string; point: Point }>();
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag | null>(null);
  const frame = useRef<number | null>(null);
  const cursor = useRef<Point | null>(null);
  const pendingMove = useRef<{ id: string; changeId: string; sentAt: number } | null>(null);

  const { attached, state, ended, sendApp: send, runCspExfilTest, lastCspTest } = useRealtimeApp({
    onApp(payload) {
      if (!payload || typeof payload !== "object" || !("type" in payload)) return;
      const event = payload as BoardEvent;
      if (event.type === "collab:metrics") {
        setMetrics(event);
        return;
      }
      if (event.type === "board:error") {
        setNotice(event.message);
        drag.current = null;
        pendingMove.current = null;
        setPreview(undefined);
        return;
      }
      if (event.type === "board:snapshot" ||
        (event.type === "shape:delete" && (event.id === drag.current?.id || event.id === pendingMove.current?.id))) {
        drag.current = null;
        pendingMove.current = null;
        setPreview(undefined);
      }
      if (event.type === "shape:move" && pendingMove.current && pendingMove.current.changeId === event.changeId) {
        setRoundTripMs(performance.now() - pendingMove.current.sentAt);
        pendingMove.current = null;
        if (!drag.current) setPreview(undefined);
      }
      setBoard((current) => applyEvent(current, event));
    },
  });
  const error = ended && `Connection ended: ${ended}.`;

  const connectionId = attached?.sourceId === SOURCE_ID ? attached.connectionId : undefined;
  const ready = state === "open" && Boolean(connectionId && board && metrics);
  const selected = board?.nodes.find(({ id }) => id === selectedId);
  const source = board?.nodes.find(({ id }) => id === connectFrom);
  const nodes = board?.nodes.map((node) => node.id === preview?.id ? { ...node, ...preview.point } : node) ?? [];
  const byId = new Map(nodes.map((node) => [node.id, node]));

  useEffect(() => {
    if (connectionId && state === "open") send({ type: "board:sync" } satisfies BoardInput);
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      cursor.current = null;
      drag.current = null;
      pendingMove.current = null;
    };
  }, [connectionId, state, send]);

  useEffect(() => {
    if (ready) send({ type: "selection:set", id: selectedId ?? null } satisfies BoardInput);
  }, [ready, selectedId, send]);

  function boardPoint(event: PointerEvent): Point | undefined {
    const matrix = svg.current?.getScreenCTM();
    if (!matrix) return;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return { x: point.x, y: point.y };
  }

  function chooseShape(id: string): void {
    setNotice("");
    setSelectedId(id);
    if (!connecting) return;
    if (!source) {
      setConnectFrom(id);
    } else if (id !== source.id) {
      send({ type: "edge:add", id: crypto.randomUUID(), from: source.id, to: id } satisfies BoardInput);
      setConnectFrom(undefined);
      setConnecting(false);
    }
  }

  function startDrag(event: PointerEvent<SVGGElement>, node: Shape): void {
    if (!ready || event.button !== 0 || !event.isPrimary) return;
    event.stopPropagation();
    event.currentTarget.focus();
    chooseShape(node.id);
    if (connecting) return;
    const point = boardPoint(event);
    if (!point) return;

    event.preventDefault();
    svg.current?.setPointerCapture(event.pointerId);
    drag.current = {
      id: node.id,
      pointerId: event.pointerId,
      offset: { x: point.x - node.x, y: point.y - node.y },
      origin: { x: node.x, y: node.y },
      position: { x: node.x, y: node.y },
      width: node.width,
      height: node.height,
      moved: false,
    };
  }

  function updatePointer(event: PointerEvent<SVGSVGElement>): void {
    if (!ready || !event.isPrimary) return;
    const point = boardPoint(event);
    if (!point) return;
    cursor.current = point;
    const held = drag.current;
    if (held?.pointerId === event.pointerId) {
      held.position = clampPosition({ x: point.x - held.offset.x, y: point.y - held.offset.y }, held.width, held.height);
      held.moved ||= held.position.x !== held.origin.x || held.position.y !== held.origin.y;
      setPreview({ id: held.id, point: held.position });
    }
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (cursor.current) send({ type: "cursor:move", ...cursor.current } satisfies BoardInput);
      const active = drag.current;
      if (active) send({ type: "shape:move", id: active.id, ...active.position } satisfies BoardInput);
    });
  }

  function finishDrag(event: PointerEvent<SVGSVGElement>): void {
    const held = drag.current;
    if (held?.pointerId !== event.pointerId) return;
    drag.current = null;
    if (svg.current?.hasPointerCapture(event.pointerId)) svg.current.releasePointerCapture(event.pointerId);
    const point = event.type === "pointerup" ? boardPoint(event) : undefined;
    const position = point
      ? clampPosition({ x: point.x - held.offset.x, y: point.y - held.offset.y }, held.width, held.height)
      : held.position;
    if (!ready || (!held.moved && position.x === held.origin.x && position.y === held.origin.y)) {
      setPreview(undefined);
      return;
    }
    const changeId = crypto.randomUUID();
    pendingMove.current = { id: held.id, changeId, sentAt: performance.now() };
    setPreview({ id: held.id, point: position });
    send({ type: "shape:move", id: held.id, ...position, changeId } satisfies BoardInput);
  }

  function addNode(kind: NodeKind): void {
    if (!ready || !board) return;
    const near = { x: selected?.x ?? 44, y: selected ? selected.y + 100 : 316 };
    const available = openPosition(board.nodes, kind === "note" ? 224 : NODE_WIDTH, NODE_HEIGHT, near);
    if (!available) {
      setNotice("No open space. Move or delete a node first.");
      return;
    }
    const id = crypto.randomUUID();
    send({ type: "shape:add", id, kind, label: kinds[kind].label, ...available } satisfies BoardInput);
    setSelectedId(id);
    setNotice("");
  }

  function deleteSelected(): void {
    if (!ready || !selected) return;
    send({ type: "shape:delete", id: selected.id } satisfies BoardInput);
    setSelectedId(undefined);
  }

  function handleKey(event: KeyboardEvent): void {
    if (event.target instanceof HTMLInputElement || !ready) return;
    if (event.key === "Escape") {
      setSelectedId(undefined);
      setConnecting(false);
      setConnectFrom(undefined);
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      deleteSelected();
    }
  }

  /** Asks in the host's chat, so that the host's own model answers. It edits the board with tools. */
  async function requestAgent(text: string): Promise<void> {
    if (!app?.getHostCapabilities()?.message) {
      setNotice("This host does not accept messages from an app. Ask in its chat instead.");
      return;
    }
    setNotice("");
    try {
      const { isError } = await app.sendMessage({ role: "user", content: [{ type: "text", text: text.trim() }] });
      if (isError) setNotice("The host did not accept the message.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  }

  function submitPrompt(event: FormEvent): void {
    event.preventDefault();
    if (!prompt.trim()) return;
    void requestAgent(prompt);
    setPrompt("");
  }

  async function testCsp(): Promise<void> {
    setTestingCsp(true);
    try {
      await runCspExfilTest();
    } finally {
      setTestingCsp(false);
    }
  }

  const connectionLabel = ready ? "Live" : state === "closed" ? "Disconnected"
    : state === "open" ? "Syncing board" : "Waiting for host";

  return (
    <main className="app" onKeyDown={handleKey}>
      <header className="page-header">
        <span className="board-icon" aria-hidden="true"><Layers size={22} /></span>
        <div className="page-heading">
          <h1>Architecture board</h1>
          <p>{board ? `${board.nodes.length} nodes · ${board.edges.length} connections` : "Collaborative whiteboard"}</p>
        </div>
        <span className={`connection ${ready ? "is-live" : ""}`} role="status" title={error ?? appError?.message}>
          <i />{connectionLabel}
        </span>
      </header>

      <section className="workspace" aria-label="Whiteboard">
        <div className="tools">
          <div className="tool-group" role="group" aria-label="Add a node">
            {nodeKinds.map((kind) => {
              const { label, icon: Icon } = kinds[kind];
              return <button key={kind} type="button" disabled={!ready} onClick={() => addNode(kind)}>
                <Icon size={15} />{label}
              </button>;
            })}
          </div>
          <div className="tool-group secondary-tools" role="group" aria-label="Board actions">
            <button type="button" disabled={!ready} aria-pressed={connecting} onClick={() => {
              setConnecting(!connecting);
              setConnectFrom(connecting ? undefined : selected?.id);
            }}><GitBranch size={15} />Connect</button>
            <button type="button" disabled={!ready || !selected} title="Delete selected node" onClick={deleteSelected}>
              <Trash2 size={15} /><span className="sr-only">Delete selected node</span>
            </button>
            <button type="button" disabled={!ready} title="Reset board" onClick={() => {
              setSelectedId(undefined);
              setConnecting(false);
              setConnectFrom(undefined);
              setNotice("");
              send({ type: "board:reset" } satisfies BoardInput);
            }}><RotateCcw size={15} /><span className="sr-only">Reset board</span></button>
          </div>
        </div>

        <div className={`canvas ${connecting ? "is-connecting" : ""}`}>
          <svg ref={svg} viewBox={`0 0 ${BOARD_WIDTH} ${BOARD_HEIGHT}`} aria-label="Architecture diagram"
            onPointerDown={() => { setSelectedId(undefined); setConnectFrom(undefined); setNotice(""); }}
            onPointerMove={updatePointer} onPointerUp={finishDrag} onPointerCancel={finishDrag}
            onLostPointerCapture={finishDrag}>
            <defs>
              <pattern id="dot-grid" width="20" height="20" patternUnits="userSpaceOnUse">
                <circle cx="2" cy="2" r="1" fill="#cdd2db" />
              </pattern>
              <marker id="arrowhead" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M 0 0 L 10 5 L 0 10 Z" fill="#78859b" />
              </marker>
            </defs>
            <rect width={BOARD_WIDTH} height={BOARD_HEIGHT} fill="url(#dot-grid)" />
            {board?.edges.map((edge) => {
              const from = byId.get(edge.from);
              const to = byId.get(edge.to);
              return from && to && <Connection key={edge.id} edge={edge} from={from} to={to} />;
            })}
            {nodes.map((node) => <NodeCard key={node.id} node={node}
              selected={node.id === selected?.id || node.id === source?.id}
              onPointerDown={(event) => startDrag(event, node)}
              onKeyDown={(event) => {
                if (ready && (event.key === "Enter" || event.key === " ")) {
                  event.preventDefault();
                  chooseShape(node.id);
                }
              }} />)}
            {board?.cursors.human && <BoardCursor actor="human" point={board.cursors.human} />}
            {board?.cursors.agent && <BoardCursor actor="agent" point={board.cursors.agent} />}
          </svg>
          {!board && <p className="empty-board" role="status">Waiting for a board snapshot…</p>}
        </div>

        <div className="canvas-footer">
          {connecting ? <span role="status">{source ? "Choose the destination node" : "Choose the source node"}</span>
            : selected ? <label className="node-label">Node label
              <input key={`${selected.id}:${selected.label}`} defaultValue={selected.label} maxLength={100} disabled={!ready}
                onBlur={(event) => {
                  const label = event.currentTarget.value.trim();
                  if (ready && label && label !== selected.label) {
                    send({ type: "shape:rename", id: selected.id, label } satisfies BoardInput);
                  } else {
                    event.currentTarget.value = selected.label;
                  }
                }}
                onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
              />
            </label> : <span>Drag a node to move it</span>}
          {roundTripMs !== undefined && <span>Last drag confirmed in {roundTripMs.toFixed(1)} ms</span>}
          {notice && <span className="notice" role="status">{notice}</span>}
        </div>
      </section>

      <section className="agent-panel" aria-label="Agent co-editor">
        <div className="agent-heading">
          <span className="agent-icon" aria-hidden="true"><Sparkles size={18} /></span>
          <div>
            <h2>Ask the host's model</h2>
            <p role="status">{metrics?.agentStatus ?? "Waiting for the board"}</p>
          </div>
          <button className="agent-switch" type="button" role="switch" aria-checked={metrics?.agentEnabled ?? false}
            disabled={!ready} onClick={() => send({ type: "agent:toggle", enabled: !metrics?.agentEnabled } satisfies BoardInput)}>
            <span className="switch-track" aria-hidden="true" />Live co-edit
          </button>
        </div>
        <div className="agent-actions">
          <button type="button" disabled={!ready} onClick={() => void requestAgent(SAMPLE_PROMPT)}>+ Cache &amp; DB</button>
          <button type="button" disabled={!ready} onClick={() => void requestAgent("Lay out the collaborative board so that nothing overlaps and the connections read from left to right.")}><LayoutGrid size={14} />Auto-Layout</button>
          <button type="button" disabled={!ready} onClick={() => void requestAgent("Review the architecture on the collaborative board and add your findings as notes.")}><StickyNote size={14} />Arch Review</button>
          <form className="prompt" onSubmit={submitPrompt}>
            <input aria-label="Agent prompt" placeholder="Ask the agent to edit…" maxLength={500} value={prompt}
              onChange={(event) => setPrompt(event.target.value)} disabled={!ready} />
            <button type="submit" disabled={!ready || !prompt.trim()} title="Send agent prompt">
              <Send size={15} /><span className="sr-only">Send agent prompt</span>
            </button>
          </form>
        </div>
      </section>

      <footer className="security">
        <button type="button" disabled={testingCsp} onClick={() => void testCsp()}>
          <ShieldCheck size={16} /> <span>Test CSP (<code>connect-src 'none'</code>) Exfil</span>
        </button>
        <span role="status">
          {testingCsp ? "Testing direct access…" : lastCspTest?.blocked ? "Direct fetch and WebSocket blocked"
            : lastCspTest ? lastCspTest.detail : ""}
        </span>
      </footer>
    </main>
  );
}

function splitLabel(label: string, limit: number): string[] {
  if (label.length <= limit) return [label];
  const space = label.lastIndexOf(" ", limit);
  const split = space > 0 ? space : limit;
  const rest = label.slice(split).trim();
  return [label.slice(0, split), rest.length <= limit ? rest : `${rest.slice(0, limit - 1)}…`];
}

function NodeCard({ node, selected, onPointerDown, onKeyDown }: {
  node: Shape;
  selected: boolean;
  onPointerDown: (event: PointerEvent<SVGGElement>) => void;
  onKeyDown: (event: KeyboardEvent<SVGGElement>) => void;
}) {
  const { icon: Icon, label } = kinds[node.kind];
  const author = node.author === "agent" ? "Agent" : "Human";
  const lines = splitLabel(node.label, Math.max(8, Math.floor((node.width - 58) / 7)));
  return (
    <g className={`node ${selected ? "is-selected" : ""}`} transform={`translate(${node.x} ${node.y})`}
      tabIndex={0} role="button" aria-pressed={selected} aria-label={`${node.label}, ${label}, ${author}`}
      onPointerDown={onPointerDown} onKeyDown={onKeyDown}>
      <title>{node.label}</title>
      <rect className="node-shadow" x="0" y="3" width={node.width} height={node.height} rx="12" />
      <rect className="node-card" width={node.width} height={node.height} rx="12" />
      <rect x="12" y="15" width="30" height="30" rx="8" fill={node.color} fillOpacity=".12" />
      <Icon x={19} y={22} size={16} color={node.color} aria-hidden="true" />
      <text className="node-title" x="51" y={lines.length === 1 ? 35 : 27}>
        {lines.map((line, i) => <tspan key={i} x="51" dy={i === 0 ? 0 : 16}>{line}</tspan>)}
      </text>
      <text className="node-kind" x="13" y={node.height - 14}>{label}</text>
      <g className={`author ${node.author}`} transform={`translate(${node.width - 62} ${node.height - 29})`}>
        <rect width="50" height="19" rx="9.5" />
        <text x="25" y="13" textAnchor="middle">{author}</text>
      </g>
    </g>
  );
}

function Connection({ edge, from, to }: { edge: Edge; from: Shape; to: Shape }) {
  const a = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  const b = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const horizontal = Math.abs(dx) / (from.width + to.width) >= Math.abs(dy) / (from.height + to.height);
  const out = horizontal ? { x: Math.sign(dx) || 1, y: 0 } : { x: 0, y: Math.sign(dy) || 1 };
  const start = { x: a.x + out.x * from.width / 2, y: a.y + out.y * from.height / 2 };
  const end = { x: b.x - out.x * (to.width / 2 + 3), y: b.y - out.y * (to.height / 2 + 3) };
  const curve = Math.max(18, (horizontal ? Math.abs(end.x - start.x) : Math.abs(end.y - start.y)) / 2);
  return (
    <g className="edge">
      <path d={`M ${start.x} ${start.y} C ${start.x + out.x * curve} ${start.y + out.y * curve}, ${end.x - out.x * curve} ${end.y - out.y * curve}, ${end.x} ${end.y}`}
        markerEnd="url(#arrowhead)" />
      {edge.label && <text x={(start.x + end.x) / 2} y={(start.y + end.y) / 2 - 7} textAnchor="middle">{edge.label}</text>}
    </g>
  );
}

function BoardCursor({ actor, point }: { actor: Author; point: Point }) {
  const width = actor === "agent" ? 84 : 62;
  const x = point.x > BOARD_WIDTH - width - 16 ? -width - 4 : 13;
  const y = point.y > BOARD_HEIGHT - 42 ? -24 : 18;
  return (
    <g className={`board-cursor ${actor}`} style={{ transform: `translate(${point.x}px, ${point.y}px)` }}>
      <path d="M 1 1 L 5 22 L 9 14 L 18 11 Z" stroke="white" strokeWidth="1.5" />
      <rect x={x} y={y} width={width} height="22" rx="7" />
      <text x={x + 9} y={y + 15}>{actor === "agent" ? "Agent Cursor" : "Human"}</text>
    </g>
  );
}

createRoot(document.getElementById("root")!).render(<WhiteboardApp />);
