import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import { markdown } from "@codemirror/lang-markdown";
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState, StateEffect, StateField, Transaction, type ChangeSpec } from "@codemirror/state";
import {
  Decoration, EditorView, WidgetType, drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap,
  lineNumbers, type DecorationSet,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import * as Y from "yjs";
import type { DocClientMessage, DocPresence, DocSummary } from "./doc-protocol.js";

export function encodeBytes(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function decodeBytes(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

const incoming = Symbol("remote update");
const syntax = HighlightStyle.define([
  { tag: tags.heading, color: "#78e4d8", fontWeight: "700" },
  { tag: [tags.keyword, tags.modifier], color: "#c5a6ff" },
  { tag: [tags.typeName, tags.className, tags.monospace], color: "#91d7ff" },
  { tag: [tags.string, tags.regexp], color: "#bfe88f" },
  { tag: [tags.number, tags.atom, tags.bool], color: "#ffc695" },
  { tag: [tags.comment, tags.quote], color: "#9daac0", fontStyle: "italic" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.link, color: "#91d7ff", textDecoration: "underline" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
]);
const showPeers = StateEffect.define<DecorationSet>();
const peerDecorations = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    return transaction.effects.find((effect) => effect.is(showPeers))?.value ?? value.map(transaction.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

class PeerCaret extends WidgetType {
  constructor(readonly connectionId: string, readonly name: string, readonly color: string) { super(); }

  eq(other: PeerCaret) {
    return this.connectionId === other.connectionId && this.name === other.name && this.color === other.color;
  }

  toDOM(): HTMLElement {
    const caret = document.createElement("span");
    caret.className = "peer-caret";
    caret.dataset.connectionId = this.connectionId;
    caret.style.setProperty("--peer-color", this.color);
    caret.setAttribute("aria-hidden", "true");
    const pill = document.createElement("span");
    pill.className = "peer-pill";
    pill.textContent = this.name;
    caret.append(pill);
    return caret;
  }
}

function toChanges(delta: Y.YTextEvent["delta"]): ChangeSpec[] {
  const changes: ChangeSpec[] = [];
  let from = 0, to = 0, insert = "";
  const flush = () => {
    if (from !== to || insert) changes.push({ from, to, insert });
    from = to;
    insert = "";
  };
  for (const part of delta) {
    if (part.retain) {
      flush();
      from += part.retain;
      to = from;
    }
    if (part.delete) to += part.delete;
    if (typeof part.insert === "string") insert += part.insert;
  }
  flush();
  return changes;
}

export class DocumentEditor {
  private readonly ydoc = new Y.Doc();
  private readonly text = this.ydoc.getText("content");
  private readonly editable = new Compartment();
  private readonly view: EditorView;
  private peers: DocPresence[] = [];
  private localSessionId = "";
  private cursorFrame = 0;
  private renderedFrame = 0;
  private lastCursor = "";
  private caretPositions = new Map<string, { head: string; x: number; y: number }>();
  private enabled = false;

  constructor(
    parent: HTMLElement,
    readonly summary: DocSummary,
    initialUpdate: string,
    private readonly send: (msg: DocClientMessage, bytes?: number) => void,
    private readonly onPosition: (line: number, column: number, length: number) => void,
  ) {
    Y.applyUpdate(this.ydoc, decodeBytes(initialUpdate), incoming);
    const language = summary.language === "typescript" ? [javascript({ typescript: true })]
      : [EditorView.lineWrapping, ...(summary.language === "markdown" ? [markdown()] : [])];
    this.view = new EditorView({
      parent,
      state: EditorState.create({
        doc: this.text.toString(),
        extensions: [
          EditorState.lineSeparator.of("\n"),
          EditorView.contentAttributes.of({ "aria-label": "Document editor", spellcheck: "false" }),
          EditorView.theme({}, { dark: true }),
          language, lineNumbers(), highlightActiveLineGutter(), highlightActiveLine(), drawSelection(),
          bracketMatching(), indentOnInput(), syntaxHighlighting(syntax),
          history(), keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          this.editable.of([EditorState.readOnly.of(true), EditorView.editable.of(false)]), peerDecorations,
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !update.transactions.some((tr) => tr.annotation(Transaction.remote))) {
              this.ydoc.transact(() => {
                update.changes.iterChanges((from, to, fromNew, _toNew, inserted) => {
                  if (to > from) this.text.delete(fromNew, to - from);
                  if (inserted.length) this.text.insert(fromNew, inserted.toString());
                });
              });
              this.schedulePeerRender();
            }
            if (update.selectionSet || update.docChanged || (update.focusChanged && this.view.hasFocus)) {
              this.scheduleCursor();
            }
          }),
        ],
      }),
    });
    this.text.observe((event, transaction) => {
      if (transaction.origin !== incoming) return;
      this.view.dispatch({
        changes: toChanges(event.delta),
        annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
      });
      this.schedulePeerRender();
    });
    this.ydoc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === incoming) return;
      this.send({ type: "doc:yjs_update", docId: summary.docId, update: encodeBytes(update) }, update.byteLength);
    });
  }

  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.view.dispatch({
      effects: this.editable.reconfigure([EditorState.readOnly.of(!enabled), EditorView.editable.of(enabled)]),
    });
    this.scheduleCursor();
  }

  apply(update: string): void {
    Y.applyUpdate(this.ydoc, decodeBytes(update), incoming);
  }

  setPresence(peers: DocPresence[], connectionId: string): void {
    this.peers = peers;
    this.localSessionId = connectionId;
    this.schedulePeerRender();
  }

  destroy(): void {
    cancelAnimationFrame(this.cursorFrame);
    cancelAnimationFrame(this.renderedFrame);
    this.view.destroy();
    this.ydoc.destroy();
  }

  private scheduleCursor(): void {
    if (this.cursorFrame) return;
    this.cursorFrame = requestAnimationFrame(() => {
      this.cursorFrame = 0;
      const { anchor, head, to, from } = this.view.state.selection.main;
      const line = this.view.state.doc.lineAt(head);
      this.onPosition(line.number, head - line.from + 1, to - from);
      if (!this.enabled || !this.view.hasFocus) return;
      const relative = (index: number, assoc: number) => encodeBytes(Y.encodeRelativePosition(
        Y.createRelativePositionFromTypeIndex(this.text, index, assoc),
      ));
      const relativeAnchor = relative(anchor, anchor <= head ? 0 : -1);
      const relativeHead = relative(head, head <= anchor ? 0 : -1);
      const key = `${relativeAnchor}:${relativeHead}`;
      if (key === this.lastCursor) return;
      this.lastCursor = key;
      this.send({ type: "doc:cursor", docId: this.summary.docId, anchor, head, relativeAnchor, relativeHead });
    });
  }

  private schedulePeerRender(): void {
    if (this.renderedFrame) return;
    this.renderedFrame = requestAnimationFrame(() => {
      this.renderedFrame = 0;
      const decorations = this.peers.flatMap((peer) => {
        if (peer.connectionId === this.localSessionId) return [];
        const resolve = (encoded: string) => {
          const position = Y.decodeRelativePosition(decodeBytes(encoded));
          return Y.createAbsolutePositionFromRelativePosition(position, this.ydoc)?.index;
        };
        const anchor = resolve(peer.relativeAnchor);
        const head = resolve(peer.relativeHead);
        if (anchor === undefined || head === undefined) return [];
        const name = peer.actor === "agent" ? peer.name : "Collaborator";
        const widgets = [Decoration.widget({ widget: new PeerCaret(peer.connectionId, name, peer.color), side: 1 }).range(head)];
        if (anchor !== head) {
          widgets.push(Decoration.mark({
            class: "peer-selection", attributes: { style: `--peer-color: ${peer.color}` },
          }).range(Math.min(anchor, head), Math.max(anchor, head)));
        }
        return widgets;
      });
      this.view.dispatch({ effects: showPeers.of(Decoration.set(decorations, true)) });
      this.glideCarets();
    });
  }

  /** Slides a caret from where it was last drawn when its owner moves it. */
  private glideCarets(): void {
    // Measure right after the redraw, so the caret never paints at its destination first.
    const { contentDOM } = this.view;
    const origin = contentDOM.getBoundingClientRect();
    const place = (element: HTMLElement) => {
      const { left, top } = element.getBoundingClientRect();
      return { x: left - origin.left, y: top - origin.top };
    };
    const previous = this.caretPositions;
    this.caretPositions = new Map();
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const element of contentDOM.querySelectorAll<HTMLElement>(".peer-caret")) {
      const running = element.getAnimations();
      const visible = place(element);
      for (const animation of running) animation.cancel();
      const rest = running.length ? place(element) : visible;
      const connectionId = element.dataset.connectionId!;
      const head = this.peers.find((peer) => peer.connectionId === connectionId)?.relativeHead ?? "";
      const last = previous.get(connectionId);
      this.caretPositions.set(connectionId, { head, ...rest });
      const from = running.length ? visible : last && last.head !== head ? last : undefined;
      if (reduced || !from || (from.x === rest.x && from.y === rest.y)) continue;
      element.animate(
        [{ transform: `translate(${from.x - rest.x}px, ${from.y - rest.y}px)` }, { transform: "none" }],
        { duration: 350, easing: "cubic-bezier(.2, .8, .2, 1)" },
      );
    }
  }
}
