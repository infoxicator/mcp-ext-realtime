import { createTLSchema, type TLShape } from "@tldraw/tlschema";
import { getIndexAbove, isEqual, type IndexKey } from "@tldraw/utils";
import { displayName, quote, RecentChanges, type Actor } from "@mcp-realtime/demo-state";
import {
  applyRecordEdit, clientMessage, editedId, isDrawingShape, PAGE_ID,
  type Action, type CanvasEvent, type CanvasRecord, type Presence,
} from "./canvas-protocol.js";
import { createFocusedShape, describeShape, nativeId, patchFocusedShape } from "./focused-shapes.js";

const schema = createTLSchema();
type Records = Map<CanvasRecord["id"], CanvasRecord>;
type Send = (event: CanvasEvent) => void;
type Session = { caller: string; send: Send };
type Source = Actor & { connectionId?: string; changeId?: string };

/** A pointer that a tool moved belongs to no connection. */
const AGENT_ID = "agent";
const MAX_LISTED_SHAPES = 60;

export class CanvasState {
  private records: Records = new Map();
  private revision = 0;
  private readonly sessions = new Map<string, Session>();
  private readonly presence = new Map<string, Presence>();
  /** The last change to each shape, also after it was deleted, to refuse an edit based on an older canvas. */
  private readonly touched = new Map<string, { revision: number; by: string }>();
  private readonly added = new Map<string, { caller: string; at: number }>();
  private readonly changes: RecentChanges;

  /** `onChange` runs whenever the description could be different. */
  constructor(private readonly onChange: () => void = () => {}) {
    this.changes = new RecentChanges(onChange);
  }

  connect(connectionId: string, caller: string, send: Send): void {
    this.sessions.set(connectionId, { caller, send });
    send(this.snapshot());
  }

  disconnect(connectionId: string): void {
    this.sessions.delete(connectionId);
    if (!this.presence.delete(connectionId)) return;
    this.broadcast({ type: "tldraw:presence", actor: "human", connectionId, cursor: null, selectedIds: [] });
    this.onChange();
  }

  /** The canvas for a model. Everyone with access to the server shares it, so it is the same for every caller. */
  describe(): string {
    const all = [...this.records.values()].filter((record): record is TLShape => record.typeName === "shape");
    const listed = all.length <= MAX_LISTED_SHAPES ? all
      : [...all].sort((a, b) => (this.touched.get(b.id)?.revision ?? 0) - (this.touched.get(a.id)?.revision ?? 0)).slice(0, MAX_LISTED_SHAPES);
    const selected = [...this.presence.values()].flatMap(({ connectionId, selectedIds }) => {
      const session = this.sessions.get(connectionId);
      const names = selectedIds.flatMap((id) => this.nameOf(this.records, id) ?? []);
      return session && names.length ? [`- ${displayName(session.caller)}: ${listNames(names)}`] : [];
    });
    return [
      `tldraw canvas, revision ${this.revision}. Positions are relative to the parent, if a shape has one.`,
      `Shapes: ${all.length || "none"}`, ...listed.map((shape) => `- ${this.describeForModel(shape)}`),
      ...(all.length > listed.length ? [`Not listed: ${all.length - listed.length} shapes changed longer ago. Use tldraw_get_shapes to read them.`] : []),
      `Selected in a live view: ${selected.length ? "" : "nothing"}`.trimEnd(), ...selected,
      this.changes.describe(),
    ].join("\n");
  }

  private describeForModel(shape: TLShape): string {
    const { shapeId, _type, x, y, w, h, color, text, end, parentId } = describeShape(shape);
    const bound = (terminal: string) => [...this.records.values()].find((record) =>
      record.typeName === "binding" && record.fromId === shape.id && (record.props as { terminal?: string }).terminal === terminal);
    const nameOfEnd = (terminal: string) => {
      const binding = bound(terminal);
      return binding?.typeName === "binding" ? binding.toId.slice(6) : undefined;
    };
    return [
      `${shapeId}: ${_type}${text ? ` ${quote(text, 200)}` : ""} at (${Math.round(x)}, ${Math.round(y)})`,
      w !== undefined && h !== undefined && `${Math.round(w)} x ${Math.round(h)}`,
      color, parentId !== PAGE_ID && `in ${parentId.slice(6)}`,
      nameOfEnd("start") && `from ${nameOfEnd("start")}`,
      nameOfEnd("end") ? `to ${nameOfEnd("end")}` : end && `pointing to (${Math.round(x + end.x)}, ${Math.round(y + end.y)})`,
    ].filter(Boolean).join(", ");
  }

