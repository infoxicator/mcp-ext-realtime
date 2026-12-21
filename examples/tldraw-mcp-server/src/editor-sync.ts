import { isEqual } from "@tldraw/utils";
import type { Editor, RecordsDiff, TLRecord } from "tldraw";
import {
  applyRecordEdit, editedId, type CanvasEvent, type CanvasRecord, type RecordEdit,
} from "./canvas-protocol.js";

type Pending = { edits: RecordEdit[]; sentAt: number };

// Keep unacknowledged local edits visible while applying the server's ordered
// patches. Only affected records are rebased, including a rejected local edit.
export class EditorSync {
  private readonly confirmed = new Map<CanvasRecord["id"], CanvasRecord>();
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly editor: Editor) {}

  enqueue(changeId: string, edits: RecordEdit[]): void {
    this.pending.set(changeId, { edits, sentAt: performance.now() });
  }

  reset(records: CanvasRecord[]): void {
    this.pending.clear();
    this.confirmed.clear();
    const ids = new Set(this.editor.store.allRecords().filter(isCanvasRecord).map((record) => record.id));
    for (const record of records) {
      this.confirmed.set(record.id, record);
      ids.add(record.id);
    }
    this.reconcile(ids);
  }

  receive(event: Extract<CanvasEvent, { type: "tldraw:patch" | "tldraw:error" }>, connectionId: string) {
    const ids = new Set<CanvasRecord["id"]>();
    let roundTripMs: number | undefined;
    if (event.changeId && (event.type === "tldraw:error" || event.connectionId === connectionId)) {
      const acknowledged = this.pending.get(event.changeId);
      if (acknowledged) {
        this.pending.delete(event.changeId);
        for (const edit of acknowledged.edits) ids.add(editedId(edit));
        if (event.type === "tldraw:patch") roundTripMs = performance.now() - acknowledged.sentAt;
      }
    }
    if (event.type === "tldraw:patch") {
      for (const id of event.removes) {
        this.confirmed.delete(id);
        ids.add(id);
      }
      for (const record of event.upserts) {
        this.confirmed.set(record.id, record);
        ids.add(record.id);
      }
    }
    this.reconcile(ids);
    return roundTripMs;
  }

  private reconcile(ids: Set<CanvasRecord["id"]>): void {
    if (!ids.size) return;
    const visible = new Map([...ids].map((id) => [id, this.confirmed.get(id)]));
    for (const { edits } of this.pending.values()) {
      for (const edit of edits) {
        const id = editedId(edit);
        if (visible.has(id)) visible.set(id, applyRecordEdit(visible.get(id), edit));
      }
    }
    const diff: RecordsDiff<TLRecord> = { added: {}, updated: {}, removed: {} };
    for (const [id, record] of visible) {
      const current = this.editor.store.get(id);
      if (record && !current) diff.added[id] = record;
      else if (record && current && !isEqual(record, current)) diff.updated[id] = [current, record];
      else if (!record && current) diff.removed[id] = current;
    }
    // The server already resolved document side effects, such as cascading
    // deletions. The editor should not derive extra document edits on replay.
    const editor = this.editor;
    editor.store.mergeRemoteChanges(() => {
      editor.store.applyDiff(diff, { runCallbacks: false });
      if (Object.keys(diff.removed).length) {
        const editing = editor.getEditingShapeId();
        if (editing && !editor.getShape(editing)) editor.setEditingShape(null);
        const selected = editor.getSelectedShapeIds();
        const remaining = selected.filter((id) => editor.getShape(id));
        if (remaining.length !== selected.length) editor.setSelectedShapes(remaining);
      }
    });
  }
}

function isCanvasRecord(record: TLRecord): record is CanvasRecord {
  return record.typeName === "shape" || record.typeName === "binding";
}

export function toRecordEdits(diff: RecordsDiff<TLRecord>): RecordEdit[] {
  const edits: RecordEdit[] = [];
  for (const record of Object.values(diff.added)) {
    if (isCanvasRecord(record)) edits.push({ op: "put", record: { ...record, props: { ...record.props } } });
  }
  for (const [previous, next] of Object.values(diff.updated)) {
    if (!isCanvasRecord(previous) || !isCanvasRecord(next)) continue;
    const { props: beforeProps, ...before } = previous;
    const { props: afterProps, ...after } = next;
    edits.push({
      op: "update", id: next.id,
      fields: changedFields(before, after),
      props: changedFields({ ...beforeProps }, { ...afterProps }),
    });
  }
  for (const record of Object.values(diff.removed)) {
    if (isCanvasRecord(record)) edits.push({ op: "remove", id: record.id });
  }
  return edits;
}

function changedFields(before: Record<string, unknown>, after: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(after).filter(([key, value]) => before[key] !== value));
}
