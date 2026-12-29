# Questions for the working group

[proposal.md](proposal.md) describes the problem and a candidate design. This page lists the choices we would like the group to make: the options, what we
know, what we recommend, and what would change our mind.

**None of these is settled.** The recommendations come from one author's prototype and tests. "Low" means that we want an experiment before anyone decides.

**These shape the work:**

| # | Question | Recommendation | Confidence |
| --- | --- | --- | --- |
| **12** | Does every live interaction need its own connection? | No. Define the meaning once, and try it on more than one binding | Medium. Two kinds of data compared |
| **9** | Should MCP define a common way to hand over control? | Yes, to announce it, and try a generation that refuses late commands | Medium to announce. Low for generations, tried only in a conversation |
| **13** | What should survive a lost connection? | Try an ordinary handle for the interaction, and a recovery rule for each data type | Low, not built |
| **15** | How can a model that takes turns use live sources from several servers? | Compare history on each server with history in the host | Low, no results here |
| **14** | How does a server know who is acting? | Separate a label for coordination from real authority | Low, not built |
| **11** | Which interactions, beyond media, deserve a shared profile? | A terminal first, then remote display and input. A conversation also works as one | Medium that it helps |
| **7** | Where does this work belong? | Start in Transports, and ask for a home for the rest | Low |

**These are about how to build it:**

| # | Question | Recommendation | Confidence |
| --- | --- | --- | --- |
| 1 | How should a model follow the current state? | A subscribed resource | Medium |
| 2 | WebRTC only, or WebSocket too? | Both allowed, neither required | Low |
| 3 | Do we need new methods, or only an agreed address? | An explicit open, compared with an authenticated address | Low |
| 4 | How does a host find a source? | A reference in a tool result first | Medium |
| 5 | Should the model act through tools or over the connection? | Tools for anything with consequences | High for those, open for light actions |
| 6 | Should the first version include the user's microphone and camera? | Only if media is the first profile, with separate consent | Medium |
| 8 | How should private moments be handled? | URL elicitation for secrets the server needs. A confirmed handover for the rest | Low, not built |
| 10 | How should a host relate media, state and actions in time? | Try revisions, then timestamps | Low, partly built |

