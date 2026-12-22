import { displayName, quote, RecentChanges, type Actor } from "@mcp-realtime/demo-state";
import {
  BOARD_HEIGHT, BOARD_WIDTH, GRID_SLOTS, boardInputSchema, clampPosition, createShape, openPosition,
  type Author, type BoardEvent, type BoardSnapshot, type CollabMetrics, type Cursors, type Edge, type NodeKind,
  type Point, type Shape,
} from "./board-protocol.js";

type Send = (event: BoardEvent) => void;
interface Session { caller: string; send: Send; selectedId?: string }

const authorOf = ({ via }: Actor): Author => via === "tool" ? "agent" : "human";

/**
 * The shared board. People edit it through the live view and models through tools, and both use the same
 * methods. Each one throws the reason when a change does not take effect.
 */
export class BoardState {
  private readonly sessions = new Map<string, Session>();
  private readonly nodes = new Map<string, Shape>();
  private readonly edges = new Map<string, Edge>();
  /** The last change to each node, to refuse an edit that was based on an older board. */
  private readonly touched = new Map<string, { revision: number; by: string }>();
  private readonly changes: RecentChanges;
  private cursors: Cursors = { human: null, agent: null };
  private pausedBy?: string;
  private lastToolEdit?: string;
  private humanEdits = 0;
  private agentEdits = 0;
  revision = 0;

  /** `onChange` runs whenever the description could be different. */
  constructor(private readonly onChange: () => void = () => {}) {
    this.changes = new RecentChanges(onChange);
    this.addStarter();
  }

  connect(connectionId: string, caller: string, send: Send): void {
    this.sessions.set(connectionId, { caller, send });
    this.sync(send);
  }

  disconnect(connectionId: string): void {
    const session = this.sessions.get(connectionId);
    this.sessions.delete(connectionId);
    if (session?.selectedId) this.onChange();
  }

  /** The board for a model. Everyone with access to the server shares it, so it is the same for every caller. */
  describe(): string {
    const nodes = [...this.nodes.values()].map(({ id, kind, label, x, y }) => `- ${id}: ${kind} ${quote(label, 100)} at (${x}, ${y})`);
    const edges = [...this.edges.values()].map(({ from, to, label }) => `- ${from} -> ${to}${label ? ` ${quote(label)}` : ""}`);
    const selected = [...this.sessions.values()].flatMap(({ caller, selectedId }) => {
      const node = selectedId && this.nodes.get(selectedId);
      return node ? [`- ${displayName(caller)}: ${node.id} ${quote(node.label, 100)}`] : [];
    });
    return [
      `Architecture board, revision ${this.revision}, ${BOARD_WIDTH} x ${BOARD_HEIGHT}. A position is a node's top left corner.`,
      `Nodes: ${nodes.length || "none"}`, ...nodes,
      `Connections: ${edges.length || "none"}`, ...edges,
      `Selected in a live view: ${selected.length ? "" : "nothing"}`.trimEnd(), ...selected,
      this.pausedBy ? `Edits with tools are paused by ${this.pausedBy}.` : "Edits with tools are allowed.",
      this.changes.describe(),
    ].join("\n");
  }

  summary() {
    return { revision: this.revision, nodes: [...this.nodes.values()], edges: [...this.edges.values()] };
  }

  addNode(actor: Actor, input: { id: string; kind: NodeKind; label: string; x?: number; y?: number }): Shape {
    this.allowed(actor);
    if (this.nodes.has(input.id)) throw new Error(`A node with the ID ${input.id} already exists.`);
    if (this.nodes.size >= GRID_SLOTS.length) throw new Error(`The board is full, at ${GRID_SLOTS.length} nodes. Delete one first.`);
    const shape = createShape(input.id, input.kind, input.label, { x: 0, y: 0 }, authorOf(actor));
    const wanted = input.x !== undefined && input.y !== undefined ? { x: input.x, y: input.y }
      : openPosition([...this.nodes.values()], shape.width, shape.height, { x: input.x ?? 350, y: input.y ?? 316 });
    if (!wanted) throw new Error("There is no open space. Give a position, or move or delete a node first.");
    Object.assign(shape, clampPosition(wanted, shape.width, shape.height));
    this.nodes.set(shape.id, shape);
    this.record(actor, `added ${shape.kind} ${quote(shape.label)} (${shape.id}) at (${shape.x}, ${shape.y})`, shape.id);
    this.broadcast({ type: "shape:upsert", shape, actor: authorOf(actor) });
    return shape;
  }

