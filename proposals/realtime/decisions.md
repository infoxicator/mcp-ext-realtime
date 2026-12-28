# Decisions and changes

How the realtime proposal and prototype reached their current form: what was removed or changed,
why, and where to find the old version.

This records the author's choices so far. It does not settle anything for the working group. The open
choices are in [discussion.md](discussion.md).

- **Current design:** [proposal.md](proposal.md). What the code implements is in [contract.md](contract.md), and
  [the status table](proposal.md#what-exists-today) separates the prototype, the experiments and the ideas not built
- **Earlier prototype:** commit `8ce7010`, the last one that used `channels`
- **What was removed or replaced in the code:** [prototype-changes.md](prototype-changes.md)

## Earlier documents

| Document | As of |
| --- | --- |
| [01 Brief](history/01-realtime-brief.md) | First brief, December 2026 |
| [02 Problem statement](history/02-problem-statement.md) | December 2026 |
| [03 Audio and video only draft](history/03-audio-video-only-draft.md) | First rewrite, 22 December 2026 |
| [04 Narrowed proposal](history/04-narrowed-proposal.md) and [05 its questions](history/05-narrowed-questions.md) | Commit `9dcad3b`, 22 December 2026 |
| [06 Widened proposal](history/06-widened-proposal.md) and [07 its questions](history/07-widened-questions.md) | Commit `82604f0`, 22 December 2026 |

To see an original without changed links, run `git show 82604f0:proposals/realtime/proposal.md`, or the same with another commit or file.

## How the direction changed

| Stage | Direction | Why it changed |
| --- | --- | --- |
| 1. Channels prototype | `channels/*` methods, with a message schema for each source. The model could act by sending messages on the connection. | It worked, but the host needed separate code for every kind of source. |
| 2. Brief and problem statement | The same design, renamed `realtime` and presented as open questions. | It took few positions, and several claims were stronger than the evidence. |
| 3. Audio and video only | Live data left for later, because only media worked without custom host code. | Too narrow. The aim is to cover everything that current MCP cannot, including a person and a model sharing something live. |
| 4. Audio, video and live state | Observations tell the model what it needs to know. The model acts through tools. Every use case has to beat the simpler MCP option. | We measured it. In our tests, live state without media did not beat resource subscriptions or Events. |
| 5. Options for the group, with a narrow scope | Both ways to deliver live state, and both connection types, stay in the prototype. The proposal gives evidence and a recommendation, but suggests `realtime` only for audio and video. | It drew conclusions that the tests did not support, and closed questions that should be explored. See [below](#why-we-widened-the-scope-again). |
| 6. A broad question and a small first step | People, apps and models taking part in something live, whatever they exchange. One common lifecycle, with separate profiles decided by experiments. | It still assumed that live traffic needs its own connection, although the [terminal experiment](#what-the-terminal-experiment-changed) had worked without one. It missed two existing MCP features. |
| 7. Current: what an interaction means, apart from how it travels | One meaning on several bindings, tools and Events included. Two firm requirements: taking over the agent's own browser, and working with no App. | Aligned on 28 December 2026 with the [MCP SEP Guidelines](https://modelcontextprotocol.io/community/sep-guidelines), Extension Lifecycle (SEP-3392), Roadmap and Design Principles. |

## What the SEP guidelines review changed

On 28 December 2026 we reviewed the proposal against the official [MCP SEP Guidelines](https://modelcontextprotocol.io/community/sep-guidelines), [Extensions Overview (SEP-3392)](https://modelcontextprotocol.io/extensions/overview), [Roadmap (2026-11-16)](https://modelcontextprotocol.io/development/roadmap), [Design Principles](https://modelcontextprotocol.io/community/design-principles), [Release Cycle](https://modelcontextprotocol.io/community/release-cycle), and [Working Group rules](https://modelcontextprotocol.io/community/working-interest-groups).

**No code changed.** The technical direction and open experiments are unchanged; the edits prepare the proposal for working-group discussion, pre-review, and a future Extensions Track SEP.

| Before | Now | Why |
| --- | --- | --- |
| Header said only "Draft for discussion. Not a SEP." and linked to the old `mcp-realtime-channels-poc` repo URL | States pre-SEP status (`Status` unset until sponsored), **Extensions Track** type (Experimental → Beta → Stable, intended destination: Stable), target **September 2027** planning window (late January 2027), and updated `mcp-ext-realtime` repo link | Matches `seps/TEMPLATE.md`, Extension Lifecycle rules (must state Stable vs. Core destination), and the 6-month release cycle |
| Mentioned only "two independent implementations before an extension is stable" | Documents all three lifecycle gates: Experimental (WG/IG + `MAINTAINERS.md`, no SEP), Beta (first Extensions Track SEP + RFC 2119 text + official SDK reference implementation), Stable (second Extensions Track SEP + two independent interoperating implementations + `modelcontextprotocol/conformance` scenario & `sep-NNNN.yaml`) | Accurately reflects SEP-3392 and the SEP conformance test requirement (SEP-2484) |
| No Design Principles alignment section | Explicitly evaluates all eight MCP Design Principles, calling out and arguing the two active tensions (**Convergence over choice** and **Standardization over innovation**) and addressing **Capability over compensation** | [Design Principles](https://modelcontextprotocol.io/community/design-principles) requires proposals that cut against a principle to say so and argue why |
| No Backward Compatibility or Reference Implementation sections | Adds explicit **Backward compatibility** (no breaking core changes, disabled by default, `2026-07-28` / `2025-11-25` capability negotiation, graceful degradation, `revision` field rule) and runnable **Reference implementation** setup and test commands | Required by `seps/TEMPLATE.md` and [Prototype Requirements](https://modelcontextprotocol.io/community/sep-guidelines#prototype-requirements) |
| Did not connect to roadmap priority areas or pre-review | Maps directly to **Priority Area 1** (Tasks & Events + Transports + Agents IG composition review), **Priority Area 3** (Agent Identity / RFC 8693 for question 14), and **Priority Area 5** (extension contract), and adds the **pre-review** step in the SEP review queue | Roadmap-aligned proposals are prioritized in the SEP review queue; pre-review gives early Core Maintainer feedback without requiring a SEP number or sponsor |
| Question 7 treated Interest Groups and Working Groups similarly for sponsorship | Clarifies that an Interest Group can frame the problem and back an Experimental extension, while a **Working Group** must sponsor the SEP (or form a new WG via `#wg-ig-group-creation`) | Required by [SEP Guidelines](https://modelcontextprotocol.io/community/sep-guidelines#before-you-write) and [Working Groups and Interest Groups](https://modelcontextprotocol.io/community/working-interest-groups) |

## What the second review changed

On 22 December 2026 the same second AI model that wrote [the first review](#why-we-widened-the-scope-again) reviewed the proposal again, with more reasoning, and corrected its own first review. The author then confirmed two
requirements: **take over the exact browser the agent is using and hand it back at any moment**, and **realtime with no iframe or MCP App**, where the host follows a source for the model and the model
acts. This update was written on 23 December 2026. We checked both reviews against the specifications and our code first, and both needed corrections.

**No code changed.** Everything marked "candidate" below is an idea that nobody has built.

### Changes

| Before | Now | Why | Status |
| --- | --- | --- | --- |
| Live traffic travels over WebRTC or WebSocket | Meaning is separate from the binding, and tools with Events are one binding | The terminal worked on both | Candidate. One experiment supports it |
| The two designs for a terminal "performed the same" | Typical delay is similar. Traffic, requests, recovery and flow control are not, and loss and the cost of staying connected were not measured | Similar median delay does not make designs equal | Correction |
| The main browser example is a login page | It is taking over the agent's browser at any moment. Login is one example, compared with URL elicitation and Tasks | A login alone may not need anything new | Author's requirement |
| Working without an App was one advantage among others | It is a requirement | The author's intent | Author's requirement. Sources open with no App in the prototype. A host running an agent with no UI is not built |
| "The host cannot see, pause or stop" an App's stream | The host can restrict and close an App. No agreed way exists to manage one stream, or give it to a model | The old claim was wrong | Correction |
| Sources and connections | Sources, interactions and connections. A handle for the interaction is the first thing to try | A lost connection should not decide who has control | Candidate |
| Announce changes of control | The same, plus a control generation that the server checks just before acting | A late command can arrive after control has changed twice | Candidate |
| The server uses the authorized caller | The same for access. Who acted within one account is a separate, open question | The account does not say which participant acted | Open |
| Reconnecting was mostly a transport detail | Each profile states a recovery rule for each kind of data | Our terminal kept or dropped all keys typed offline, and neither is right by default | Candidate |
| Pausing protects a private moment | It protects against the model, not the host | The host shows the picture and passes on the keys | Correction |
| Continuous sources need a live model | A server or host could keep recent history for a model that takes turns. Several servers at once is an experiment | Cheaper, and it uses models people have | Open experiment |
| Ask Transports to sponsor the work | Start there, and ask where the meaning belongs | Its [charter](https://modelcontextprotocol.io/community/working-groups/transports) leaves out application-layer behavior | Correction, ours |
| First version: the lifecycle and one or two profiles | One profile, and no fixed methods until two bindings and a second implementer have tried it | Keep the first SEP small | Recommendation |

### Corrections to the first review

These are the reviewer's own.

- **It called terminals a strong case for `realtime`.** They are a strong case for an agreement. The experiment did not show that they need a connection of their own.
- **It treated Events as suitable only for separate occurrences.** They are ordered within a push or poll subscription and can carry structured data.
- **It missed URL elicitation and Tasks,** and so did we. It called the shared browser a strong case without comparing them. The case holds for taking over the same browser, not for a login alone.
- **It overstated the limits of Apps.** A host can restrict and close one, and an App works in any host that supports Apps.

### Corrections to the second review

- **It listed drawing strokes and timed telemetry as candidates for Events,** and left open whether they fit. [SEP-3415](https://modelcontextprotocol.io/seps/3415-events-extension) leaves multimedia and high-throughput streams out, has no flow control in the protocol, and does not order webhooks.
  Events stay a candidate at human speed.
- **"A 137-fold difference in bytes" is true of our test, not of the protocols.** Much of it is HTTP headers and JSON in one client.
- **One of its two races is already handled.** Our browser and terminal check control when a command runs, so a late command is refused while the person has control. The other, after the handback, is a real gap.
- **It said URL elicitation covers a login.** It covers one that the *server* needs. It does not sign in the agent's browser, unless its page shows that browser. The review did not consider that version, which may be the strongest rival to our main example.
- **The handover test it cites is ours,** and used scripts with no delayed commands. It says nothing about the race the review describes.
- **A trusted way to say who acted** needs more than a field. MCP already says that a client's description of itself is not verified.

### What stays the same

- Tools for actions with consequences, resources for current state, and Events for alerts.
- Speed is not the case for `realtime`. All results against it stay, here and in the [evidence](../../evidence/README.md).
- Audio, video and data all stay in scope. A wider choice of bindings is not a return to media only.
- Observations, WebSocket and WebRTC all keep working in the prototype.

## Why we widened the scope again

*This is the first review. Some of its conclusions were [corrected later](#corrections-to-the-first-review).*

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
| A live connection makes remote control faster | An App with its own connection was as fast or faster. The difference is that realtime needs no App, and the host can follow, pause and share the stream itself. |
| A host cannot stop an App's private connection | It can close the App, and can restrict where it connects. It has no agreed way to manage one stream or give it to a model. |
| Tools with Events performed the same as realtime for a terminal | Typical and slowest delays for a key were nearly the same. Traffic, requests, recovery and flow control were not. |
| Pausing the model's view keeps a password private | From the model. The host still handles it. |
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
