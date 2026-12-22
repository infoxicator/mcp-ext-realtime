# Collaborative whiteboard

A shared architecture diagram on port 3102. People drag nodes in the App. Models edit the same board with tools.

Run it with `pnpm build:ext && pnpm --filter @mcp-realtime/collab-canvas-server dev`, and its tests with
`pnpm --filter @mcp-realtime/collab-canvas-server test`.

| Tool | What it does |
| --- | --- |
| `open_collab_board` | Opens the App and returns the board |
| `get_board` | Returns the board |
| `add_node`, `update_node`, `delete_node`, `connect_nodes`, `reset_board` | Edit it |

Edits to existing nodes take the board revision the model last saw. If someone changed the node after that, the edit is
refused and the reason says who did what. Anyone can pause edits with tools on the board. That is a request to models, not
access control.

**The state** lists the nodes, connections, what each person has selected, and the changes of the last five minutes with
who made them. The resource `collab-canvas://board/state` and the observations on the `collab-canvas` source carry the same
text. Pointer positions are not in it. Everyone who can reach the server sees the whole board.

## Existing MCP features or realtime?

| Part | What it gives this demo |
| --- | --- |
| Only tools | A model can read and edit the board. It learns of a person's edit when it next reads. |
| Resource subscription | The host hears of each change and reads the board again. No App needed. |
| Events | Not used. "Ben deleted a node" could be one, for a model that must not miss it. |
| App | A person sees and edits the board. Without realtime, the App would need its own connection to the server, or a tool call for each step of a drag. |
| Realtime connection | Carries drags, pointers and board changes between the App and the server, and the state as observations. |

**For realtime here:** the App needs a live channel anyway, so observations add no request, and the host can see and close
that channel. Drags and pointers are frequent and small.

**Against:** the model's side works fully without it. A model that takes a turn every few seconds gains little from getting a
node's position one round trip sooner. If the App opened its own connection, tools and a subscription would cover the rest.

## Show the comparison

1. Open the board. Click **Service**, **Cache** and **Note**, a few seconds apart. Each click is one update both ways.
2. Drag a node around for five seconds. The board changes many times a second, and both ways send at most two updates a second.
3. Ask the model to rename the node, or to move it while you drag it. The second should be refused.

## This demo or tldraw?

They overlap: both are shared canvases with live pointers, selections and edits by tools. They differ in what the model works with.
Here it is a diagram with meaning: typed nodes and connections, one small tool for each action. In
[tldraw](../tldraw-mcp-server/README.md) it is a drawing: any shape or ink, edited in batches, in an existing editor.

Both are useful if you want to know whether a live state works for a third-party editor as well as for a purpose-built one.
If you need only one to compare the two ways to follow state, use this one, because its state is easier to read.
