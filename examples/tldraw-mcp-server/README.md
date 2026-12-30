# Live tldraw Canvas (`tldraw-mcp-server`)

> **Port:** `3107` · **Transport:** WebSocket (`/realtime/ws`), or WebRTC with video · **Source ID:** `tldraw-live-canvas` · **State Resource:** `tldraw://canvas/state` · **MCP App:** `ui://tldraw/mcp-app.html`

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

### Live video

The canvas is also a live screen, like the [shared browser](../browser-kvm-server/README.md): VP8 video over WebRTC, 960 x 600 at 12 frames a second. A host such as [ChatGPT with our extension](../../extensions/chatgpt-channels-polyfill/README.md) shows it to a model that sees video, so ink is no longer only "a `draw` shape".

- **How:** the server has the shapes and no pictures. While someone watches, it opens the same tldraw editor in a headless Chrome on this computer, and FFmpeg encodes that page. All viewers share it, and it closes with the last one.
- **What it shows:** the whole drawing and everyone's pointers, without the editor's buttons. It zooms out as the drawing grows, so it is not the part that you have zoomed in to.
- **What it needs:** Chrome or Chromium, and FFmpeg with `libvpx`. Without them, the server says so when it starts, and offers the WebSocket only.
- **One limit:** over WebRTC, one edit can be at most 256 KB, which is a few hundred shapes at once. The WebSocket has no such limit, and stays the default.

## How to Run

### Prerequisites

- **Node.js 22.12 or later**
- **Chrome or Chromium, and FFmpeg** with `libvpx` (optional, for the live video)

### Standalone

```bash
pnpm build:ext && pnpm --filter @mcp-realtime/tldraw-mcp-server dev
```

Or run with the Host Playground (`pnpm start`) and open **http://localhost:8080** → **Feeds** → **Live tldraw canvas**.

### License key

tldraw needs no key on `localhost`. On any other HTTPS host without a valid key, the editor goes blank after five seconds. Put yours in `examples/tldraw-mcp-server/.env.local`, which Git ignores, and build again:

```bash
VITE_TLDRAW_LICENSE_KEY=tldraw-...
```

The key is built into the App, so anyone who opens the App can read it. tldraw checks it against the domain of the page that the editor runs on. That is the **host's sandbox**, not this server. In ChatGPT it is a subdomain of `web-sandbox.oaiusercontent.com`.

### Host the canvas on your own domain

If your key does not cover the host's sandbox, put the canvas page on a domain that it does cover. The App is then a small page that shows yours in a frame, and passes the messages between it and the host. The MCP server and the drawing stay where they are.

1. Allow the hosts that may show the page, in `frame-ancestors` of `hosted/_headers`. ChatGPT and `localhost` are there.
2. Build the page, and publish the folder `dist/hosted` on any static host that reads `_headers`. On Cloudflare, use a Pages project if another company runs your domain's DNS, because a Worker cannot use such a domain. `wrangler pages project create` may make a Worker, so create the project with Cloudflare's API (`POST /accounts/<id>/pages/projects`). Add your domain to the project before you add its CNAME record. Then:
   ```bash
   pnpm --filter @mcp-realtime/tldraw-mcp-server build:canvas
   # From a folder outside this repository, which wrangler would take for a project
   npx wrangler pages deploy <repository>/examples/tldraw-mcp-server/dist/hosted --project-name <project> --branch main
   ```
3. Add its address to `.env.local`, and restart `pnpm chatgpt`:
   ```bash
   TLDRAW_CANVAS_URL=https://tldraw.example.com
   ```

`pnpm chatgpt` reads this setting, and the Host Playground does not: `localhost` needs no key. Publish the page again after you change the App or `canvas-protocol.ts`. The page may connect to `cdn.tldraw.com` only, where tldraw counts the use of its licenses. For ChatGPT's plugin directory, OpenAI asks you to justify a frame.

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