  /** Renames or moves a node, or both at once. */
  updateNode(
    actor: Actor, id: string, input: { label?: string; position?: Point },
    { seen, changeId }: { seen?: number; changeId?: string } = {},
  ): Shape {
    const node = this.editable(actor, id, seen);
    const position = input.position ? clampPosition(input.position, node.width, node.height) : { x: node.x, y: node.y };
    const label = input.label ?? node.label;
    const renamed = label !== node.label;
    const moved = node.x !== position.x || node.y !== position.y;
    const shape = { ...node, ...position, label };
    if (renamed || moved) {
      this.nodes.set(id, shape);
      const what = [renamed && `renamed ${quote(node.label)} to ${quote(label)}`, moved && `moved ${quote(label)} to (${position.x}, ${position.y})`];
      this.record(actor, `${what.filter(Boolean).join(" and ")} (${id})`, id, renamed ? undefined : `move:${id}`);
    } else if (actor.via === "tool") {
      throw new Error(`${quote(label)} is already named that and at (${position.x}, ${position.y}).`);
    }
    if (renamed) this.broadcast({ type: "shape:upsert", shape, actor: authorOf(actor) });
    // Echo the final drag position even when the last streamed position already matches.
    else if (moved || changeId) this.broadcast({ type: "shape:move", id, ...position, actor: authorOf(actor), changeId });
    return shape;
  }

  deleteNode(actor: Actor, id: string, seen?: number): Shape {
    const node = this.editable(actor, id, seen);
    this.nodes.delete(id);
    this.touched.delete(id);
    for (const [edgeId, edge] of this.edges) {
      if (edge.from === id || edge.to === id) this.edges.delete(edgeId);
    }
    this.record(actor, `deleted ${quote(node.label)} (${id}) and its connections`);
    this.broadcast({ type: "shape:delete", id, actor: authorOf(actor) });
    return node;
  }

  connectNodes(actor: Actor, edge: Edge): Edge {
    this.allowed(actor);
    const [from, to] = [this.node(edge.from), this.node(edge.to)];
    if (from === to) throw new Error("A node cannot connect to itself.");
    if (this.edges.has(edge.id) || [...this.edges.values()].some((other) => other.from === edge.from && other.to === edge.to)) {
      throw new Error(`${quote(from.label)} already connects to ${quote(to.label)}.`);
    }
    this.edges.set(edge.id, edge);
    this.record(actor, `connected ${quote(from.label)} to ${quote(to.label)}${edge.label ? ` as ${quote(edge.label)}` : ""}`);
    this.broadcast({ type: "edge:upsert", edge, actor: authorOf(actor) });
    return edge;
  }

  reset(actor: Actor, seen?: number): void {
    this.allowed(actor);
    if (seen !== undefined && seen !== this.revision) {
      throw new Error(`The board is at revision ${this.revision}, not ${seen}. Read it again before replacing it.`);
    }
    this.cursors = { human: null, agent: null };
    this.addStarter();
    this.record(actor, "reset the board to Client -> API Gateway -> App Service");
    for (const id of this.nodes.keys()) this.touched.set(id, { revision: this.revision, by: `${displayName(actor.caller)} reset the board` });
    this.broadcast(this.snapshot());
  }

