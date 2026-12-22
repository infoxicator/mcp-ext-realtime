# Live tldraw canvas

The real tldraw editor on port 3107, shared by people in the App and models with tools.
[ARCHITECTURE.md](ARCHITECTURE.md) explains how it works and compares it with the official tldraw App.

Run it with `pnpm build:ext && pnpm --filter @mcp-realtime/tldraw-mcp-server dev` (Node.js 22.12 or later), and its tests with
`pnpm --filter @mcp-realtime/tldraw-mcp-server test`.

| Tool | What it does |
| --- | --- |
| `connect_tldraw_canvas` | Opens the App and returns the canvas |
| `tldraw_get_shapes` | Returns exact shape properties, pointers and selections |
| `tldraw_apply_actions`, `tldraw_clear_canvas` | Edit the drawing |
| `tldraw_point_at` | Shows the agent's pointer without editing |

An edit takes the canvas revision the model last saw. If someone changed one of its shapes after that, the whole batch is
refused and the reason says who did what.

**The state** lists the shapes (the 60 changed last, on a large canvas), what each person has selected, and the changes of the
last five minutes with who made them. The resource `tldraw://canvas/state` and the observations on the `tldraw-live-canvas`
source carry the same text. Ink is listed as a `draw` shape with a position: text does not say what it depicts. Everyone who can
reach the server sees the whole canvas.

## Existing MCP features or realtime?

| Part | What it gives this demo |
| --- | --- |
| Only tools | A model can read and edit the drawing. It learns of a person's edit when it next reads. |
| Resource subscription | The host hears of each change and reads the canvas again. No App needed. |
| Events | Not used. |
| App | The full tldraw editor. The official App saves checkpoints and gives the model its shapes with `ui/update-model-context`, with no live connection between editors. |
| Realtime connection | Carries every stroke and pointer between editors, and the state as observations. |

**For realtime here:** ink is a fast stream of small changes, and this is the only one of the two canvases that uses an existing
editor, so it shows that the host needs no tldraw code. Observations share the connection the editor already uses.

**Against:** the fast stream is for people. The model gets the same text, at most twice a second, either way. The official App shows
that a useful canvas can be built without a live connection, if edits from others may arrive later.

## Show the comparison

1. Open the canvas. Add a rectangle, then a note, a few seconds apart, and select one. Each is one update both ways.
2. Draw with the pen without stopping for five seconds. The canvas changes many times a second, and both ways send at most two
   updates a second.
3. Ask the model to change the color of the shape you are dragging. It should be refused.

[collab-canvas](../collab-canvas-server/README.md#this-demo-or-tldraw) says how the two canvases differ and when each is useful.
