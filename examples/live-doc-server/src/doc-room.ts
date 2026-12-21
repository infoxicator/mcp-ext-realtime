import * as Y from "yjs";
import {
  DEFAULT_DOC_ID, docClientMessage, editInput,
  type DocEdit, type DocPresence, type DocServerMessage, type DocSummary,
} from "./doc-protocol.js";
import { documents } from "./documents.js";

type RoomDoc = { id: string; ydoc: Y.Doc; text: Y.Text };
type Session = {
  docId: string;
  actor: "human" | "collaborator";
  color: string;
  send: (event: DocServerMessage) => void;
};
type Cursor = Pick<DocPresence, "connectionId" | "docId" | "actor" | "name" | "color" | "updatedAt"> & {
  anchor: Y.RelativePosition;
  head: Y.RelativePosition;
};

const peerColors = ["#55dbd1", "#8baaff", "#f7ab67", "#ed91bc"];
const agentColor = "#c39bff";
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

function resolvePosition(doc: RoomDoc, position: Y.RelativePosition): number | undefined {
  const resolved = Y.createAbsolutePositionFromRelativePosition(position, doc.ydoc);
  return resolved?.type === doc.text ? resolved.index : undefined;
}

function lineAt(text: string, offset: number) {
  const before = text.slice(0, offset);
  const line = before.split("\n").length;
  return { line, column: offset - before.lastIndexOf("\n") };
}

function numberedLines(lines: string[], start = 1): string {
  return lines.map((line, index) => `${index + start} | ${line}`).join("\n");
}

function contextAt(text: string, start: number, end: number): string {
  const lines = text.split("\n");
  const first = Math.max(0, lineAt(text, start).line - 3);
  const last = Math.min(lines.length, lineAt(text, end).line + 2);
  return numberedLines(lines.slice(first, last), first + 1);
}

function checkRange(length: number, start: number, end: number): void {
  if (start > end || end > length) throw new Error(`Invalid range [${start}, ${end}) for ${length} characters.`);
}

function wirePosition(doc: RoomDoc, encoded: string | undefined, offset: number, assoc: number) {
  if (encoded) {
    const position = Y.decodeRelativePosition(Buffer.from(encoded, "base64"));
    if (resolvePosition(doc, position) === undefined) throw new Error("Cursor position is unavailable. Sync the document first.");
    return position;
  }
  checkRange(doc.text.length, offset, offset);
  return Y.createRelativePositionFromTypeIndex(doc.text, offset, assoc);
}

export class DocRoom {
  private readonly docs = new Map<string, RoomDoc>();
  private readonly sessions = new Map<string, Session>();
  private readonly cursors = new Map<string, Cursor>();
  private activeDocId = DEFAULT_DOC_ID;
  private nextColor = 0;

  constructor() {
    for (const [id, text] of Object.entries(documents)) this.createDoc(id, text);
  }

  private createDoc(id: string, initialText = ""): RoomDoc {
    const ydoc = new Y.Doc();
    const text = ydoc.getText("content");
    if (initialText) text.insert(0, initialText);
    const doc = { id, ydoc, text };
    ydoc.on("update", (update: Uint8Array) => {
      this.broadcast({
        type: "doc:yjs_update", summary: this.summary(doc),
        update: base64(update), byteLength: update.byteLength,
      }, id);
    });
    this.docs.set(id, doc);
    return doc;
  }

  private getDoc(id: string): RoomDoc {
    const doc = this.docs.get(id);
    if (!doc) throw new Error(`Unknown document "${id}". Use doc:switch_doc with create: true to create it.`);
    return doc;
  }

  private summary(doc: RoomDoc): DocSummary {
    return {
      docId: doc.id,
      language: doc.id.endsWith(".md") ? "markdown" : doc.id.endsWith(".ts") ? "typescript" : "text",
      characterCount: doc.text.length,
      lineCount: doc.text.toString().split("\n").length,
    };
  }

  private catalog() {
    return [...this.docs.values()].map((doc) => this.summary(doc));
  }

  private setCursor(doc: RoomDoc, connectionId: string, actor: Cursor["actor"], color: string,
    anchor: Y.RelativePosition, head: Y.RelativePosition,
  ): void {
    // Insertion order breaks ties between cursor updates in the same millisecond.
    this.cursors.delete(connectionId);
    this.cursors.set(connectionId, {
      docId: doc.id, connectionId, actor, color, anchor, head, updatedAt: Date.now(),
      name: { human: "Human", collaborator: "Collaborator", agent: "Agent" }[actor],
    });
  }