  /** Input from a live view. Who acted is the caller that opened the connection. */
  receive(connectionId: string, payload: unknown): void {
    const session = this.sessions.get(connectionId);
    if (!session) return;
    const actor: Actor = { caller: session.caller, via: "live view" };
    try {
      const { success, data: input } = boardInputSchema.safeParse(payload);
      if (!success) throw new Error("Unknown board input or invalid fields.");
      switch (input.type) {
        case "board:sync": return this.sync(session.send);
        case "board:reset": return this.reset(actor);
        case "shape:add": return void this.addNode(actor, input);
        case "shape:rename": return void this.updateNode(actor, input.id, { label: input.label });
        case "shape:move": return void this.updateNode(actor, input.id, { position: input }, { changeId: input.changeId });
        case "shape:delete": return void this.deleteNode(actor, input.id);
        case "edge:add": return void this.connectNodes(actor, { id: input.id, from: input.from, to: input.to });
        case "cursor:move": return this.moveCursor("human", input);
        case "selection:set":
          session.selectedId = input.id ?? undefined;
          return this.onChange();
        case "agent:toggle":
          if (input.enabled === !this.pausedBy) return;
          this.pausedBy = input.enabled ? undefined : displayName(session.caller);
          this.changes.add(actor, `${input.enabled ? "allowed" : "paused"} edits with tools`);
          this.broadcast(this.metrics());
          return this.onChange();
      }
    } catch (error) {
      session.send({ type: "board:error", message: error instanceof Error ? error.message : String(error) });
    }
  }

  private addStarter(): void {
    this.nodes.clear();
    this.edges.clear();
    this.touched.clear();
    for (const node of [
      createShape("client", "service", "Client", { x: 70, y: 216 }, "human"),
      createShape("gateway", "service", "API Gateway", { x: 350, y: 216 }, "human"),
      createShape("app", "service", "App Service", { x: 630, y: 216 }, "human"),
    ]) this.nodes.set(node.id, node);
    this.edges.set("client-gateway", { id: "client-gateway", from: "client", to: "gateway", label: "HTTPS" });
    this.edges.set("gateway-app", { id: "gateway-app", from: "gateway", to: "app", label: "routes" });
  }

  private node(id: string): Shape {
    const node = this.nodes.get(id);
    if (!node) throw new Error(`There is no node with the ID ${quote(id)}. It may have been deleted.`);
    return node;
  }

  /** A pause is a request to models, not access control: an App can call tools too. */
  private allowed({ via }: Actor): void {
    if (via === "tool" && this.pausedBy) {
      throw new Error(`${this.pausedBy} paused edits with tools. Only a person can allow them again, on the board.`);
    }
  }

  private editable(actor: Actor, id: string, seen?: number): Shape {
    this.allowed(actor);
    const node = this.node(id);
    if (seen !== undefined && seen > this.revision) throw new Error(`The board is only at revision ${this.revision}. Read it again.`);
    const touched = this.touched.get(id);
    if (seen !== undefined && touched && touched.revision > seen) {
      throw new Error(`Your edit is based on revision ${seen}, but in revision ${touched.revision} ${touched.by}. Read the board and decide again.`);
    }
    return node;
  }

  private record(actor: Actor, what: string, nodeId?: string, mergeKey?: string): void {
    this.revision += 1;
    if (nodeId) this.touched.set(nodeId, { revision: this.revision, by: `${displayName(actor.caller)} ${what}` });
    this.changes.add(actor, what, mergeKey);
    if (actor.via === "tool") {
      this.agentEdits += 1;
      this.lastToolEdit = `${displayName(actor.caller)} ${what}, with a tool`;
      const node = nodeId && this.nodes.get(nodeId);
      if (node) this.moveCursor("agent", { x: node.x + node.width / 2, y: node.y + node.height / 2 });
    } else {
      this.humanEdits += 1;
    }
    this.broadcast(this.metrics());
    this.onChange();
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
      agentEnabled: !this.pausedBy,
      agentStatus: this.pausedBy ? "Edits with tools are paused" : this.lastToolEdit ?? "Ready",
      humanEdits: this.humanEdits,
      agentEdits: this.agentEdits,
    };
  }

  private sync(send: Send): void {
    send(this.snapshot());
    send(this.metrics());
  }

  private broadcast(event: BoardEvent): void {
    for (const { send } of this.sessions.values()) send(event);
  }

  private moveCursor(actor: Author, point: Point): void {
    const position = clampPosition(point);
    this.cursors[actor] = position;
    this.broadcast({ type: "cursor:move", actor, ...position });
  }
}
