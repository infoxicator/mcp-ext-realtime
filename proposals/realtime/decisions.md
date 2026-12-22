# Decisions and changes

How the realtime proposal and prototype reached their current form: what was removed or changed,
why, and where to find the old version.

This records the author's choices so far. It does not settle anything for the working group. The open
choices are in [discussion.md](discussion.md).

- **Current design:** [proposal.md](proposal.md) and [contract.md](contract.md)
- **Earlier documents:** [brief](history/01-realtime-brief.md),
  [problem statement](history/02-problem-statement.md),
  [audio and video only draft](history/03-audio-video-only-draft.md),
  [narrowed proposal](history/04-narrowed-proposal.md) and its [questions](history/05-narrowed-questions.md)
- **Earlier prototype:** commit `8ce7010`, the last one that used `channels`
- **What was removed or replaced in the code:** [prototype-changes.md](prototype-changes.md)

## How the direction changed

| Stage | Direction | Why it changed |
| --- | --- | --- |
| 1. Channels prototype | `channels/*` methods, with a message schema for each source. The model could act by sending messages on the connection. | It worked, but the host needed separate code for every kind of source. |
| 2. Brief and problem statement | The same design, renamed `realtime` and presented as open questions. | It took few positions, and several claims were stronger than the evidence. |
| 3. Audio and video only | Live data left for later, because only media worked without custom host code. | Too narrow. The aim is to cover everything that current MCP cannot, including a person and a model sharing something live. |
| 4. Audio, video and live state | Observations tell the model what it needs to know. The model acts through tools. Every use case has to beat the simpler MCP option. | We measured it. In our tests, live state without media did not beat resource subscriptions or Events. |
| 5. Options for the group, with a narrow scope | Both ways to deliver live state, and both connection types, stay in the prototype. The proposal gives evidence and a recommendation, but suggests `realtime` only for audio and video. | It drew conclusions that the tests did not support, and closed questions that should be explored. See [below](#why-we-widened-the-scope-again). |
| 6. Current: a broad question and a small first step | People, apps and models taking part in something live, whatever they exchange. One common lifecycle, with separate profiles decided by experiments. | |

The first of those experiments, a terminal, is done. See [what it changed](#what-the-terminal-experiment-changed).

## Why we widened the scope again

On 22 December 2026 the proposal was reviewed by a second AI model, which had not worked on it. It
agreed with withdrawing the exaggerated claims, and with using tools for actions that have consequences. Its main criticism was that we had
**overcorrected: the evidence supported narrower claims, not a narrower goal.** The author agreed. We were giving up too early on ideas that
nobody had tried, when the purpose of this work is to experiment and discuss.

We checked its factual points against the specifications before changing anything.

### What was wrong with our reasoning

1. **We asked only whether today's features can do each task.** They often can. MCP Apps shows why that is not enough: servers could already
   return HTML, and what was missing was a form that every host understood.
2. **We tested live data in the form that resources already suit.** Our state was 548 characters of text, sent at most about twice a second, with
   older versions dropped. We then applied the result to terminals, drawing, telemetry and shared editing, which we had not tested.
3. **We measured delivery, not behaviour.** Nothing we ran shows what a model does better or worse with a live source.

### What we concluded too early

| We said | Why we said it | Why it was too early | Now |
| --- | --- | --- | --- |
| Use `realtime` only for continuous audio or video, or a person sharing control of it | Subscriptions and Events delivered live state quickly enough | Only small, replaceable text state was tested | [Question 11](discussion.md#11-which-interactions-beyond-media-deserve-a-shared-profile) is open, starting with a terminal |
| Shared documents and whiteboards are weak examples | Pi Roam's agent reads them only when asked | That is one way for an agent to take part. Roam itself is built on live connections, ordered changes and presence | A collaborative canvas is a main use again. Ordinary document reading still needs only tools |
| Traffic other than state is private to the server and its App | Schemas for each server did not help a model | It leaves a host unable to take part in an unfamiliar terminal or browser | Profiles, to be tested |
| The command-line terminal could go | It worked with one server only | It was also our only example of live data with no media and no App. The right fix is a shared profile, not removal | Rebuilt with a shared profile. See [the experiment](#what-the-terminal-experiment-changed) |
| State on the same connection as media stays in step with it | They share a connection | WebRTC delivers media and data by different mechanisms | [Question 10](discussion.md#10-how-should-a-host-relate-media-state-and-actions-in-time) |
| A fixed address cannot negotiate WebRTC, and anyone with a copy can use it | The one we tested was a WebSocket with no authentication | An HTTPS address can check a token and answer an offer. [WHIP](https://www.rfc-editor.org/rfc/rfc9725.html) does | A new option in [question 3](discussion.md#3-do-we-need-new-methods-or-only-an-agreed-address), not yet tested |
| A signal from the server is enough to protect private moments | It is automatic and simple | Private pictures may already be sent or buffered when it arrives | A confirmed handover, in [question 8](discussion.md#8-how-should-private-moments-be-handled) |
| Handover is a matter for each server | Rules differ between apps | Announcing who has control may still be common to browsers, terminals and desktops | [Question 9](discussion.md#9-should-mcp-define-a-common-way-to-hand-over-control) |
| The model never acts over the connection | Early messages gave no result, and the model was misled | True for edits. Pointers, temporary marks and sketches were never tried | Tools for actions with consequences. Light actions are open |
| Passing live traffic to an App belongs to the Apps extension | It keeps the two independent | It could leave the most useful experience depending on private code again | A companion profile, developed with the Apps extension |
| Compare designs by typical delay | It is easy to measure | A conversation wants fresh sound and a transcript wants all of it. Median delay shows neither | The next experiments measure outcomes |

### What we did not change

- **Events for alerts, and resources for current state,** are still the first choice. The review agreed. It also noted that replay is
  optional for Events, so our recovery result shows what a server can offer, not a guarantee.
- **Speed is not the case for `realtime`.** Those results stand.
- **Merging, presence and roles** stay with applications.
- **The claims below stay withdrawn.** A wider question is not a reason to bring them back.
- **Events are a serious option for ordered changes too.** In one of our tests they delivered every change as quickly as a live
  connection. The review did not raise this, and every data experiment should include it.

## What the terminal experiment changed

On 22 December 2026 we built a [terminal profile](profiles/terminal.md), a command-line host that uses it with any server, and the strongest versions we could with tools, tools with
Events, and SSH. The [results](../../evidence/README.md#10-an-unfamiliar-terminal) went both ways.

| Before | What we found | Now |
| --- | --- | --- |
| The command-line terminal had been removed because it worked with one server | With a shared profile the same idea works with any server that offers it | Restored, with no code for a server |
| A terminal was the "clearest test of whether live data has value of its own" | It showed the value of an agreement. It did not show that `realtime` is needed: tools with Events performed the same | [Question 11](discussion.md#11-which-interactions-beyond-media-deserve-a-shared-profile) sets out both, and SSH |
| We would drop data profiles if tools and Events did just as well | They do, but only after strangers agree on as much or more | The condition was not precise enough. The agreement and how it travels are now separate choices |
| Our first profile relied on the network to slow a fast program | Ctrl-C took 850 ms. The Events version did better by saying what it had received | We copied that. It now takes 100 to 153 ms |
| Handover was built for the browser only | Rules that a server applies alone failed, or never let the agent act | Control is part of the profile, and the recommendation in [question 9](discussion.md#9-should-mcp-define-a-common-way-to-hand-over-control) is firmer |

## What the agent conversation experiment changed

The proposal began with a wish to connect three assistants from different companies so that they can talk. With MCP Events it worked, but each answer took 15 to 25 seconds to
start. On 22 December 2026 we built a [conversation profile](profiles/conversation.md), an [example](../../examples/roundtable-server/README.md) and a host for live agents, and gave tools with Events
the same agreement. The [results](../../evidence/README.md#12-agents-that-talk-to-each-other) are mostly not about `realtime`.

| Before | What we found | Now |
| --- | --- | --- |
| Events seemed too slow for agents that talk | Delivery is a small part. Starting the agent takes most of the time, and words sent live by Events arrive almost as fast as with `realtime` | The proposal says that a host has to keep its agent live, and that `realtime` alone does not fix it |
| "Woken" and "continuous" were listed as separate ways to take part | They fit together: an Event invites, and the agent then stays | Said in the proposal |
| A terminal was the only tested profile for live data | A second, very different interaction gave the same answer: the agreement is needed, `realtime` is not shown to be | [Question 11](discussion.md#11-which-interactions-beyond-media-deserve-a-shared-profile) covers both |
| The caller is the account | A person and their agents share an account, so it does not say who speaks | The example gives each agent its own invitation. The general fix is an open question in the profile |
| Media is untrusted input | Voice models have no way to mark sound as coming from someone else | A security requirement: no tools with consequences for a model that hears other agents |
| WebSocket only for sources without media | Voice APIs take PCM over a WebSocket, so agents do too | The profile breaks the rule on purpose. [Question 2](discussion.md#2-webrtc-only-or-websocket-too) says so |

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
| Current state that changes quickly needs a live connection | For short text, a subscription cost one extra round trip, and an Event carrying the state was as fast. Other kinds of data were not tested. |
| An address cannot negotiate WebRTC | It can. One created by reading a resource did so in our tests, and a fixed HTTPS address with authentication can too. |
| WebRTC alone is enough for a first version (question 2) | We recommended this until we measured it. A WebSocket carried a microphone faster and lost nothing. WebRTC was better for video on slow and lossy links. |
| Transcription and conversation need a live connection | Tools did both at about the same speed. What is missing is a standard way for a host to know how. |
| A live connection makes remote control faster | An App with its own connection was as fast or faster. The difference is that realtime needs no App, and the host can see and stop it. |
| The gap is a missing ability | It is mostly a missing agreement. Tools can carry live audio, but no host can tell that they should. |
| A live connection suits alerts | It lost an alert raised while disconnected in 5 of 5 runs. Events recovered it every time, on a server that offers replay. |
| A model always needs live updates to work on a shared document or whiteboard | [Pi Roam](research/pi-roam.md) runs them without telling the agent about each change. Whether following each change enables something better is still open. |

## Considered and not recommended

The group may see these differently. Those marked with a question number are open.

| Idea | Why we do not recommend it |
| --- | --- |
| A fixed address with no authentication, such as `camera://host:9999` (question 3) | Anyone with a copy can use it. It may suit a trusted local network, and a URI may still be a good way to name a source. |
| A fresh address from reading a resource (question 3) | It works, and adds no method. As WHIP and WHEP define it, it carries media one way and no input. It is a strong alternative if the first version only covers one-way media. |
| A fixed HTTPS address with authentication (question 3) | Not rejected. It is the strongest alternative to an explicit open, and we have not tested it. |
| `realtime/refresh` | Opening again is simpler. We would add it only if the gap proves to be a problem. |
| Separate extensions for media and data | A shared browser needs both, and the two would define the same steps twice. |
| Presence, roles or merge rules in the protocol | The server holds the shared state, and each app needs different rules. |
| Compatibility with the `channels` names | It was a prototype with no known users outside this repository. |

## Left out of the proposal

- **The ChatGPT polyfill** in `extensions/chatgpt-channels-polyfill`. It changes how another product's
  page works, so it is not evidence for a standard. The code is still in the repository.
- **Details of vendors' private protocols.** They are not needed to explain the gap.
