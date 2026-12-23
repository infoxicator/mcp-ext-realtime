# Live Documents & Code Co-Editor (`live-doc-server`)

> **Port:** `3110` · **Transport:** WebSocket (`/realtime/ws`) · **Source ID:** `live-crdt-doc` · **State Resource:** `live-doc://documents/state` · **MCP App:** `ui://live-doc/mcp-app.html`

A collaborative **Yjs CRDT** document and code editor. People type concurrently inside the sandboxed MCP App (open two tabs to see live collaborator carets and selections merge without locks), while models inspect and edit the exact same documents through stateless MCP tools with an animated Agent cursor.

![Live document and code co-editor running in the MCP Realtime Host Playground](../../docs/screenshots/live-doc-server.png)

## How It Works

```mermaid
flowchart LR
  App["Sandboxed Yjs Editor App\n(connect-src 'none')"] <-->|"postMessage (Yjs CRDT updates + awareness)"| Host["MCP Realtime Host"]
  Host <-->|"WebSocket /realtime/ws"| Server["live-doc-server (:3110)\nIn-memory Yjs DocRoom"]
  Model["Model / Agent"] -->|"doc_get_state, doc_apply_edit, doc_create"| Server
  Server -->|"live-doc://documents/state OR observations"| Host
  Host -->|"Selections + revisions (<= 2 Hz)"| Model
```

### Tools

| Tool | What it does |
| --- | --- |
| `open_live_doc` | Opens the App (`ui://live-doc/mcp-app.html`) and returns the document summary + realtime reference |
| `doc_get_state` | Returns a full document with numbered lines, cursors, and each person's selection |
| `doc_apply_edit` | Applies `replace_selection`, `replace_match`, `insert`, or `replace_range` (with Agent cursor presence) |
| `doc_create` | Adds a new empty document that everyone can edit |

### Concurrency & State Model

- Every edit specifies what the model expects to find: the selected text, the text to replace, or the document's revision for an insert. If a person changed that text in the meantime, the edit is **refused** and the error shows what is there now.
- **The state** lists all documents with their revisions, where each person's cursor is, the text they have selected with surrounding lines, and the changes of the last five minutes with who made them. It omits the full document text (returned by `doc_get_state`). The resource `live-doc://documents/state` and observations on `live-crdt-doc` carry the exact same text.
- Documents and presence live in memory for the lifetime of the server. Everyone who can reach the server sees all documents.

## How to Run

### Standalone

```bash
pnpm build:ext && pnpm live-doc
```

Or run with the Host Playground (`pnpm start`) and open **http://localhost:8080** → **Feeds** → **Live document & code editor**. Pick the **Realtime SEP draft**, the **TypeScript router**, or create a named document. Open the same document in a second browser tab to watch collaborator carets and selections sync live.

### Headless CLI

```bash
pnpm cli --url http://localhost:3110/mcp --list
pnpm cli --url http://localhost:3110/mcp --call doc_get_state
pnpm cli --url http://localhost:3110/mcp --source live-crdt-doc --compare --delay 80
```

## Show the Comparison

1. Open the editor (with **Compare** active in the Host Playground or `--compare` in the CLI) and select a heading, then another, a few seconds apart. Each selection produces one update both ways.
2. Type a sentence without stopping. The document changes on every keystroke, and both subscribed resources and observations coalesce to **at most two updates a second**.
3. Ask the model to rewrite your selection, and edit that text yourself before it answers. The edit should be refused cleanly.

## How to Test

After building the extension (`pnpm build:ext`):

```bash
pnpm test:live-doc
```

Verifies Yjs CRDT convergence across peers, model/tool Agent cursor presence, CSP enforcement, and the headless CLI integration on port `13110`.

## Existing MCP Features or Realtime?

| Part | What it gives this demo |
| --- | --- |
| **Only tools** | A model can read, create, and edit documents. *"Rewrite what I selected"* works, because it can read the selection when asked. |
| **Resource subscription** | The host knows the current selection before the user asks, without a call from the model. No App needed. |
| **Events** | Not used. *"A document was published"* would be an Event; a moving selection is not. |
| **App** | The editor. Alone, it could save with tool calls and give the model its own user's selection with `ui/update-model-context`, but it would not show other people typing. |
| **Realtime connection** | Carries Yjs updates and cursors between editors, and the state as observations. |

### For realtime here (Pros)
- People see each other type, and Yjs merges their edits without locks. That needs a fast path in both directions.
- Observations share the connection that the editor already uses.

### Against (Cons)
- The model needs the selection when the user asks for something, not at each keystroke. A tool call at that moment gives it the same text.
- A host that wants it earlier can subscribe to the resource.
