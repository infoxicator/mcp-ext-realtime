# Live tldraw Canvas (`tldraw-mcp-server`)

> **Port:** `3107` · **Transport:** WebSocket (`/realtime/ws`) · **Source ID:** `tldraw-live-canvas` · **State Resource:** `tldraw://canvas/state` · **MCP App:** `ui://tldraw/mcp-app.html`

The real **`<Tldraw />`** drawing editor running completely offline inside a tamper-proof `connect-src 'none'` MCP App sandbox, shared live by people in the App and models acting through stateless MCP tools. See [ARCHITECTURE.md](ARCHITECTURE.md) for a deep dive and comparison with the official tldraw MCP App.

![Live tldraw canvas running inside the connect-src none sandbox in the Host Playground](../../docs/screenshots/tldraw-mcp-server.png)

## How It Works

```mermaid
flowchart LR
  App["Sandboxed <Tldraw /> App\n(bundled CSS/fonts/SVG, connect-src 'none')"] <-->|"postMessage (native record diffs + cursors)"| Host["MCP Realtime Host"]
  Host <-->|"WebSocket /realtime/ws"| Server["tldraw-mcp-server (:3107)\nIn-memory tldraw store"]
  Model["Model / Agent"] -->|"tldraw_apply_actions, tldraw_point_at..."| Server
  Server -->|"tldraw://canvas/state OR observations"| Host
  Host -->|"Text shape summary"| Model
```

### Tools

| Tool | What it does |
| --- | --- |
| `connect_tldraw_canvas` | Opens the App (`ui://tldraw/mcp-app.html`) and returns the canvas + realtime reference |
| `tldraw_get_shapes` | Returns exact shape properties, pointers, and selections |
| `tldraw_apply_actions` | Creates, updates, or deletes shapes atomically (guarded by `revision`) |
| `tldraw_clear_canvas` | Clears the entire canvas (guarded by `revision`) |
| `tldraw_point_at` | Shows the agent's live pointer on the canvas without editing any shapes |

### Concurrency & State Model

- Every edit takes the **canvas revision** the model last saw. If someone changed one of the targeted shapes after that, the entire batch is refused and the reason says who did what.
- **The state** lists the shapes (the 60 changed most recently on a large canvas), what each person has selected, and the changes of the last five minutes with who made them. The resource `tldraw://canvas/state` and the observations on `tldraw-live-canvas` carry the exact same text.
- Freehand ink is listed as a `draw` shape with a position: text does not say what it depicts. Everyone who can reach the server sees the whole canvas.

## How to Run

### Prerequisites

- **Node.js 22.12 or later**

### Standalone

```bash
pnpm build:ext && pnpm --filter @mcp-realtime/tldraw-mcp-server dev
```

Or run with the Host Playground (`pnpm start`) and open **http://localhost:8080** → **Feeds** → **Live tldraw canvas**.

### Headless CLI

```bash
# Compare subscribed resource vs. realtime observations at 80 ms RTT
pnpm cli --url http://localhost:3107/mcp --source tldraw-live-canvas --compare --delay 80
```

## Show the Comparison

1. Open the canvas (with **Compare** open in the Host Playground or `--compare` in the CLI). Add a rectangle, then a note, a few seconds apart, and select one. Each is one update both ways.
2. Draw with the pen without stopping for five seconds. The canvas changes many times a second, and both ways send **at most two updates a second**.
3. Ask the model to change the color of the shape you are dragging. It should be refused due to the revision conflict.

## How to Test

```bash
pnpm --filter @mcp-realtime/tldraw-mcp-server test
```

## Existing MCP Features or Realtime?

| Part | What it gives this demo |
| --- | --- |
| **Only tools** | A model can read and edit the drawing. It learns of a person's edit when it next reads. |
| **Resource subscription** | The host hears of each change and reads the canvas again. No App needed. |
| **Events** | Not used. |
| **App** | The full tldraw editor. The official App saves checkpoints and gives the model its shapes with `ui/update-model-context`, with no live connection between editors. |
| **Realtime connection** | Carries every stroke and pointer between editors, and the state as observations. |

### For realtime here (Pros)
- Ink is a fast stream of small changes, and this is the only one of the two canvases that uses an existing third-party editor — proving the host needs **zero tldraw-specific code**.
- Observations share the connection the editor already uses.

### Against (Cons)
- The fast stream is for people. The model gets the same text, at most twice a second, either way.
- The official App shows that a useful canvas can be built without a live connection, if edits from others may arrive later.

See [collab-canvas: This demo or tldraw?](../collab-canvas-server/README.md#this-demo-or-tldraw) for how the two canvases differ and when each is useful.