  private nameOf(records: Records, id: string): string | undefined {
    const shape = records.get(id as CanvasRecord["id"]);
    if (shape?.typeName !== "shape") return undefined;
    const { shapeId, _type, text } = describeShape(shape);
    return `${_type}${text ? ` ${quote(text, 60)}` : ""} (${shapeId})`;
  }

  inspect(ids?: string[]) {
    const filter = ids && new Set(ids.map(nativeId));
    const shapes = Array.from(this.records.values())
      .filter((record): record is TLShape => record.typeName === "shape" && (!filter || filter.has(record.id)))
      .map(describeShape);
    const presence = Array.from(this.presence.values()).map(({ actor, connectionId, cursor, selectedIds }) => ({
      actor,
      name: actor === "agent" ? "Agent" : displayName(this.sessions.get(connectionId)?.caller ?? "anonymous"),
      connectionId,
      cursor: cursor ? { x: Math.round(cursor.x * 10) / 10, y: Math.round(cursor.y * 10) / 10 } : null,
      selectedIds,
    }));
    return { revision: this.revision, shapes, presence };
  }

  /** Applies all of a model's actions or, by throwing the reason, none. `seen` is the revision they are based on. */
  apply(actions: Action[], actor: Actor, seen: number) {
    if (seen > this.revision) throw new Error(`The canvas is only at revision ${this.revision}. Read it again.`);
    const existing = (records: Records, given: string) => {
      const id = nativeId(given);
      const touched = this.touched.get(id);
      if (touched && touched.revision > seen) {
        throw new Error(`Your edit is based on revision ${seen}, but in revision ${touched.revision} ${touched.by}. Read the canvas and decide again.`);
      }
      const shape = records.get(id);
      if (shape?.typeName !== "shape") throw new Error(`There is no shape ${quote(given)}.`);
      return shape;
    };
    const next = new Map(this.records);
    let deletedCursor: Presence["cursor"] = null;
    for (const action of actions) {
      const id = nativeId(action.shapeId);
      const current = next.get(id);
      switch (action.op) {
        case "create": {
          if (current) throw new Error(`A shape ${quote(action.shapeId)} already exists.`);
          let last: IndexKey | undefined;
          for (const record of next.values()) {
            if (record.typeName === "shape" && record.parentId === PAGE_ID && (!last || record.index > last)) {
              last = record.index;
            }
          }
          next.set(id, createFocusedShape(action, getIndexAbove(last)));
          break;
        }
        case "update": {
          const shape = existing(next, action.shapeId);
          const patched = patchFocusedShape(shape, action);
          if (!isEqual(shape, patched)) next.set(id, patched);
          break;
        }
        case "delete":
          deletedCursor = shapeCursor(next, existing(next, action.shapeId));
          next.delete(id);
          removeDependents(next, new Set([id]));
          break;
      }
    }
    const patch = this.commit(next, actor);
    if (!patch) throw new Error("The canvas is already like that.");
    let cursor = deletedCursor;
    for (let index = actions.length - 1; index >= 0; index--) {
      const action = actions[index];
      if (action.op === "delete") continue;
      const shape = next.get(nativeId(action.shapeId));
      if (shape?.typeName !== "shape") continue;
      cursor = shapeCursor(next, shape);
      break;
    }
    if (cursor) this.pointAt(cursor);
    return patch;
  }

  clear(actor: Actor, seen: number) {
    if (seen !== this.revision) throw new Error(`The canvas is at revision ${this.revision}, not ${seen}. Read it again before clearing it.`);
    const patch = this.commit(new Map(), actor);
    if (!patch) throw new Error("The canvas is already empty.");
    return patch;
  }

