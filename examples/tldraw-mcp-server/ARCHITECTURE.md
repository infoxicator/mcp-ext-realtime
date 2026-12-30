# Live tldraw MCP App

## Official app

The official tldraw MCP App serves its widget from a Cloudflare Worker and stores
canvas checkpoints in Durable Object SQLite. Its `search` tool exposes an
extracted Editor API. Its `exec` tool waits for the widget to receive code
through MCP App tool-input notifications, run it against a focused editor proxy,
and return the result through `_exec_callback`. The proxy translates flat
`_type` shapes and simple IDs to native tldraw records. The widget listens to
editor changes, debounces checkpoint saves by 500 ms, and publishes focused
shapes through `updateModelContext`. The inspected revision uses notifications
and a bounded callback wait. Its resource CSP allows direct CDN access for
assets. [Official app source at the inspected revision](https://github.com/tldraw/tldraw/tree/4ef85f2787670b6eaaf5e4f94786dac1bac9bd93/apps/mcp-app)

## This server

`connect_tldraw_canvas` opens the App and returns the canvas as text. A host with the realtime extension also finds a
reference to the `tldraw-live-canvas` source in the result. It opens the source with `realtime/open` and passes
application messages between the server and the `ui://tldraw/mcp-app.html` iframe.

The real `<Tldraw />` editor runs inside the SEP-1865 sandbox. Vite embeds the SDK CSS, font files and individual SVG icons
in one HTML resource, and the editor uses the built-in English catalog. The host sends no CSP domain allowlists, so the
iframe runs under `connect-src 'none'`. The toolbar button runs the shared CSP test.

The Node server holds one in-memory page. It validates native shape and binding records with the SDK schema, applies each
batch atomically, and broadcasts only the records changed by that batch. The iframe subscribes to user store changes, streams
ink, moves and deletes, and rebases unacknowledged edits over server patches. Peers receive pointers and selections. Editing
different properties of a record merges them. Conflicting writes to the same property resolve in server arrival order. The
toolbar shows the measured round trip of a local edit.

Models act with tools, which use flat shape descriptions and simple IDs that the server turns into native records. The model
reads one text description of the canvas, which feeds both the `tldraw://canvas/state` resource and the observations.

For video, the server opens `canvas-video.html` in a headless Chrome. It is the same editor without its UI, on a loopback address with
a random key, and it only receives changes. `PageVideo` from `browser-kvm-server` encodes it as VP8 for each WebRTC connection.

Drawing, text, groups, frames and arrow bindings are shared. Media imports, embeds, more pages and persistence are outside
this local demo.