  private setAgentCursor(doc: RoomDoc, connectionId: string, start: number, end: number): void {
    this.setCursor(doc, connectionId, "agent", agentColor,
      wirePosition(doc, undefined, start, 0), wirePosition(doc, undefined, end, start === end ? 0 : -1));
  }

  private presence(doc: RoomDoc): DocPresence[] {
    const text = doc.text.toString();
    const result: DocPresence[] = [];
    for (const cursor of this.cursors.values()) {
      if (cursor.docId !== doc.id) continue;
      const anchor = resolvePosition(doc, cursor.anchor);
      const head = resolvePosition(doc, cursor.head);
      if (anchor === undefined || head === undefined) continue;
      const selectionStart = Math.min(anchor, head);
      const selectionEnd = Math.max(anchor, head);
      result.push({
        ...cursor, anchor, head, ...lineAt(text, head), selectionStart, selectionEnd,
        selectedText: text.slice(selectionStart, selectionEnd),
        surroundingContext: contextAt(text, selectionStart, selectionEnd),
        relativeAnchor: base64(Y.encodeRelativePosition(cursor.anchor)),
        relativeHead: base64(Y.encodeRelativePosition(cursor.head)),
      });
    }
    return result;
  }

  private broadcast(event: DocServerMessage, docId?: string): void {
    for (const session of this.sessions.values()) {
      if (docId === undefined || session.docId === docId) session.send(event);
    }
  }

  private publishPresence(doc: RoomDoc): void {
    this.broadcast({ type: "doc:presence", docId: doc.id, presence: this.presence(doc) }, doc.id);
  }

  private sync(session: Session, stateVector?: string): void {
    const doc = this.getDoc(session.docId);
    const update = Y.encodeStateAsUpdate(doc.ydoc, stateVector ? Buffer.from(stateVector, "base64") : undefined);
    session.send({
      type: "doc:sync", summary: this.summary(doc), documents: this.catalog(), presence: this.presence(doc),
      update: base64(update), byteLength: update.byteLength,
    });
  }

  connect(id: string, send: Session["send"]): void {
    const actor = [...this.sessions.values()].some((peer) => peer.actor === "human") ? "collaborator" : "human";
    const color = peerColors[this.nextColor++ % peerColors.length];
    const session: Session = { docId: this.activeDocId, actor, color, send };
    this.sessions.set(id, session);
    this.sync(session);
  }

  disconnect(id: string): void {
    this.sessions.delete(id);
    const changed = new Set<string>();
    for (const cursorId of [id, `${id}:agent`]) {
      const cursor = this.cursors.get(cursorId);
      if (!cursor) continue;
      changed.add(cursor.docId);
      this.cursors.delete(cursorId);
    }
    for (const docId of changed) this.publishPresence(this.getDoc(docId));
  }

  receive(id: string, payload: unknown): void {
    const session = this.sessions.get(id);
    if (!session) return;
    const rawId = typeof payload === "object" && payload !== null && "requestId" in payload ? payload.requestId : undefined;
    const requestId = typeof rawId === "string" ? rawId : undefined;
    let edit: Extract<DocServerMessage, { type: "doc:ack" }>["edit"];
    try {
      const input = docClientMessage.parse(payload);
      switch (input.type) {
        case "doc:sync_request":
          if (input.docId && input.docId !== session.docId) throw new Error("Switch to the document before requesting sync.");
          this.sync(session, input.stateVector);
          break;
        case "doc:switch_doc": {
          const previous = this.getDoc(session.docId);
          const created = !this.docs.has(input.docId) && input.create;
          const doc = created ? this.createDoc(input.docId) : this.getDoc(input.docId);
          session.docId = this.activeDocId = doc.id;
          if (previous !== doc && this.cursors.delete(id)) this.publishPresence(previous);
          this.sync(session);
          if (created) this.broadcast({ type: "doc:catalog", documents: this.catalog() });
          break;
        }
        case "doc:cursor": {
          if (input.docId !== session.docId) throw new Error("Switch to the document before moving a cursor.");
          const doc = this.getDoc(input.docId);
          const agent = input.actor === "agent";
          const anchor = wirePosition(doc, input.relativeAnchor, input.anchor, input.anchor <= input.head ? 0 : -1);
          const head = wirePosition(doc, input.relativeHead, input.head, input.head <= input.anchor ? 0 : -1);
          if (!agent) this.activeDocId = doc.id;
          this.setCursor(doc, agent ? `${id}:agent` : id, agent ? "agent" : session.actor,
            agent ? agentColor : session.color, anchor, head);
          this.publishPresence(doc);
          break;
        }
        case "doc:yjs_update": {
          const doc = this.getDoc(input.docId);
          if (doc.id !== session.docId) throw new Error("Switch to the document before sending an update.");
          this.applyUpdate(doc, Buffer.from(input.update, "base64"), input.actor === "agent" ? `${id}:agent` : undefined);
          break;
        }
        case "doc:replace_selection":
        case "doc:replace_match":
        case "doc:insert":
        case "doc:replace_range": {
          const operation = editInput.parse({ ...input, operation: input.type.slice(4) });
          const { docId, diff, snippet } = this.applyEdit(operation, id, `${id}:agent`);
          edit = { docId, start: diff.start, end: diff.start + diff.inserted.length, snippet };
          break;
        }
      }
      if (requestId) session.send({ type: "doc:ack", requestId, edit });
    } catch (error) {
      session.send({ type: "doc:error", message: error instanceof Error ? error.message : String(error), requestId });
    }
  }

