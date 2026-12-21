import { createTLSchema, type TLShape } from "@tldraw/tlschema";
import { getIndexAbove, type IndexKey } from "@tldraw/utils";
import {
  applyRecordEdit, clientMessage, editedId, isDrawingShape, PAGE_ID,
  type Action, type CanvasEvent, type CanvasRecord, type Presence,
} from "./canvas-protocol.js";
import { createFocusedShape, describeShape, nativeId, patchFocusedShape } from "./focused-shapes.js";

const schema = createTLSchema();
type Records = Map<CanvasRecord["id"], CanvasRecord>;
type Send = (event: CanvasEvent) => void;
type Source = { actor: Presence["actor"]; connectionId?: string; changeId?: string };

export class CanvasState {
  private records: Records = new Map();
  private revision = 0;
  private readonly clients = new Map<string, Send>();
  private readonly presence = new Map<string, Presence>();

  connect(connectionId: string, send: Send): void {
    this.clients.set(connectionId, send);
    send(this.snapshot());
  }

  disconnect(connectionId: string): void {
    this.clients.delete(connectionId);
    for (const actor of ["human", "agent"] as const) {
      if (this.presence.delete(`${actor}:${connectionId}`)) {
        this.broadcast({ type: "tldraw:presence", actor, connectionId, cursor: null, selectedIds: [] });
      }
    }
  }

  inspect(ids?: string[]) {
    const filter = ids && new Set(ids.map(nativeId));
    const shapes = Array.from(this.records.values())
      .filter((record): record is TLShape => record.typeName === "shape" && (!filter || filter.has(record.id)))
      .map(describeShape);
    const presence = Array.from(this.presence.values()).map(({ actor, connectionId, cursor, selectedIds }) => ({
      actor,
      connectionId,
      cursor: cursor ? { x: Math.round(cursor.x * 10) / 10, y: Math.round(cursor.y * 10) / 10 } : null,
      selectedIds,
    }));
    return { revision: this.revision, shapes, presence };
  }

  apply(actions: Action[], source: Source = { actor: "agent" }) {
    const next = new Map(this.records);
    let deletedCursor: Presence["cursor"] = null;
    for (const action of actions) {
      const id = nativeId(action.shapeId);
      const current = next.get(id);
      switch (action.op) {
        case "create": {
          if (current) throw new Error(`Shape "${action.shapeId}" already exists`);
          let last: IndexKey | undefined;
          for (const record of next.values()) {
            if (record.typeName === "shape" && record.parentId === PAGE_ID && (!last || record.index > last)) {
              last = record.index;
            }
          }
          next.set(id, createFocusedShape(action, getIndexAbove(last)));
          break;
        }
        case "update":
          if (current?.typeName !== "shape") throw new Error(`Unknown shape "${action.shapeId}"`);
          next.set(id, patchFocusedShape(current, action));
          break;
        case "delete":
          if (source.actor === "agent" && current?.typeName === "shape") {
            deletedCursor = shapeCursor(next, current);
          }
          next.delete(id);
          removeDependents(next, new Set([id]));
          break;
      }
    }
    const patch = this.commit(next, source);
    if (source.actor === "agent" && (patch.upserts.length || patch.removes.length)) {
      let cursor = deletedCursor;
      for (let index = actions.length - 1; index >= 0; index--) {
        const action = actions[index];
        if (action.op === "delete") continue;
        const shape = next.get(nativeId(action.shapeId));
        if (shape?.typeName !== "shape") continue;
        cursor = shapeCursor(next, shape);
        break;
      }
      if (cursor) {
        this.setPresence({ actor: "agent", connectionId: source.connectionId ?? "agent", cursor, selectedIds: [] });
      }
    }
    return patch;
  }

  receive(connectionId: string, payload: unknown): void {
    const send = this.clients.get(connectionId);
    if (!send) return;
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
        case "tldraw:apply_ops":
        case "tldraw:exec":
          this.apply(message.actions, { actor: "agent", connectionId, changeId });
          break;
        case "tldraw:clear":
          this.commit(new Map(), { actor: "agent", connectionId, changeId });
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
          this.commit(next, { actor: "human", connectionId, changeId });
          break;
        }
        case "tldraw:presence":
          this.setPresence({
            actor: "human", connectionId, cursor: message.cursor,
            selectedIds: message.selectedIds.filter((id) => this.records.get(id as CanvasRecord["id"])?.typeName === "shape"),
          });
          break;
        case "tldraw:cursor":
          this.setPresence({ actor: "agent", connectionId, cursor: message.cursor, selectedIds: [] });
          break;
      }
    } catch (error) {
      send({ type: "tldraw:error", changeId, message: error instanceof Error ? error.message : String(error) });
    }
  }

  private snapshot(): CanvasEvent {
    return { type: "tldraw:snapshot", revision: this.revision, records: [...this.records.values()], presence: [...this.presence.values()] };
  }

  private commit(next: Records, source: Source) {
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
    this.records = next;
    if (upserts.length || removes.length) this.revision++;
    const patch = { type: "tldraw:patch", revision: this.revision, upserts, removes, ...source } as const;
    this.broadcast(patch);
    return patch;
  }

  private setPresence(presence: Presence): void {
    const key = `${presence.actor}:${presence.connectionId}`;
    if (presence.cursor || presence.selectedIds.length) this.presence.set(key, presence);
    else this.presence.delete(key);
    this.broadcast({ type: "tldraw:presence", ...presence });
  }

  private broadcast(event: CanvasEvent): void {
    for (const send of this.clients.values()) send(event);
  }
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
