# Decisions and changes

How the realtime proposal and prototype reached their current form: what was removed or changed,
why, and where to find the old version.

This records the author's choices so far. It does not settle anything for the working group. The open
choices are in [discussion.md](discussion.md).

- **Current design:** [proposal.md](proposal.md) and [contract.md](contract.md)
- **Earlier documents:** [brief](history/01-realtime-brief.md),
  [problem statement](history/02-problem-statement.md),
  [audio and video only draft](history/03-audio-video-only-draft.md)
- **Earlier prototype:** commit `8ce7010`, the last one that used `channels`
- **What was removed or replaced in the code:** [prototype-changes.md](prototype-changes.md)

## How the direction changed

| Stage | Direction | Why it changed |
| --- | --- | --- |
| 1. Channels prototype | `channels/*` methods, with a message schema for each source. The model could act by sending messages on the connection. | It worked, but the host needed separate code for every kind of source. |
| 2. Brief and problem statement | The same design, renamed `realtime` and presented as open questions. | It took few positions, and several claims were stronger than the evidence. |
| 3. Audio and video only | Live data left for later, because only media worked without custom host code. | Too narrow. The aim is to cover everything that current MCP cannot, including a person and a model sharing something live. |
| 4. Audio, video and live state | Observations tell the model what it needs to know. The model acts through tools. Every use case has to beat the simpler MCP option. | We measured it. In our tests, live state without media did not beat resource subscriptions or Events. |
| 5. Current: options for the group | Both ways to deliver live state, and both connection types, stay in the prototype. The proposal gives the evidence and a recommendation, and the group decides. | |

## Design changes

| Before | Now | Why |
| --- | --- | --- |
| Name `channels` | `realtime` | Author's decision. It says what the extension is for. |
| `clientMessageSchema`, `serverMessageSchema` | Removed. Application messages are opaque to the host. | Schemas told a host what it could send, not what the model should see. |
| `modelHints` | Removed. Replaced by observations. | Hints still left the host to interpret each source. |
| Host code to describe each source to the model | The server sends an observation | One host should work with any server. |
| Model acts by sending messages on the connection | Model acts through tools | Tools have schemas, approval and results. The model had been told that edits worked when the server had rejected or dropped them. |
| `actor` field in messages | The server uses the authorized caller | A field in a message can be forged. |
| "The path shows who acted," in the first contract draft | The path is only a hint | An MCP App can call tools too, so a person's click can look like the model. |
| `appUri` in the source description | Removed. The tool links to its App in `_meta.ui`. | Keeps the extension separate from MCP Apps. |
| Model reads an ID from the tool result and asks to open it | Host recognizes a reference in the result's `_meta` | A handoff should not depend on the model copying an ID. |
| Ticket in the WebSocket URL | Ticket sent as a WebSocket subprotocol | URLs end up in logs. |
| Expiry reported but not enforced on WebRTC | `authorizedUntil` enforced on every connection | Access has to end when authorization does. |
| Anyone with the ID could close a connection | Only the same caller can | An ID is not a credential. |
| Caller identified by a hash of the access token, in the first new version | Caller is the account | One person on two hosts counted as two people, and as someone new after a token refresh. |
| Tickets and connections held in one process | A store that instances can share | A second instance rejected the first one's ticket, and closing through it did nothing. |

## Claims withdrawn

| Claim | What we found |
| --- | --- |
| The control plane is "100% stateless" | A live connection is state, and one server instance holds it. |
| Message schemas make sources self-describing | The host still had separate code for each data source. |
| Raw binary messages were demonstrated | The library supported them, but no demo used them. |
| MCP Apps cannot trigger a turn, and allowing connections is a security hole | `ui/message` can start a turn, and `connectDomains` is the standard way to allow connections. The remaining gaps are that hosts cannot see an App's private connection, and that Apps need a UI. |
| Six servers "prove" the design | They come from one author and one host. They show that it is feasible, not that it is interoperable. |
| Without an App, the only alternative for live state is repeated tool calls | A resource subscription followed by a read is stronger. |
| Snapshots miss what happens between them | A tool can return recent history. At the same image rate, realtime missed exactly the same events. |
| Results come back only after the user stops speaking | Not when audio is sent to a tool in short chunks. |
| Fast-changing state needs a live connection | A subscription cost one extra round trip, and an Event carrying the state was as fast. |
| An address cannot negotiate WebRTC | A fixed one cannot. An address that is created by reading a resource, and works once, can. |
| WebRTC only is enough for a first version (question 2) | We recommended this until we measured it. A WebSocket carried a microphone faster and lost nothing. WebRTC was better for video on slow and lossy links. |
| Transcription and conversation need a live connection | Tools did both at about the same speed. What is missing is a standard way for a host to know how. |
| A live connection makes remote control faster | An App with its own connection was as fast or faster. The difference is that realtime needs no App, and the host can see and stop it. |
| The gap is a missing ability | It is mostly a missing agreement. Tools can carry live audio, but no host can tell that they should. |
| A live connection suits alerts | It lost an alert raised while disconnected in 5 of 5 runs. Events recovered it every time. |
| Shared documents and whiteboards are main examples | [Pi Roam](research/pi-roam.md) runs them without telling the agent about each change. They can often work with tools, subscriptions and an App. |

## Considered and not recommended

The group may see these differently. Those marked with a question number are open.

| Idea | Why we do not recommend it |
| --- | --- |
| A fixed URL such as `camera://host:9999` with no open request (question 3) | It cannot carry the WebRTC exchange or short-lived access. A URI may still be a good way to name a source. |
| A fresh address from reading a resource (question 3) | It works, and adds no method. It carries media one way and no input, so a shared browser needs more. It is the strongest alternative if the first version only covers one-way media. |
| `realtime/refresh` | Opening again is simpler. We would add it only if the gap proves to be a problem. |
| Separate extensions for media and data | A shared browser needs both, and the two would define the same steps twice. |
| Presence, roles or merge rules in the protocol | The server holds the shared state, and each app needs different rules. |
| Compatibility with the `channels` names | It was a prototype with no known users outside this repository. |

## Left out of the proposal

- **The ChatGPT polyfill** in `extensions/chatgpt-channels-polyfill`. It changes how another product's
  page works, so it is not evidence for a standard. The code is still in the repository.
- **Details of vendors' private protocols.** They are not needed to explain the gap.