Measurements are from the [evidence](../../evidence/README.md), which lists its limits. Earlier versions of this page are in [history](decisions.md#earlier-documents), with
[the reasons for each change](decisions.md).

## 1. How should a model follow the current state?

This is for information where **only the latest version matters**, such as which page a browser is on.

| Option | For | Against |
| --- | --- | --- |
| **A. Resource subscription** | Already in MCP. Needs no App and no live connection. | One more round trip and one read for each update. |
| **B. Observations,** sent on the live connection | One connection to manage and stop. The least data. | A new message for something MCP can do. Other hosts still need the state elsewhere. |
| **C. Events that carry the state** | As fast as B. Can recover what was missed, if the server offers replay. | No agreed payload to give a model. |

**What we know.** With an 80 ms round trip and one change a second, the typical delay was 124 ms for A, 41 ms for B and 42 ms for C. All reached the latest state. A model
taking a turn every two seconds had an outdated view 77% of the time with A, and 73% with B. The state was 548 characters, so this says little about larger or ordered data.

**Recommendation:** A. **We would choose B** if hosts are unlikely to support subscriptions, or if a live model does better with it.

## 2. WebRTC only, or WebSocket too?

This applies where an interaction needs its own connection ([question 12](#12-does-every-live-interaction-need-its-own-connection)).

| Option | For | Against |
| --- | --- | --- |
| **A. WebRTC only** | One thing to secure. Audio, video and data, with rate control. Better video on poor links. | Heavy for some servers. Needs relays on some networks. Slower to recover from an outage. |
| **B. Both allowed.** WebRTC for video, WebSocket for audio and data | Simple for servers without video. | Two paths to test and secure. Some pairs may not connect. |
| **C. WebSocket only** | The simplest. Fastest on a good link. | Blurrier video and longer freezes with loss. Everyone writes their own rate control. |

**What we know.** At an 80 ms round trip, median / slowest 5%:

| Task | WebSocket | WebRTC | Best version with tools |
| --- | --- | --- | --- |
| Microphone to text | **136 / 146 ms** | 181 / 198 ms | 179 / 228 ms |
| Same, 8% packet loss | 226 / **383 ms** | **181** / 681 ms | 204 / 514 ms |
| First sound of a spoken reply | **429 / 439 ms** | 519 / 556 ms | 468 / 513 ms |
| Same, 8% packet loss | 474 / 663 ms | 503 / **549 ms** | 478 / 747 ms |
| Age of the newest picture | **100 / 140 ms** | 273 / 320 ms | 120 / 220 ms |
| Same, 500 kbit/s link | 120 / 380 ms, blurrier | 260 / **313 ms**, sharper | 160 / 2,553 ms |

In outages of 2 and 5 seconds, WebRTC lost 6% and 16% of the words and was live again at once. A WebSocket and a tool that repeats late chunks lost none, and delivered them up to 5.5 seconds late. A
transcript wants the second, and a conversation may want the first. We did not test browsers, relays, proxies, real speech or a WebRTC tuned for low delay.

The [conversation profile](profiles/conversation.md) sends agents' sound as PCM over a WebSocket, because the voice APIs of OpenAI, xAI and Meta take exactly that, and a host without a browser then needs no WebRTC. That breaks the
prototype's own rule that a WebSocket is only for sources without media.

**Recommendation:** B. **We would choose A** if this leaves too many pairs that cannot connect, or if a tuned WebRTC closes the gap.

## 3. Do we need new methods, or only an agreed address?

| Option | For | Against |
| --- | --- | --- |
| **A. `realtime/open`** | One place for access, consent, a deadline and ending. Media both ways, state and input together. | New methods for every SDK and host. |
| **B. A fixed address with no authentication,** such as `camera://host:9999` | Very little to add. Fine on a trusted local network. | In our test, a stranger with a copy of the address got the video. |
| **C. A fixed HTTPS address with authentication** | No new MCP method. Checks access each time, as [WHIP](https://www.rfc-editor.org/rfc/rfc9725.html) allows. | Which token to send, consent, a deadline and ending still need rules. WHIP sends media one way. **Not tested.** |
| **D. A fresh address from reading a resource** | No new method. Works with WHIP, and with [WHEP](https://datatracker.ietf.org/doc/draft-ietf-wish-whep/), a draft for receiving. | One way each, with no channel for input. The read has a side effect. |
| **E. An ordinary tool with agreed fields** | Uses existing approval and authorization. | A method with another name, and the model could call it. |

**What we know.** A general host could use continuous video and a microphone on unfamiliar servers with A, B, D or E, and not with tools alone. So the gap is a missing agreement, and several
designs fill it. How the connection is opened does not change its speed.

**Recommendation:** A, but we have not compared it with C, its strongest rival. **We would choose C or D** if they do the same for a shared browser or a conversation with less to add. If
[question 12](#12-does-every-live-interaction-need-its-own-connection) ends with tools and Events, that binding needs none of these.

## 4. How does a host find a source?

| Option | For | Against |
| --- | --- | --- |
| **A. A reference in a tool result** | Follows from what the user asked for. | A person or an unattended host cannot browse. |
| **B. `realtime/list`** | Shows sources without a model. | Another list method. |
| **C. Sources are resources** with extra metadata | Uses existing listing, naming and subscriptions. | Reading a live source needs a defined meaning, such as a snapshot. **Not built.** |

**Recommendation:** A first, then try C. A separate list method should earn its place by doing something that resources cannot.

## 5. Should the model act through tools or over the connection?

| Option | For | Against |
| --- | --- | --- |
| **A. Tools** | Schema, approval and a result exist. Works without the extension. | One request for each action. |
| **B. Messages on the connection** | Light for very frequent actions. | Needs its own schema, approval and results. |

**What we know.** Our first prototype used B, and the model was told that edits had worked when the server had rejected or dropped them. That came from missing results, not from the connection, so it does not
rule out light actions such as an agent's pointer or a temporary mark. For a person's keys, the connection used 49 bytes each and a tool call 985, and overlapping calls sometimes arrived out of order.

**Recommendation:** A for anything with consequences, with conditions checked just before it runs ([question 9](#9-should-mcp-define-a-common-way-to-hand-over-control)). **We would allow B** for light
actions if an experiment shows that they help, and that losing one does no harm.

## 6. Should the first version include the user's microphone and camera?

| Option | For | Against |
| --- | --- | --- |
| **A. Yes** | One place for consent. A standard form for transcription and conversation. | The most sensitive data in the design. |
| **B. Not yet** | Smaller, with less privacy risk. | Hosts and servers keep agreeing privately on how to do it with tools. |

**What we know.** Tools can do this at a similar speed ([question 2](#2-webrtc-only-or-websocket-too)). What is missing is a way to say which tool wants the microphone, in what format, and that the host should
ask first.

**Recommendation:** decide it with the first profile. If that is media, A, with consent separate from opening the source. If it is a terminal, B.

## 7. Where does this work belong?

| Option | For | Against |
| --- | --- | --- |
| **A. Transports working group** (`#transports-wg`) | Owns bindings, ordering, reconnection and cross-cutting coordination. Follows a problem-first workflow in [`transports-wg`](https://github.com/modelcontextprotocol/transports-wg). Related work (PR #43) is there. | [Its charter](https://modelcontextprotocol.io/community/working-groups/transports) leaves out application-layer behavior, event semantics and domain-specific extensions. |
| **B. An existing group closer to the meaning.** The [Tasks and Events WG](https://modelcontextprotocol.io/community/working-groups/tasks-events), [Agents IG](https://modelcontextprotocol.io/community/interest-groups/agents), or [Apps WG](https://modelcontextprotocol.io/community/working-groups/apps) | Tasks & Events WG, Transports WG and Agents IG are already running the [Roadmap Priority Area 1 composition review](https://modelcontextprotocol.io/development/roadmap#1-agentic-messaging-primitives). | None covers people, agents and live media together. Apps covers interactive UI, and this must work without one. **An Interest Group can frame the problem and back an Experimental extension, but cannot sponsor a SEP**—only a Working Group (or Core Maintainers, by exception) can sponsor a SEP ([SEP Guidelines](https://modelcontextprotocol.io/community/sep-guidelines#before-you-write)). |
| **C. A new working group** (proposed via `#wg-ig-group-creation`) | Can bring in people who build media and live models, as the review of PR #43 suggested, and sponsor the Extensions Track SEP directly. | Needs Leads who commit 2–3 hours/week and sponsorship from at least two Core Maintainers or one Lead Maintainer ([Forming a group](https://modelcontextprotocol.io/community/working-interest-groups#forming-a-group)). Risks drifting from Tasks, Events and Transports. |

**Recommendation:** start with a problem statement in Transports WG and bring it to the Priority Area 1 composition review with Tasks & Events WG and Agents IG, optionally requesting a **pre-review** in the [SEP review queue](https://voting.modelcontextprotocol.io/p/seps). An [Experimental extension](https://modelcontextprotocol.io/extensions/overview#experimental-extensions) lives under `specification/experimental/` in an `ext-` repository or in an `experimental-ext-` repository, and only needs a Working Group or Interest Group behind it and an Extension Maintainer in `MAINTAINERS.md`. **We would choose C** (forming a dedicated Working Group) if no existing WG wants to sponsor the shared interaction semantics for a Beta SEP.

## 8. How should private moments be handled?

| Option | For | Against |
| --- | --- | --- |
| **A. The user pauses the model's view** | Needs nothing in the protocol. | People forget. |
| **B. The server signals a private moment** | Automatic. | Private pictures may already have been sent, or be in a buffer. |
| **C. A confirmed handover.** The host stops the model and its actions, and confirms. Only then does private activity start. | Nothing private is sent to the model first. | A wait and more rules. The server has to trust the host. |
| **D. Separate streams** for the person and the model | The server decides what each receives. | More work. The server has to know what to hide. |
| **E. [URL elicitation](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation#url-mode-elicitation-requests)** | **Keeps secrets from the host as well.** The host must open the address so that neither it nor the model can inspect the page or the input. In MCP today. | Does not by itself sign in the browser the agent uses. A page that shows that browser could, but we have not tried it. |

**A to D protect against the model, not against the host.** The host shows the picture and passes on the keys. That may be fine for a host the user trusts, and the user should know it.

**What we know.** The prototype keeps typed text out of the state, and its host can pause everything the model gets. The video still shows an email address typed at sign-in, unless the user pauses.

**Recommendation:** E when the server needs a secret or access to another service. C for taking over the agent's browser, with A always there. **We would choose D** where the server cannot trust the host, and
prefer E for everything if a page showing the live browser works well in practice.

## 9. Should MCP define a common way to hand over control?

| Option | For | Against |
| --- | --- | --- |
| **A. Leave it to each server** | Nothing to standardize. | A host cannot show who has control or offer "take over" for a server it does not know. |
| **B. A common way to announce it:** who has control, and a request to take or return it. The server keeps the rules. | One familiar control for people. Works on any binding. | A late command can still run after control has changed twice. |
| **C. B, plus a control generation.** The server changes a number at every handover, and refuses an action that carries an old one. | Late commands stay refused, also after the handback. | Each action has to carry it, and someone has to fill it in correctly. |
| **D. Common rules too,** such as "a person always wins" | Predictable. | Wrong for some uses, such as several people on one canvas. |

**What we know.** The browser and the terminal both ended with three modes (person, agent, shared), and a person's input takes control. In [a test with scripts](../../evidence/README.md#11-a-person-and-an-agent-in-one-terminal),
every rule that a server can apply alone either let the agent spoil the person's work or never gave it a turn. With explicit handover, none of 36 tasks went wrong. An agent waits for ever if the person forgets to
hand back. That test had no delayed commands.

The [conversation profile](profiles/conversation.md#acting-while-others-talk) tried C for [an agent that is about to act](../../evidence/README.md#12b-an-agent-that-is-about-to-act). When a person took control and handed it back while a request was on its way, the
wrong action ran in 20 of 20 cases without the number and in none of 20 with it. The number did not catch an objection that arrived just before the action. The server also had to check that nobody had spoken since.

**The late command.** Both servers check the mode when a command runs. That refuses a late command while the person has control, but not one that arrives after they hand back. A page revision would not catch
it either, if the page is the same.

**Open points for C**

- **Who fills it in?** If the host adds the current number as it sends, it hides a decision the model made earlier. It should be the number in the state that the model last saw.
- **When is it checked?** Immediately before the effect, not on arrival. An action that has started cannot be recalled, so a server should say what happened to it.
- **What does it belong to?** The interaction, so that a restarted server cannot reuse old numbers ([question 13](#13-what-should-survive-a-lost-connection)).

**Recommendation:** B, with C as the next experiment in the browser and the terminal. **We would choose A** if one definition does not fit both, and drop C if late commands turn out rare and
harmless. This is coordination between trusted parties, not access control ([question 14](#14-how-does-a-server-know-who-is-acting)).

## 10. How should a host relate media, state and actions in time?

A model sees a booking in the video. The user selects another, and the state changes before the video does. The model calls "cancel". Which booking did it mean?

| Option | For | Against |
| --- | --- | --- |
| **A. Nothing** | Enough when a person watches each step. | Wrong actions are possible, and hard to explain later. |
| **B. Conditions on actions.** "Cancel booking 7, if the state is still revision 41." | Works with ordinary tools. Several prototype tools do it, though not yet the browser's. | Does not cover what the model saw or heard. |
| **C. B, plus shared timestamps** | Can say what was visible, or what the user pointed at while speaking. | Needs a common clock, and support in live models. |

**What we know.** One connection does not solve this. [WebRTC data channels](https://www.rfc-editor.org/rfc/rfc8831.html) keep order only for ordered messages in one channel, and media travels separately. We have not measured how
often it causes a wrong action.

**Recommendation:** B in the shared browser, then C for drawing with speech. A state revision and a control generation answer different questions, and an action may need both. **We would choose A** if wrong actions are rare or harmless.

## 11. Which interactions, beyond media, deserve a shared profile?

Without a profile, a host can open an unfamiliar source and read a description of it, but cannot take part.

| Candidate | Why it might deserve one | Why it might not |
| --- | --- | --- |
| **Terminal** ([built](profiles/terminal.md)) | Output, keys, size and exit are well known. Useful with no App. | SSH exists. An App works where Apps do. |
| **Conversation** between agents and people ([built](profiles/conversation.md)) | Agents in different hosts can answer and stop each other before a message is complete. | Only useful if hosts keep agents live. Finished messages by Events are enough for most work. |
| **Remote display and input** | Browsers and desktops need the same pointer, keys and control. | A person can use an App. |
| **Timed data** | Waveforms and pointer paths lose their meaning as "latest state". | A summary from the server may be enough for a model. |
| **Shared editing and drawing** | Models could join in as it happens. | Every app merges changes differently. [Pi Roam](research/pi-roam.md)'s agent reads on demand. |
| **None** | The least to agree on. | Leaves out hosts without Apps. |

**What we know.** A command-line host used [unfamiliar terminals](../../evidence/README.md#10-an-unfamiliar-terminal) once there was an agreement. With only what is specified today, no design could.
Agents in separate hosts [held a conversation](../../evidence/README.md#12-agents-that-talk-to-each-other) once they had one, too.

**Recommendation:** define what a terminal is, apart from how it travels. Take remote display and input next, because taking over a browser needs it. Leave merging, presence and roles to applications. **We would
drop a profile** if two independent authors cannot use it from its text.

## 12. Does every live interaction need its own connection?

| Option | For | Against |
| --- | --- | --- |
| **A. Yes, always.** What the prototype does | One model for hosts to build. | A second endpoint for servers that may not need one. |
| **B. Define the meaning once, with several bindings:** tools and Events, WebSocket, WebRTC | Each interaction uses what suits it. Simple servers need no new endpoint. | More combinations to test. A host and a server may share no binding. |
| **C. Existing features only,** with a written convention | Nothing new in the protocol. | Leaves audio and video to Apps or private agreements. |

**What we know.** We gave a [terminal](../../evidence/README.md#10-an-unfamiliar-terminal) an equally exact agreement on each. Typical delay was nearly the same. Much of the rest was not:

| Terminal, 80 ms round trip | `realtime` | Tools and Events | SSH, address from a tool |
| --- | --- | --- | --- |
| Echo of a key, median / slowest 5% | 83 / 89 ms | 84 / 89 ms | 83 / 86 ms |
| For each key: requests, and bytes both ways | none, 10 | 1, 1,370 | none, 72 |
| Ctrl-C stops a flood | 100 to 153 ms | 124 to 194 ms | 919 to 1,307 ms |
| Output returns after 2 s offline | 0.6 s | 0.4 to 3.3 s | 1.1 s, redrawn |
| Lines lost after it | none | none, with replay | none |
| Keys typed while offline | 0 of 10 arrive | 10 of 10 arrive | 0 of 10 arrive |
| Packet loss, browsers, several instances, cost of staying connected | not tested | not tested | not tested |
| New to agree on | The extension, and six messages | Input tool, earlier output, an Event, numbered keys, "received" | The address, password and key |

- **These are not equal,** and the use decides which differences matter. A request for each key also has to be left out of approvals and logs. Much of the 1,370 bytes is HTTP headers and JSON in our client,
  so another client or HTTP/2 could reduce it.
- **Loss can separate them.** In our remote control test, at 8% loss the slowest 5% took 1,323 ms with tools that carry video, and 305 ms with `realtime`. We have not tested the terminal with loss.
- **Order has conditions.** Events are ordered within one subscription, [for push and poll, not for webhooks](https://modelcontextprotocol.io/seps/3415-events-extension#ordering-and-delivery-guarantees). Some hosts in
  [the client matrix](https://modelcontextprotocol.io/extensions/client-matrix) support only webhooks. Replay is optional, and the extension has no flow control.
- **Events have a stated limit.** They are designed for "human and automation scale", and leave multimedia and high-throughput streams to a separate proposal. That fits a terminal or edits at human speed. It does not fit raw telemetry or pointer paths well.
- **Staying connected costs something everywhere.** Each push subscription is [its own long request](https://modelcontextprotocol.io/seps/3415-events-extension#push-based-delivery) with a regular heartbeat. A WebSocket holds a socket on one instance. WebRTC
  [checks consent about every five seconds](https://www.rfc-editor.org/rfc/rfc7675.html), and a server may keep encoding video.

**A conversation gave the same answer.** Agents that talk to each other did everything on both bindings, at an 80 ms round trip:

| | `realtime` | Tools and Events |
| --- | --- | --- |
| Stop an agent that says something wrong, median / slowest | 165 / 167 ms | 173 / 332 ms |
| Send a turn of 60 words | 5 KB | 48 KB, in 61 requests |
| New to agree on | The extension, six messages, a sound frame | The same messages, a tool, two Events, numbered calls, and how much sound goes in one |

Starting an agent took far longer than either. These were scripts, so this says nothing about what real models gain.

**Recommendation:** B, and run the shared browser with the same control and recovery rules on two bindings. **We would choose C** if tools and Events are enough for everything but media and an App covers media. **We would return to A** if several
bindings leave too many hosts and servers unable to meet.

## 13. What should survive a lost connection?

Three things have different lifetimes: the **source**, the **interaction** between these people and agents, and the **connection**. The prototype names the first and the last. So it has no general answer to: does the agent keep acting? Does the person
keep control? Can another host join? Does a new token start something new?

| Option for the interaction | For | Against |
| --- | --- | --- |
| **A. Leave it unnamed** | Nothing to add. | Each server decides, and a host cannot tell what it came back to. |
| **B. An ordinary handle,** returned by a tool and passed to later calls | [Existing guidance](https://modelcontextprotocol.io/specification/2026-07-28/server/tools#stateful-tools), which even names an open browser. Can outlive a connection, and be used from another host, if the server keeps the state. | A convention, not a protocol feature. A model has to carry it, unless the host does. |
| **C. An ID that the protocol manages** | Hosts can rely on it. | Close to the sessions that MCP [removed](https://modelcontextprotocol.io/seps/2567-sessionless-mcp). |

A handle is a name and not a permission. The server checks the caller on every use, says how long it lasts, and says so when it has expired.

**Recovery is a separate choice for each kind of data:**

| Data | After a gap | What we know |
| --- | --- | --- |
| Terminal output, edits | Continue from a position | Built for the terminal. No lines lost in our test |
| Alerts | Deliver what was missed | Events recovered 5 of 5, on a server with replay. A live connection with only the current state, 0 of 5 |
| Current page, dashboard | Replace with the latest | A resource read is enough |
| Live speech, pointer | Drop it | WebRTC did, and lost 6 to 16% of words in outages. A WebSocket lost none, and was up to 5.5 seconds late |
| Commands and keys typed offline | Check again, or ask | **Neither design did.** One replayed them all, one dropped them all |
| Control | Keep it for a while | Once the last view is gone, the terminal waits 15 seconds and the browser at most two before the agent may act |

**Recommendation:** try B in the shared browser, and have each profile state a rule for each kind of data. By default, do not run old commands without asking. **We would choose C** if hosts need to act on the interaction without knowing the
server's tools, and A if profiles turn out not to need it.

## 14. How does a server know who is acting?

Authorization tells a server the account. A person, their agent, an App and a second host can all use one account, so a server cannot tell whose click it was. We rejected an `actor` field in messages because anyone
can write it. That is right for access, and leaves the question open for coordination.

| Option | For | Against |
| --- | --- | --- |
| **A. The account only.** What the prototype does | Nothing to add. | "A person takes over from their agent" relies on every host behaving. |
| **B. A label from the host,** such as "person" or "agent 2" | Enough to show who did what, and for hosts that cooperate. | A claim, not proof. MCP says the same of [`clientInfo`](https://modelcontextprotocol.io/specification/2026-07-28/basic/index), which should not be relied on for security decisions. |
| **C. Separate authority** for each participant, such as a token that names the agent as acting for the person ([`act` in RFC 8693](https://www.rfc-editor.org/rfc/rfc8693.html#section-4.1)) | A server can enforce it. An agent's access can end while the person's continues. | MCP does not define it yet, though RFC 8693 token exchange is in scope for [Roadmap Priority Area 3 (Agent Identity and Enterprise-Ready Security)](https://modelcontextprotocol.io/development/roadmap#3-agent-identity-and-enterprise-ready-security), with human-presence attestation also under discussion as possible future scope as that Working Group forms. |

**What we know.** In the [agent roundtable](../../examples/roundtable-server/README.md) a person and their agents share an account. The server gives each agent its own invitation, so it can tell them apart. That works for one server and is not a general answer.

**Recommendation:** B for coordination and history, never for access. Coordinate C with the forming Agent Identity WG / Auth IG rather than inventing a separate identity mechanism here. **We would stay with A** if one trusted host is always in the middle. Out of scope for a first
specification.

## 15. How can a model that takes turns use live sources from several servers?

"What happened just before the machine stopped?" needs the past, and most models do not watch continuously. The camera, the sensor and the maintenance record may be on servers that do not know about each other.

| Option | For | Against |
| --- | --- | --- |
| **A. Each server keeps recent history,** and a tool returns it | Works today, also when no host was connected. No live connection. | Every server has to build it. A model has to line up the answers. |
| **B. The host keeps a short rolling history** of everything it follows | Works for servers without history. One place to line up several servers, and to choose what is worth a model's time. | The host holds private data, and needs rules for how long. It only knows what it received while connected. |
| **C. A live model** takes it all in | Can react at once. | Cost, limits on context, and few models. **Not tested.** |

**What we know.** On one server, a tool that returns recent pictures missed the same events as `realtime` at the same rate. We have no result for B, C or several servers. Our host opens one source at a time.

**What makes several servers hard:** Events promise no order across subscriptions, each server has its own clock, and the time of arrival includes the network's delay. A host can compare arrival times, trust each server's timestamps, or
measure the difference between clocks. How precise it must be depends on the question: seconds for "before the alarm", much less for "which came first".

**Recommendation:** test A first, because it adds nothing. Compare it with B on servers written separately, with the same questions, a host with no UI, and actions through ordinary tools. **We would drop B** if A answers as well at a similar
cost. An App belongs to one server, so this is where a host in the middle may add most. That is a hypothesis.