  private applyUpdate(doc: RoomDoc, update: Uint8Array, agentId?: string): void {
    let changed = false;
    const observe = (event: Y.YTextEvent) => {
      let position = 0;
      let start: number | undefined;
      let end = 0;
      for (const part of event.delta) {
        if (part.retain) position += part.retain;
        if (part.insert !== undefined || part.delete) {
          start ??= position;
          if (part.insert !== undefined) position += typeof part.insert === "string" ? part.insert.length : 1;
          end = position;
        }
      }
      if (start === undefined) return;
      changed = true;
      if (agentId) this.setAgentCursor(doc, agentId, start, end);
    };
    doc.text.observe(observe);
    try {
      Y.applyUpdate(doc.ydoc, update);
    } finally {
      doc.text.unobserve(observe);
    }
    if (changed) this.publishPresence(doc);
  }

  getState(id?: string, connectionId?: string) {
    const doc = this.getDoc(id ?? this.sessions.get(connectionId ?? "")?.docId ?? this.activeDocId);
    const text = doc.text.toString();
    const presence = this.presence(doc);
    return {
      ...this.summary(doc), text, numberedText: numberedLines(text.split("\n")), documents: this.catalog(), presence,
      selection: this.humanCursor(presence, connectionId) ?? null,
    };
  }

  private humanCursor(presence: DocPresence[], connectionId?: string): DocPresence | undefined {
    return [...presence].reverse().find((peer) => peer.actor !== "agent" && (!connectionId || peer.connectionId === connectionId));
  }

  applyEdit(edit: DocEdit, connectionId?: string, agentId = "agent") {
    const targetSession = edit.operation === "replace_selection" ? edit.selectionConnectionId ?? connectionId : connectionId;
    const doc = this.getDoc(edit.docId ?? this.sessions.get(targetSession ?? "")?.docId ?? this.activeDocId);
    const before = doc.text.toString();
    let start: number;
    let end: number;
    switch (edit.operation) {
      case "replace_selection": {
        const selection = this.humanCursor(this.presence(doc), targetSession);
        if (!selection?.selectedText) throw new Error("The requested human session has no selection in this document.");
        start = selection.selectionStart;
        end = selection.selectionEnd;
        break;
      }
      case "replace_match":
        start = before.indexOf(edit.match);
        if (start < 0) throw new Error("The exact match was not found.");
        if (before.indexOf(edit.match, start + 1) >= 0) throw new Error("The match is ambiguous. Supply more surrounding text.");
        end = start + edit.match.length;
        break;
      case "insert":
        start = end = edit.offset;
        break;
      case "replace_range":
        start = edit.start;
        end = edit.end;
        break;
    }

    checkRange(before.length, start, end);
    const removed = before.slice(start, end);
    if ("expectedText" in edit && edit.expectedText !== undefined && removed !== edit.expectedText) {
      throw new Error("The selected text has changed. Read the current document before retrying.");
    }
    const inserted = edit.text.replace(/\r\n?/g, "\n");
    if (removed !== inserted) {
      doc.ydoc.transact(() => {
        if (end > start) doc.text.delete(start, end - start);
        if (inserted) doc.text.insert(start, inserted);
      }, agentId);
    }
    const newEnd = start + inserted.length;
    this.setAgentCursor(doc, agentId, start, newEnd);
    this.publishPresence(doc);
    return { ...this.summary(doc), diff: { start, end, removed, inserted }, snippet: contextAt(doc.text.toString(), start, newEnd) };
  }
}
