import {
  GRID_SLOTS,
  boardInputSchema,
  clampPosition,
  createShape,
  type Author,
  type BoardEvent,
  type BoardSnapshot,
  type CollabMetrics,
  type Cursors,
  type Edge,
  type Point,
  type Shape,
} from "./board-protocol.js";

type Send = (event: BoardEvent) => void;

/**
 * Pure authoritative shared whiteboard room.
 *
 * Notice what does NOT live here: any AI or agent logic.
 * The MCP server owns only the shared board state and broadcasts live ops to all
 * connected sessions. Both the human (via sandboxed MCP App iframe) and the Agent
 * (via the Host's Model Bridge) push `shape:*`, `edge:*`, and `cursor:move` ops
 * over the same Host-owned WebSocket connection with zero `updateModelContext` turns.
 */
export class BoardState {
  private readonly clients = new Map<string, Send>();
  private readonly nodes = new Map<string, Shape>();
  private readonly edges = new Map<string, Edge>();
  private cursors: Cursors = { human: null, agent: null };
  private agentEnabled = true;
  private agentStatus = "Host Agent ready (0 updateModelContext turns)";
  private humanEdits = 0;
  private agentEdits = 0;

  constructor() {
    this.reset();
  }

  connect(connectionId: string, send: Send): void {
    this.clients.set(connectionId, send);
    this.sync(send);
  }

  disconnect(connectionId: string): void {
    this.clients.delete(connectionId);
  }

  summary() {
    return {
      nodes: this.nodes.size,
      edges: this.edges.size,
      labels: Array.from(this.nodes.values(), (node) => node.label),
      agentEnabled: this.agentEnabled,
      humanEdits: this.humanEdits,
      agentEdits: this.agentEdits,
    };
  }

  reset(): void {
    this.nodes.clear();
    this.edges.clear();
    this.cursors = { human: null, agent: null };
    this.humanEdits = 0;
    this.agentEdits = 0;
    this.agentStatus = this.agentEnabled
      ? "Host Agent ready (0 updateModelContext turns)"
      : "Live co-edit paused";

    const starterNodes = [
      createShape("client", "service", "Client", { x: 70, y: 216 }, "human"),
      createShape("gateway", "service", "API Gateway", { x: 350, y: 216 }, "human"),
      createShape("app", "service", "App Service", { x: 630, y: 216 }, "human"),
    ];
    for (const node of starterNodes) this.nodes.set(node.id, node);
    this.edges.set("client-gateway", { id: "client-gateway", from: "client", to: "gateway", label: "HTTPS" });
    this.edges.set("gateway-app", { id: "gateway-app", from: "gateway", to: "app", label: "routes" });
    this.broadcast(this.snapshot());
    this.publishMetrics();
  }

  receive(connectionId: string, payload: unknown): void {
    const send = this.clients.get(connectionId);
    if (!send) return;
    const result = boardInputSchema.safeParse(payload);
    if (!result.success) return;
    const op = result.data;

    switch (op.type) {
      case "board:sync":
        this.sync(send);
        break;
      case "board:reset":
        this.reset();
        break;
      case "shape:upsert": {
        const previous = this.nodes.get(op.shape.id);
        const author: Author = op.shape.author ?? previous?.author ?? op.actor;
        const shape: Shape = { ...op.shape, author };
        this.upsertShape(shape, op.actor);
        break;
      }
      case "shape:move":
        this.moveShape(op.id, op, op.actor, op.changeId);
        break;
      case "shape:delete":
        this.deleteShape(op.id, op.actor);
        break;
      case "edge:upsert":
        this.upsertEdge(op.edge, op.actor);
        break;
      case "cursor:move":
        this.moveCursor(op.actor, op);
        break;
      case "agent:toggle":
        this.agentEnabled = op.enabled;
        this.agentStatus = op.enabled
          ? "Host Agent ready (0 updateModelContext turns)"
          : "Live co-edit paused";
        this.publishMetrics();
        break;
      case "agent:status":
        if (typeof op.enabled === "boolean") this.agentEnabled = op.enabled;
        this.agentStatus = op.status;
        this.publishMetrics();
        break;
      case "agent:request":
        // Relay human prompt requests to connected room peers (the Host's Model Bridge acts on it).
        this.broadcast({ type: "agent:request", prompt: op.prompt });
        break;
    }
  }

  private snapshot(): BoardSnapshot {
    return {
      type: "board:snapshot",
      nodes: [...this.nodes.values()],
      edges: [...this.edges.values()],
      cursors: { ...this.cursors },
    };
  }

  private metrics(): CollabMetrics {
    return {
      type: "collab:metrics",
      agentEnabled: this.agentEnabled,
      agentStatus: this.agentStatus,
      humanEdits: this.humanEdits,
      agentEdits: this.agentEdits,
      updateModelContextTurns: 0,
    };
  }

  private sync(send: Send): void {
    send(this.snapshot());
    send(this.metrics());
  }

  private broadcast(event: BoardEvent): void {
    for (const send of this.clients.values()) send(event);
  }

  private publishMetrics(): void {
    this.broadcast(this.metrics());
  }

  private recordEdit(actor: Author): void {
    if (actor === "human") this.humanEdits++;
    else this.agentEdits++;
    this.publishMetrics();
  }

  private upsertShape(shape: Shape, actor: Author): boolean {
    if (!this.nodes.has(shape.id) && this.nodes.size >= GRID_SLOTS.length) return false;
    shape = { ...shape, ...clampPosition(shape, shape.width, shape.height) };
    this.nodes.set(shape.id, shape);
    this.broadcast({ type: "shape:upsert", shape, actor });
    this.recordEdit(actor);
    return true;
  }

  private moveShape(id: string, point: Point, actor: Author, changeId?: string): boolean {
    const node = this.nodes.get(id);
    if (!node) return false;
    const position = clampPosition(point, node.width, node.height);
    const moved = node.x !== position.x || node.y !== position.y;
    if (moved) this.nodes.set(id, { ...node, ...position });
    // Echo the final drag position even when the last streamed position already matches.
    if (moved || changeId) this.broadcast({ type: "shape:move", id, ...position, actor, changeId });
    if (moved) this.recordEdit(actor);
    return moved;
  }

  private deleteShape(id: string, actor: Author): void {
    if (!this.nodes.delete(id)) return;
    for (const [edgeId, edge] of this.edges) {
      if (edge.from === id || edge.to === id) this.edges.delete(edgeId);
    }
    this.broadcast({ type: "shape:delete", id, actor });
    this.recordEdit(actor);
  }

  private upsertEdge(edge: Edge, actor: Author): void {
    if (edge.from === edge.to || !this.nodes.has(edge.from) || !this.nodes.has(edge.to)) return;
    const duplicate = [...this.edges.values()].some(
      (existing) => existing.id !== edge.id && existing.from === edge.from && existing.to === edge.to,
    );
    if (duplicate) return;
    this.edges.set(edge.id, edge);
    this.broadcast({ type: "edge:upsert", edge, actor });
    this.recordEdit(actor);
  }

  private moveCursor(actor: Author, point: Point): void {
    const position = clampPosition(point);
    this.cursors[actor] = position;
    this.broadcast({ type: "cursor:move", actor, ...position });
  }
}
