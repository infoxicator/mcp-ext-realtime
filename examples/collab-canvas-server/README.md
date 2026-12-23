# Collaborative Whiteboard (`collab-canvas-server`)

> **Port:** `3102` · **Transport:** WebSocket (`/realtime/ws`) · **Source ID:** `collab-canvas` · **State Resource:** `collab-canvas://board/state` · **MCP App:** `ui://collab-canvas/mcp-app.html`

A shared architecture diagram of typed nodes (`service`, `database`, `cache`, `queue`, `note`) and labeled connections. People drag and select nodes live inside the sandboxed MCP App; models read and edit the exact same board through stateless MCP tools with optimistic revision checks.

![Collaborative whiteboard running in the MCP Realtime Host Playground](../../docs/screenshots/collab-canvas-server.png)

## How It Works

```mermaid
flowchart LR
  App["Sandboxed Whiteboard App\n(connect-src 'none')"] <-->|"postMessage (drags, pointers, patches)"| Host["MCP Realtime Host"]
  Host <-->|"WebSocket /realtime/ws"| Server["collab-canvas-server (:3102)"]
  Model["Model / Agent"] -->|"add_node, update_node, connect_nodes..."| Server
  Server -->|"stateResource OR observations (<= 2 Hz)"| Host
  Host -->|"Latest state text"| Model
```

### Tools

| Tool | What it does |
| --- | --- |
| `open_collab_board` | Opens the App (`ui://collab-canvas/mcp-app.html`) and returns the board + realtime reference |
| `get_board` | Returns the board's nodes, connections, selections, and recent changes |
| `add_node` | Adds a `service`, `database`, `cache`, `queue`, or `note` |
| `update_node` | Moves or renames an existing node (guarded by `revision`) |
| `delete_node` | Deletes a node and its connections (guarded by `revision`) |
| `connect_nodes` | Connects two nodes with an optional label |
| `reset_board` | Resets the board back to the default architecture |

### Concurrency & State Model

- Edits to existing nodes take the **board revision** the model last saw. If someone changed the node after that, the edit is refused and the reason says who did what.
- Anyone can pause tool edits on the board. That is a cooperative request to models, not access control.
- **The state** lists the nodes, connections, what each person has selected, and the changes of the last five minutes with who made them. The resource `collab-canvas://board/state` and the observations on `collab-canvas` carry the **exact same text**. Pointer positions are omitted from text state. Everyone who can reach the server sees the whole board.

## How to Run

### Standalone

```bash
pnpm build:ext && pnpm --filter @mcp-realtime/collab-canvas-server dev
```

Or run with the Host Playground (`pnpm start`) and open **http://localhost:8080** → **Feeds** → **Collaborative whiteboard**.

### Headless CLI

```bash
# Send a cursor message as a view would and observe live state
pnpm cli --url http://localhost:3102/mcp --source collab-canvas \
  --send '{"type":"cursor:move","actor":"agent","x":420,"y":180}' --duration 3

# Compare subscribed resource vs. realtime observations at 80 ms RTT
pnpm cli --url http://localhost:3102/mcp --source collab-canvas --compare --delay 80 --duration 10
```

## Show the Comparison

1. Open the board (with **Compare** active in the Host Playground or `--compare` in the CLI). Click **Service**, **Cache**, and **Note**, a few seconds apart. Each click is one update both ways.
2. Drag a node around for five seconds. The board changes many times a second, and both ways coalesce to **at most two updates a second**.
3. Ask the model to rename the node, or to move it while you drag it. The second should be refused because of the revision conflict.

## How to Test

```bash
pnpm --filter @mcp-realtime/collab-canvas-server test
```

## Existing MCP Features or Realtime?

| Part | What it gives this demo |
| --- | --- |
| **Only tools** | A model can read and edit the board. It learns of a person's edit when it next reads. |
| **Resource subscription** | The host hears of each change and reads the board again. No App needed. |
| **Events** | Not used. *"Ben deleted a node"* could be one, for a model that must not miss it. |
| **App** | A person sees and edits the board. Without realtime, the App would need its own connection to the server, or a tool call for each step of a drag. |
| **Realtime connection** | Carries drags, pointers, and board changes between the App and the server, and the state as observations. |

### For realtime here (Pros)
- The App needs a live channel anyway, so observations add no extra request, and the host can see and close that channel.
- Drags and pointers are frequent and small.

### Against (Cons)
- The model's side works fully without it. A model that takes a turn every few seconds gains little from getting a node's position one round trip sooner.
- If the App opened its own connection, tools and a subscription would cover the rest.

## This Demo or tldraw?

They overlap: both are shared canvases with live pointers, selections, and edits by tools. They differ in what the model works with:
- **Here (`collab-canvas`)**: a diagram with meaning — typed nodes and connections, one small tool for each action.
- **In [`tldraw-mcp-server`](../tldraw-mcp-server/README.md)**: a freehand drawing — any shape or ink, edited in batches, inside an existing third-party editor.

Both are useful if you want to know whether a live state works for a third-party editor as well as for a purpose-built one. If you need only one to compare the two ways to follow state, use this one, because its state is easier to read.