  /** Shows the agent's pointer, or hides it. */
  pointAt(cursor: Presence["cursor"]): void {
    this.setPresence({ actor: "agent", connectionId: AGENT_ID, cursor, selectedIds: [] });
  }

  /** Input from a live view. Who acted is the caller that opened the connection. */
  receive(connectionId: string, payload: unknown): void {
    const session = this.sessions.get(connectionId);
    if (!session) return;
    const { send, caller } = session;
    const parsed = clientMessage.safeParse(payload);
    if (!parsed.success) {
      const changeId = payload && typeof payload === "object" && "changeId" in payload &&
        typeof payload.changeId === "string" ? payload.changeId.slice(0, 100) : undefined;
      send({ type: "tldraw:error", message: "Invalid tldraw source message", changeId });
      return;
    }
    const message = parsed.data;
    const changeId = "changeId" in message ? message.changeId : undefined;
    try {
      switch (message.type) {
        case "tldraw:sync":
          send(this.snapshot());
          break;
        case "tldraw:diff": {
          const next = new Map(this.records);
          const removed = new Set<CanvasRecord["id"]>();
          for (const edit of message.edits) {
            const id = editedId(edit);
            const current = next.get(id);
            // A delayed edit cannot bring back a shape another peer deleted.
            const record = applyRecordEdit(current, edit);
            if (record) {
              next.set(id, record);
              removed.delete(id);
            } else if (edit.op === "remove") {
              next.delete(id);
              removed.add(id);
            }
          }
          removeDependents(next, removed);
          const source = { caller, via: "live view", connectionId, changeId } as const;
          // The sender waits for an answer, also when nothing changed.
          if (!this.commit(next, source)) {
            send({ type: "tldraw:patch", revision: this.revision, upserts: [], removes: [], actor: "human", connectionId, changeId });
          }
          break;
        }
        case "tldraw:presence":
          this.setPresence({
            actor: "human", connectionId, cursor: message.cursor,
            selectedIds: message.selectedIds.filter((id) => this.records.get(id as CanvasRecord["id"])?.typeName === "shape"),
          });
          break;
      }
    } catch (error) {
      send({ type: "tldraw:error", changeId, message: error instanceof Error ? error.message : String(error) });
    }
  }

  private snapshot(): CanvasEvent {
    return { type: "tldraw:snapshot", revision: this.revision, records: [...this.records.values()], presence: [...this.presence.values()] };
  }

  /** Returns nothing if there was no change. */
  private commit(next: Records, { connectionId, changeId, ...actor }: Source) {
    const upserts = [...next.values()].filter((record) => this.records.get(record.id) !== record);
    const removes = [...this.records.keys()].filter((id) => !next.has(id));
    for (const record of upserts) {
      if (record.typeName === "shape") {
        schema.types.shape.validate(record);
        if (!isDrawingShape(record)) throw new Error("Shared media and embeds are disabled in this canvas");
        validateParent(next, record);
      } else {
        schema.types.binding.validate(record);
        validateBinding(next, record);
      }
      const previous = this.records.get(record.id);
      if (previous && (previous.type !== record.type || previous.typeName !== record.typeName)) {
        throw new Error(`Cannot change the record type of "${record.id}"`);
      }
    }
    if (!upserts.length && !removes.length) return undefined;
    const previous = this.records;
    this.records = next;
    this.revision++;
    this.record(actor, previous, upserts, removes);
    const patch = {
      type: "tldraw:patch", revision: this.revision, upserts, removes,
      actor: actor.via === "tool" ? "agent" : "human", connectionId, changeId,
    } as const;
    this.broadcast(patch);
    this.onChange();
    return patch;
  }

