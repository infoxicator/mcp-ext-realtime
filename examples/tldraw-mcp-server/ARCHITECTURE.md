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

## Host-owned connection

`POST http://localhost:3107/mcp` exposes the stateless
`io.modelcontextprotocol/realtime` control plane (`realtime/list`,
`realtime/open`, `realtime/close`). `connect_tldraw_canvas` returns the
`realtime/open` parameters. The host redeems the ticket at
`ws://localhost:3107/realtime/ws` and fans out `tldraw-live-canvas` events to the
`ui://tldraw/mcp-app.html` iframe and Model Bridge. `GET /health` advertises
the source and `PORT` overrides the listener for local testing.

The real `<Tldraw />` editor runs inside the existing SEP-1865 sandbox. Vite
embeds the SDK CSS, font files, and individual SVG icons in one HTML resource and the
editor uses the built-in English catalog. The host sends no CSP domain
allowlists. The iframe edits through `useRealtimeApp()` over the App Bridge
relay under HTTP `connect-src 'none'`. The toolbar proof button calls the
shared CSP test. The editing path issues zero `updateModelContext` calls.

The Node server holds one in-memory page. It validates native shape and binding
records with the SDK schema, applies each batch atomically, and broadcasts only
the records changed by that batch. The iframe subscribes to user store changes,
streams freehand strokes, moves and deletes, and rebases unacknowledged edits
over server patches. Peers receive ephemeral cursors and human selections.
Editing different properties of a record merges those properties. Conflicting
writes to the same property resolve in server arrival order. The toolbar
measures the local edit acknowledgement round trip. The Chromium smoke test
observed 2.1 ms on localhost, loaded all 16 bundled fonts and made zero external
iframe requests during drawing and sync.

`tldraw_get_shapes` reads flat shape descriptions. `tldraw_apply_actions` and
the live `tldraw:apply_ops` and `tldraw:exec` messages share the same validated
create, update, and delete actions. Send `tldraw:cursor` with
`{"cursor":{"x":120,"y":100}}` to show the agent cursor at a page position, or
`tldraw:clear` to clear the page. The Host Model Bridge maintains the current
shapes and selection from the source and can send these actions. In the
default zero-key mock mode, use the source's suggested sticky-note prompt to
see an agent edit and cursor. Drawing, text, groups, frames, and arrow bindings
are shared. Media imports, embeds, additional pages, and restart persistence
are outside this local drawing demo.

## Try it

With Node.js 22.12 or newer, run `pnpm start`. In the Realtime Host's
**Chat** view, select **Feeds** and then **Live tldraw canvas**.
To apply a shape through the same endpoint headlessly:

```sh
pnpm --filter @mcp-realtime/headless-cli start \
  --url http://localhost:3107/mcp --source tldraw-live-canvas --duration 2 \
  --send '{"type":"tldraw:apply_ops","actions":[{"op":"create","_type":"rectangle","shapeId":"demo","x":80,"y":100,"w":180,"h":96,"text":"Realtime"}]}'
```
