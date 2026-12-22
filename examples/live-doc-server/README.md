# Live documents

A Yjs document and code editor on port 3110. People type in the App, and models edit with tools.

Run it with `pnpm build:ext && pnpm live-doc`, and its tests with `pnpm test:live-doc`.

| Tool | What it does |
| --- | --- |
| `open_live_doc` | Opens the App and returns the state |
| `doc_get_state` | Returns a full document with numbered lines, cursors and the selection |
| `doc_apply_edit` | `replace_selection`, `replace_match`, `insert` or `replace_range` |
| `doc_create` | Adds an empty document |

An edit says what the model expects to find: the selected text, the text to replace, or the document's revision for an insert. If
a person changed it in the meantime, the edit is refused and the reason says what is there now.

**The state** lists the documents with their revisions, where each person's cursor is, the text they have selected with the lines
around it, and the changes of the last five minutes with who made them. It leaves out the full text, which `doc_get_state`
returns. The resource `live-doc://documents/state` and the observations on the `live-crdt-doc` source carry the same text.
Everyone who can reach the server sees all documents.

## Existing MCP features or realtime?

| Part | What it gives this demo |
| --- | --- |
| Only tools | A model can read, create and edit documents. "Rewrite what I selected" works, because it can read the selection when asked. |
| Resource subscription | The host knows the current selection before the user asks, without a call from the model. No App needed. |
| Events | Not used. "A document was published" would be an Event. A moving selection is not. |
| App | The editor. Alone, it could save with tool calls and give the model its own user's selection with `ui/update-model-context`, but it would not show other people typing. |
| Realtime connection | Carries Yjs updates and cursors between editors, and the state as observations. |

**For realtime here:** people see each other type, and Yjs merges their edits without locks. That needs a fast path in both
directions. Observations share the connection that the editor already uses.

**Against:** the model needs the selection when the user asks for something, not at each keystroke. A tool call at that moment
gives it the same text. A host that wants it earlier can subscribe to the resource.

## Show the comparison

1. Open the editor and select a heading, then another, a few seconds apart. Each selection is one update both ways.
2. Type a sentence without stopping. The document changes with each key, and both ways send at most two updates a second.
3. Ask the model to rewrite your selection, and change that text before it answers. The edit should be refused.
