import { App, PostMessageTransport } from "@modelcontextprotocol/ext-apps";
import { RealtimeAppClient } from "@mcp-realtime/ext-realtime/app-bridge";
import { SOURCE_ID, type DocClientMessage, type DocPresence, type DocServerMessage, type DocSummary } from "./doc-protocol.js";
import { DocumentEditor } from "./editor.js";
import "./styles.css";

const app = new App({ name: "Live co-editor", version: "0.1.0" }, {}, { autoResize: false });
const connection = document.querySelector<HTMLElement>("#connection")!;
const picker = document.querySelector<HTMLSelectElement>("#documents")!;
const newButton = document.querySelector<HTMLButtonElement>("#new-document")!;
const peers = document.querySelector<HTMLElement>("#peers")!;
const editorParent = document.querySelector<HTMLElement>("#editor")!;
const waiting = document.querySelector<HTMLElement>("#waiting")!;
const language = document.querySelector<HTMLElement>("#language")!;
const bytes = document.querySelector<HTMLElement>("#bytes")!;
const position = document.querySelector<HTMLElement>("#position")!;
const notice = document.querySelector<HTMLElement>("#notice")!;
const dialog = document.querySelector<HTMLDialogElement>("#new-dialog")!;
const filename = document.querySelector<HTMLInputElement>("#filename")!;
const form = document.querySelector<HTMLFormElement>("#new-form")!;
const cspButton = document.querySelector<HTMLButtonElement>("#test-csp")!;
const cspResult = document.querySelector<HTMLElement>("#csp-result")!;

let editor: DocumentEditor | undefined;
let catalog: DocSummary[] = [];
let presence: DocPresence[] = [];
let awaitingDocId: string | undefined;
let syncedBytes = 0;
let syncedSession: string | undefined;
const source = new RealtimeAppClient();
const formatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

function showNotice(text: string) {
  notice.textContent = text;
  notice.hidden = !text;
}

function countBytes(count: number) {
  syncedBytes += count;
  bytes.textContent = syncedBytes < 1024 ? `${syncedBytes} B synced` : `${formatter.format(syncedBytes / 1024)} KiB synced`;
}

function send(message: DocClientMessage, size?: number) {
  source.send(message);
  if (size) countBytes(size);
}

function activeSession(): string | undefined {
  return source.connectionState === "open" && source.info?.sourceId === SOURCE_ID ? source.info.connectionId : undefined;
}

function renderStatus() {
  const state = source.connectionState;
  const connected = Boolean(activeSession());
  const ready = connected && !!editor && !awaitingDocId;
  editor?.setEnabled(ready);
  picker.disabled = !ready;
  newButton.disabled = !ready;
  connection.dataset.state = ready ? "live" : state;
  connection.textContent = ready ? "Live · Yjs" : connected || state === "connecting" ? "Syncing…"
    : state === "closed" || state === "error" ? "Disconnected" : "Waiting for host";
  waiting.hidden = Boolean(editor);
  waiting.textContent = connected ? "Syncing the shared document…" : "Open the realtime source to start editing.";
}

function renderCatalog() {
  picker.replaceChildren(...catalog.map(({ docId }) => new Option(docId, docId)));
  picker.value = editor?.summary.docId ?? "";
}

function renderPeers() {
  const localId = source.info?.connectionId;
  editor?.setPresence(presence, localId ?? "");
  peers.replaceChildren(...presence.map((peer) => {
    const item = document.createElement("span");
    item.className = "peer";
    item.style.setProperty("--peer-color", peer.color);
    item.textContent = peer.connectionId === localId ? "You" : peer.actor === "agent" ? peer.name : "Collaborator";
    item.title = `Line ${peer.line}, column ${peer.column}`;
    return item;
  }));
}

function ensureSync() {
  const connectionId = activeSession();
  if (connectionId && syncedSession !== connectionId) {
    syncedSession = connectionId;
    awaitingDocId = undefined;
    send({ type: "doc:sync_request" });
  }
  renderStatus();
}

source.onAttach(ensureSync);
source.onStateChange((_state, error) => {
  if (error) showNotice(error);
  ensureSync();
});
source.onData((payload, { sender }) => {
  if (sender !== "server" || !payload || typeof payload !== "object" || !("type" in payload)) return;
  const event = payload as DocServerMessage;
  switch (event.type) {
    case "doc:sync":
      if (awaitingDocId && event.summary.docId !== awaitingDocId) break;
      awaitingDocId = undefined;
      catalog = event.documents;
      presence = event.presence;
      if (editor?.summary.docId === event.summary.docId) {
        editor.apply(event.update);
      } else {
        editor?.destroy();
        editor = new DocumentEditor(editorParent, event.summary, event.update, send, (line, col, length) => {
          position.textContent = `Ln ${line}, Col ${col}${length ? ` (${length} selected)` : ""}`;
        });
      }
      language.textContent = { markdown: "Markdown", typescript: "TypeScript", text: "Plain text" }[event.summary.language];
      countBytes(event.byteLength);
      renderCatalog();
      renderPeers();
      renderStatus();
      break;
    case "doc:yjs_update":
      if (editor?.summary.docId === event.summary.docId) {
        editor.apply(event.update);
        countBytes(event.byteLength);
      }
      break;
    case "doc:presence":
      if (editor?.summary.docId === event.docId) {
        presence = event.presence;
        renderPeers();
      }
      break;
    case "doc:catalog":
      catalog = event.documents;
      renderCatalog();
      break;
    case "doc:error":
      // The model sent this request, and the host reports the failure to it.
      if (event.requestId) break;
      awaitingDocId = undefined;
      showNotice(event.message);
      renderCatalog();
      renderStatus();
      break;
  }
});

function switchDocument(docId: string, create = false) {
  showNotice("");
  awaitingDocId = docId;
  renderStatus();
  send({ type: "doc:switch_doc", docId, create });
}

picker.addEventListener("change", () => switchDocument(picker.value));
newButton.addEventListener("click", () => { form.reset(); dialog.showModal(); });
document.querySelector("#cancel-new")!.addEventListener("click", () => dialog.close());
form.addEventListener("submit", (event) => {
  event.preventDefault();
  dialog.close();
  switchDocument(filename.value, true);
});

cspButton.addEventListener("click", async () => {
  cspButton.disabled = true;
  cspResult.textContent = "Testing direct access…";
  delete cspResult.dataset.blocked;
  const result = await source.runCspExfilTest();
  cspResult.dataset.blocked = String(result.blocked);
  cspResult.textContent = result.blocked ? "Direct fetch and WebSocket blocked" : "Direct network access was not blocked";
  cspResult.title = result.detail;
  cspButton.disabled = false;
});

app.onteardown = async () => {
  editor?.destroy();
  source.dispose();
  return {};
};
void app.connect(new PostMessageTransport(window.parent, window.parent))
  .catch((error: unknown) => showNotice(error instanceof Error ? error.message : String(error)));