  private record(actor: Actor, previous: Records, upserts: CanvasRecord[], removes: CanvasRecord["id"][]): void {
    const now = Date.now();
    const added: string[] = [];
    const changed: string[] = [];
    // Attaching an arrow changes only a binding, which belongs to the arrow.
    const ids = new Set(upserts.map((record) => record.typeName === "shape" ? record.id : record.fromId));
    for (const id of ids) {
      const name = this.nameOf(this.records, id)!;
      if (!previous.has(id)) this.added.set(id, { caller: actor.caller, at: now });
      // A stroke arrives as a new shape and then many changes to it.
      const recent = this.added.get(id);
      (recent && recent.caller === actor.caller && now - recent.at < 10_000 ? added : changed).push(name);
    }
    const deleted = removes.flatMap((id) => this.nameOf(previous, id) ?? []);
    const what = [
      added.length && `added ${listNames(added)}`, changed.length && `changed ${listNames(changed)}`,
      deleted.length && `deleted ${listNames(deleted)}`,
    ].filter(Boolean).join(", ") || "detached an arrow";
    for (const id of [...ids, ...removes]) this.touched.set(id, { revision: this.revision, by: `${displayName(actor.caller)} ${what}` });
    for (const id of removes) this.added.delete(id);
    this.changes.add(actor, what, removes.length ? undefined : [...ids].sort().join());
  }

  private setPresence(presence: Presence): void {
    const key = presence.connectionId;
    const before = this.presence.get(key)?.selectedIds ?? [];
    if (presence.cursor || presence.selectedIds.length) this.presence.set(key, presence);
    else this.presence.delete(key);
    this.broadcast({ type: "tldraw:presence", ...presence });
    if (!isEqual(before, presence.selectedIds)) this.onChange();
  }

  private broadcast(event: CanvasEvent): void {
    for (const { send } of this.sessions.values()) send(event);
  }
}

function listNames(names: string[]): string {
  return names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : "");
}

function shapeCursor(records: Records, shape: TLShape): NonNullable<Presence["cursor"]> {
  const { props } = shape;
  const hasSize = "w" in props && typeof props.w === "number" && "h" in props && typeof props.h === "number";
  let x = hasSize ? props.w / 2 : 0;
  let y = hasSize ? props.h / 2 : 0;
  let current: CanvasRecord | undefined = shape;
  // Shape coordinates are local to the parent. Presence uses page coordinates.
  while (current?.typeName === "shape") {
    const sin = Math.sin(current.rotation);
    const cos = Math.cos(current.rotation);
    [x, y] = [current.x + x * cos - y * sin, current.y + x * sin + y * cos];
    current = records.get(current.parentId as CanvasRecord["id"]);
  }
  return { x, y };
}

function removeDependents(records: Records, removed: Set<CanvasRecord["id"]>): void {
  if (!removed.size) return;
  const children = new Map<string, CanvasRecord["id"][]>();
  for (const record of records.values()) {
    if (record.typeName !== "shape") continue;
    const siblings = children.get(record.parentId) ?? [];
    siblings.push(record.id);
    children.set(record.parentId, siblings);
  }
  for (const id of removed) {
    records.delete(id);
    for (const child of children.get(id) ?? []) removed.add(child);
  }
  for (const record of records.values()) {
    if (record.typeName === "binding" && (removed.has(record.fromId) || removed.has(record.toId))) {
      records.delete(record.id);
    }
  }
}

function validateParent(records: Records, shape: TLShape): void {
  const ancestors = new Set([shape.id]);
  let parentId = shape.parentId;
  while (parentId !== PAGE_ID) {
    const parent = records.get(parentId as CanvasRecord["id"]);
    if (parent?.typeName !== "shape" || !["frame", "group"].includes(parent.type) || ancestors.has(parent.id)) {
      throw new Error(`Invalid parent of "${shape.id}"`);
    }
    ancestors.add(parent.id);
    parentId = parent.parentId;
  }
}

function validateBinding(records: Records, binding: Extract<CanvasRecord, { typeName: "binding" }>): void {
  const from = records.get(binding.fromId);
  const to = records.get(binding.toId);
  if (from?.typeName !== "shape" || from.type !== "arrow" || to?.typeName !== "shape" || from.id === to.id) {
    throw new Error(`Invalid arrow binding "${binding.id}"`);
  }
}
