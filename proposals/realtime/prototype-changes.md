# What changed in the prototype

What was removed or replaced in the code when the `channels` prototype became `realtime`, why it existed, and why it
went. Changes to the design itself are in [decisions.md](decisions.md).

The old version is commit `8ce7010`. To look at a removed file, run `git show 8ce7010:<path>`.

These are the author's choices for a prototype. Where the working group has a real choice, such as the two ways to
follow live state, both options are still here and working.

Since the [scope was widened again](decisions.md#why-we-widened-the-scope-again), one thing was added: a terminal that any host can use. See
[below](#added-by-the-terminal-experiment).

## Across the repository

| What it was | Why it existed | Why it went | Replaced by |
| --- | --- | --- | --- |
| `channels/*` methods and names | First version of the design | Renamed, by the author's decision | `realtime/*`, with no compatibility layer |
| Messages that a model sent to act, such as `tldraw:apply_ops`, `doc:insert` and `synth:patch` | The model's only way to act | They returned no reliable result. The model was told that edits worked when they had not | Tools, which refuse outdated changes and say why |
| `actor` in messages | Said who acted | Anyone could claim to be anyone | The authorized caller |
| Source ID, profile and parameters in tool results | Told the model what to open | The model had to copy them | A reference in the result's `_meta` |
| Message schemas and hints for each source | Told a host what it could send | They did not say what a model should see | A description of the current state, written by the server |

## Host and command-line client

| What it was | Why it existed | Why it went | Replaced by |
| --- | --- | --- | --- |
| `legacy-sources.ts` | Schemas and hints for each source | Messages are private to a server and its App | Servers' tools and state |
| Bridge code, prompts and suggestions for each demo | Made the demos act before servers had tools | A host should work with any server | Server tools and one general instruction |
| `mcp_list_servers`, `mcp_call_tool` | Gave the model access to any server | The model did not see the tools' real schemas | Each server's tools, under their own names |
| `realtime_open`, `realtime_send`, `realtime_inspect` | Let the model open sources and send raw messages | The model was told edits worked when they had not | References in tool results, tools and live state |
| `read_live_doc_selection` | Read the user's selection in one demo | One server only | The server includes the selection in its state |
| `openHostSource` and defaults for each server | Opened known sources | One server at a time | `SourceController` |
| `/api/gemini/describe` | Described one video frame | No longer needed | Sampled frames in each turn |
| `disco-prompt.ts` | Understood music prompts without an API key | One server only | Nothing |
| Mock scripts for each demo | Demos without an API key | One server at a time | A mock that calls the tool you name. It does not understand free text |
| "Stop" and "Share" buttons | Stopped sharing media and state | Easy to miss, and tools still showed the content | Pause and Resume, which cover both |
| State number in the model's context | Showed the order of states | It differed between the two ways to follow state | Nothing |
| CLI `--terminal`, shortcuts and default address | Terminal demo from a shell | One server only | First, JSON lines with no interactive terminal. **That went too far** ([decisions](decisions.md#what-we-concluded-too-early)). It is back, for any server with the [terminal profile](profiles/terminal.md) |

Two behaviours changed. The model can no longer open a source that no tool result refers to; the user opens it under
Feeds. And the host waits up to 1 second, not 750 ms, for new state after a tool call.

**Tests:** `disco-bridge`, `disco-prompt`, `live-doc`, `live-pty` and `tldraw-live-canvas` checked the removed code and
were deleted. `any-server`, `compare`, `no-server-code` and the CLI test replace them. `live-call` and `agent-providers`
were rewritten.

## Data servers

| What it was | Why it existed | Why it went | Replaced by |
| --- | --- | --- | --- |
| `doc:ack` and its test | Told a sender what happened to an edit | Tools return results | Tool results |
| Whiteboard: `agent:request` | Asked the host's model for help | Private to one demo | The standard App message, `ui/message` |
| Whiteboard: "Live comparison" panel | Showed the benefit of a live connection | Its numbers had never been measured | The host's Compare panel and the [evidence](../../evidence/README.md) |
| Terminal: one for each connection | Kept viewers apart | Tools could not reach it | One for each caller |
| Terminal: its own `Host` and `Origin` check | Blocked other websites | The MCP SDK refuses the same requests | The SDK's check, with a test |
| Terminal: output as plain text | Showed the model what was printed | It differed from what the user saw | The terminal's screen |
| `open_ops_console`: system summary in the result | Convenience | Another tool returns it | `get_system_info` |
| Temperature alert as live state | One way to report everything | Events can recover an alert missed while disconnected | An MCP Event |
| `docs/DEMO_2_COLLAB_CANVAS.md`, `docs/DEMO_3_LIVE_OPS.md` | Build instructions | The work was finished | Each server's README |

## Video and audio servers

`examples/live-audio-server` is new: one source sends sound, and one listens to the user.

`examples/computer-ears-server` is new: what an app on the computer plays, as a source of its own. It showed that a host asked about a source
without saying what it was opened with, so a user could not tell one app from every app. Both hosts now show the parameters.

| What it was | Why it existed | Why it went | Replaced by |
| --- | --- | --- | --- |
| **Security camera:** model moved it and added notes by message | Its only way to act | No reliable result | `move_camera`, `set_camera_spotlight`, `flag_camera_event` |
| One source for both cameras | Simple | Each needs its own state resource | One source for each camera |
| A camera position for each connection | Kept viewers apart | A tool needs one real camera | One shared position |
| Text describing objects in the scene | Helped a model without video | The point is that the model sees the video | Nothing |
| Model could add simulated events | Side effect of a shared connection | Only the user should | Nothing |
| "Moving" a webcam or screen | Accepted by default | Only the numbers changed | A refusal |
| **Public feeds:** three copies of the video and weather code | Built separately | Nearly identical | `packages/video-feed` |
| Separate messages for flags, sightings and bookmarks | One set for each server | Same purpose | One kind of note |
| Notes for each connection | Simple storage | Tools could not reach them | Notes for each caller |
| An unavailable feed silently showing another | Fallback | Misleading | A refusal, or a labelled test pattern |
| NASA banner, objects and badges | Highlighted findings | Repeated the notes or the picture | The list of notes |
| Manual telemetry refresh, archive addresses, unused fields | Early features | Not needed, or not used | Nothing |
| **Shared browser:** model acted over the connection | Its only way to act | No approval or reliable result | Tools |
| Model could take control from the user | Let it act | It could interrupt the user | `browser_ask_user`. Only the user hands back control |
| `connectionId` in tools and state | Found the right browser | An internal ID for a model to handle | The caller's own browser |
| One Chrome for each connection | Kept viewers apart | Tools need it with no connection open | One for each caller, closed after five idle minutes |
| Page address and landmarks as structured data | Machine-readable state | Could contain what the user typed | Text that leaves out typed content |
| Model could hover, right-click, double-click and press key combinations | Came with that connection | Not carried over to the tools | Nothing yet |
| Model's typing added to a field | Default behaviour | A retry repeated the text | It replaces the field |

## Added by the terminal experiment

| What | Why | Replaces |
| --- | --- | --- |
| `packages/terminal-profile` | What a host and server agree on for a terminal | Nothing |
| `interactions` on a source | Says which profiles it offers | Nothing |
| Command-line host: a full terminal, with Ctrl-] for commands | People can use an unfamiliar terminal with no App | The JSON lines `pty:input` and `pty:resize`. Scripts now use `type "<text>"` |
| Live Ops terminal: bytes, size and control from the profile | The App and any other host share one terminal | Its private messages `pty:input`, `pty:output`, `pty:resize` and `pty:sync`. The rest, such as presets and alerts, stay private |
| Live Ops: a person's key keeps the model out until they hand control back | The model could type into a half-finished line | "Last input" only showed who typed |
| `pty_start` refers to the terminal | A host can open what the model started | Only `open_ops_console` did |

## Kept, with doubts

| What | Doubt |
| --- | --- |
| NASA video server | It has no case for `realtime`: it is mostly recorded, and its live part is text |
| Tokyo traffic and watering hole servers | Weak case. One public feed would be enough |
| Both whiteboards | They overlap. One is small enough to read, and the other shows an existing editor |
| ChatGPT polyfill | Not used as evidence. It keeps its old name and code |
