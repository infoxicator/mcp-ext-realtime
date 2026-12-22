# Questions for the working group

[proposal.md](proposal.md) describes the problem and a possible direction. This page lists the choices we would
like the group to make. Each has the options, what we know, what we recommend, and what would change our mind.

**None of these is settled.** The recommendations come from one author's prototype and tests. A low confidence means we
want experiments before anyone decides. Where there are two serious options, the prototype keeps both working where it can.

Questions 7, 9, 10 and 11 shape the work. The others are about how to build it.

| # | Question | Recommendation | Confidence |
| --- | --- | --- | --- |
| **9** | Should MCP define a common way to hand over control? | Announce changes of control in a common way, and leave the rules to servers | Low to medium. Built for a terminal |
| **10** | How should a host relate media, state and actions in time? | Try revisions and timestamps, with conditions on actions | Low, partly built |
| **11** | Which interactions, beyond media, deserve a shared profile? | A terminal and a conversation, but not yet on what they should be built | Medium that they help. Low on `realtime` or Events |
| **7** | Where does this work belong? | Start in Transports, with others involved | Low |
| 1 | How should a model follow the current state? | A subscribed resource | Medium |
| 2 | WebRTC only, or WebSocket too? | Both as profiles. Nobody has to support both | Low |
| 3 | Do we need new methods, or only an agreed address? | An explicit open, compared with an authenticated address | Low |
| 4 | How does a host find a source? | A reference in a tool result first | Medium |
| 5 | Should the model act through tools or over the connection? | Tools for anything with consequences | High for those, open for light actions |
| 6 | Should the first version include the user's microphone and camera? | Yes, with separate consent | Medium |
| 8 | How should private moments be handled? | The host controls who receives, and confirms before private activity starts | Low, not built |

Measurements are from the [evidence](../../evidence/README.md), which also lists its limits. An
[earlier version](history/05-narrowed-questions.md) of this page drew firmer conclusions, and
[decisions.md](decisions.md#why-we-widened-the-scope-again) explains what changed.

## 1. How should a model follow the current state?

This is about information where **only the latest version matters**: a terminal's screen now, or which page a
remote browser is on. Changes that matter one by one are in [question 11](#11-which-interactions-beyond-media-deserve-a-shared-profile).

| Option | For | Against |
| --- | --- | --- |
| **A. Resource subscription.** A source names a resource that holds its current state. The host subscribes and reads it. | Already in MCP. Works with no App, no live connection and no media. | One more round trip and one request for each update. A second path beside the media. State that depends on how the source was opened, such as which camera, needs its own address. With several server instances, change notices have to reach the one the host is subscribed to. |
| **B. Observations.** The server sends the current state on the live connection. | One connection for media, input and state. No extra request. The host can stop everything in one place. | A new message type for something MCP can already do. The same state is still needed elsewhere for hosts without the extension. |
| **C. Events that carry the state.** | As fast as B. Can recover what was missed, if the server offers replay. | No agreed payload that any host can give to a model. The Events extension is Beta, and replay is optional. |

**What we measured.** With an 80 ms round trip and one change a second, the typical delay was 124 ms for A,
41 ms for B and 42 ms for C. Above two changes a second, the prototype's own limit hid the difference. All
three always reached the latest state. A model that takes a turn every two seconds had an outdated view 77% of
the time with A and 73% with B.

The state was 548 characters of text, and the server limited A and B to two updates a second. **This says little about larger, faster
or ordered data.**

**What we have not measured.** Whether the difference matters to a live model that reacts continuously, and whether
hosts subscribe to resources today. A resource also does not say how fresh the state must be, or whether it should replace what
the model already has. `realtime` could define that even if the state travels as a resource.

**Recommendation:** A by default, because it adds the least. Keep B in the experiments. **We would choose B** if hosts are unlikely
to support subscriptions, or if a live model does better with it. We used to say that B keeps state in step with media. It
does not by itself ([question 10](#10-how-should-a-host-relate-media-state-and-actions-in-time)).

## 2. WebRTC only, or WebSocket too?

| Option | For | Against |
| --- | --- | --- |
| **A. WebRTC only** | One thing to implement and secure. Carries audio, video and data, with rate control built in. Better video on slow or lossy links. | A heavy dependency for some servers. Slower on a good link, and slower to recover from an outage. Needs relays on some networks. |
| **B. WebRTC for video, and WebSocket allowed for audio and data** | Simple for servers with no video. In our tests, the fastest way to send a microphone, and it lost nothing. | Two paths to test and secure. Needs an agreed audio format. |
| **C. WebSocket only** | The simplest. Fastest on a good link. | Blurrier video and longer freezes with packet loss. Every server and host has to write its own rate control. |

**What we measured.** All at an 80 ms round trip, median / slowest 5%:

| Task | WebSocket | WebRTC | Best version with tools |
| --- | --- | --- | --- |
| Microphone to text | **136 / 146 ms** | 181 / 198 ms | 179 / 228 ms |
| Same, 8% packet loss | 226 / **383 ms** | **181** / 681 ms | 204 / 514 ms |
| First sound of a spoken reply | **429 / 439 ms** | 519 / 556 ms | 468 / 513 ms |
| Same, 8% packet loss | 474 / 663 ms | 503 / **549 ms** | 478 / 747 ms |
| Age of the newest picture | **100 / 140 ms** | 273 / 320 ms | 120 / 220 ms |
| Same, 500 kbit/s link | 120 / 380 ms, blurrier | 260 / **313 ms**, sharper | 160 / 2,553 ms |

In a 2-second outage WebRTC lost 6% of the words, and WebSocket lost none.

**What we have not measured.** Browsers, relays, proxies, loss in bursts, real speech, or a WebRTC setup tuned for low delay.
The prototype's own contract allows WebSocket only for sources with no media, so the audio results come from test code. The [conversation profile](profiles/conversation.md)
also breaks this rule: agents send PCM over a WebSocket, because the voice APIs of OpenAI, xAI and Meta take exactly that, and a host without a browser then needs no WebRTC.

Delay is not the only question. After an outage, the WebSocket and the best tool delivered everything, up to 5.5 seconds late. WebRTC dropped
what was lost and was live again at once. A transcript wants the first. A conversation may want the second. **A media profile
should let the use decide.**

**Recommendation:** B, as separate profiles. A server or host supports the ones it needs, and does not have to support both. **We would
go back to A** if this leaves too many pairs that cannot connect, or if WebRTC tuned for low delay closes the gap.

## 3. Do we need new methods, or only an agreed address?

| Option | For | Against |
| --- | --- | --- |
| **A. `realtime/open`** | One connection for media in both directions, live state and a person's input. Checks access each time and gives a deadline. | New methods to implement. |
| **B. A fixed address with no authentication,** such as `camera://host:9999`. | Very little to add. Good for local devices with a fixed format. | In our test, a stranger with a copy of the address got the video. |
| **C. A fixed HTTPS address with authentication.** The host sends its WebRTC offer and a token there, and gets an answer. | No new MCP method. Checks access each time. WHIP already works this way, and a similar convention could carry media both ways and data. | Needs rules for which token to send, consent, a deadline and ending. A convention for both directions would be new. **Not built or tested.** |
| **D. A fresh address from reading a resource.** The host reads the resource, gets an address that works once, and sends its WebRTC offer there. | No new MCP method. Uses [WHIP](https://www.rfc-editor.org/rfc/rfc9725.html), a published standard for sending media, and [WHEP](https://datatracker.ietf.org/doc/draft-ietf-wish-whep/), a draft for receiving it. | WHIP and WHEP carry media one way, with no channel for a person's input. The read has a side effect and must not be cached. |
| **E. An ordinary tool with agreed fields** for the offer and answer. | No new methods. Uses existing approval and authorization. | The host has to recognize a special tool, and the model could call it. In effect a method with another name. |

**What we measured.** We gave one general host two differently written servers for each design, and it had only what the
servers advertise. With tools alone it could not use continuous video or a microphone on either server. With A, B, D or E it
could use both. For pictures, a subscribed resource was enough.

So the gap is a **missing agreement** between hosts and servers, more than a missing ability. Several designs can
fill it, and all of them need something new, even if only a way to mark a resource as a live source.

Speed does not favour any of them. It depends on WebRTC or WebSocket, not on how the connection is opened.

**A correction.** We said that a fixed address cannot negotiate WebRTC and is unsafe. The one we tested, B, was a WebSocket with no authentication. C has neither limit.
The one-way limit also belongs to WHIP and WHEP, not to addresses in general.

**Recommendation:** an explicit open (A), because it puts access, consent, a deadline and ending in one place. But we have not
compared it with C, its strongest rival. **We would choose C or D** if they can do the same for a shared browser or a conversation
with less to add.

## 4. How does a host find a source?

| Option | For | Against |
| --- | --- | --- |
| **A. A reference in a tool result** | Follows from what the user asked for. Matches the handover idea in PR #43. | A person cannot browse what is available. |
| **B. `realtime/list`** | A host can show sources without a model. | Another list method. |
| **C. Sources are resources** with extra metadata | Uses existing listing, naming and subscriptions. Fits question 1, option A. | Reading a live source as a resource needs a defined meaning, such as a snapshot. |

**What we measured.** A and B work in the prototype. We have not built C.

**Recommendation:** A first, then try C. A separate list method should have to earn its place, by doing something that
resources cannot.

## 5. Should the model act through tools or over the connection?

| Option | For | Against |
| --- | --- | --- |
| **A. Tools** | Schema, approval and a result already exist. Works without the extension. | One request for each action. |
| **B. Messages on the connection** | Faster for very frequent actions, such as moving a pointer. | Needs its own schema, approval and results. |

**What we saw.** An earlier prototype used B. The model was told that edits had worked when the server had
rejected or dropped them. For a person's key presses, the connection used 49 bytes each and a tool call 985, and
overlapping calls sometimes arrived out of order. That is an advantage for a person's input, not for a
model that acts every few seconds.

**What we have not tried.** Light, short-lived actions: an agent's pointer, a temporary mark, a sketch beside the user's, or a gesture. The
early failures came from missing results, not from the connection itself, so they do not rule these out.

**Recommendation:** A for anything with consequences, and the connection for a person's input. Leave light actions open. **We would allow B
for them** if an experiment shows that they improve working together, and that a lost one does no harm.

## 6. Should the first version include the user's microphone and camera?

| Option | For | Against |
| --- | --- | --- |
| **A. Yes** | Gives transcription, translation and spoken conversation a standard form, with one place for consent. Adds little to the protocol. | The most sensitive data in the design. Needs clear consent and a visible indicator. |
| **B. Not yet** | A smaller first version with less privacy risk. | Hosts and servers still have to agree privately on how to do it with tools. |

**What we measured.** Tools can do this. At an 80 ms round trip, text came back in 179 ms with a careful tool and 181 ms over
WebRTC. Tools, with Events for the reply, also held a spoken conversation, and started to answer 51 ms sooner than WebRTC.

So speed is not the reason. What is missing is a standard way for a host to know which tool wants the microphone, in what format,
and that it should ask the user first.

**Recommendation:** A, with consent that is separate from opening the source.

## 7. Where does this work belong?

| Option | For | Against |
| --- | --- | --- |
| **A. Transports working group** | Closest to related work on streaming, stdio and authorization. | Not on its roadmap. Media and consent go beyond transports. |
| **B. A new interest or working group** | Can bring in people who build media and live models. Suggested in the review of PR #43. | Needs people to run it. Risks drifting away from Tool Streaming and Events. |
| **C. An experimental extension outside a group's roadmap** | Quick to start and easy to stop. | Less review, and easier to ignore. |

**Recommendation:** ask Transports to sponsor the start, and involve people who work on Apps, Events and live models. **We would choose B** if
the parts about taking part grow larger than the parts about connecting.

## 8. How should private moments be handled?

When a person takes over a shared browser to sign in, the model may still receive the video.

| Option | For | Against |
| --- | --- | --- |
| **A. The user pauses the model's view** in the host | Needs nothing in the protocol. The user is in control. | People forget. The host does not know that a moment is private. |
| **B. The server signals a private moment,** and the host then stops passing media to the model | Automatic. The person still sees the video. | Private pictures may already have been sent, or be in a buffer, when the signal arrives. |
| **C. A confirmed handover.** The server or user asks for privacy, the host stops the model and its actions, and confirms. Only then does private activity start. | No private content is sent before the model has stopped. | Adds a wait and more rules: buffers, reconnection, and who may end it. The server has to trust the host. |
| **D. Separate streams** for the person and the model | The server decides what each receives. | More work and bandwidth. The server has to know what to hide. |

**What we saw.** The prototype keeps what a person types out of the text state, and its host can pause everything the model gets
from a source. The video still shows an email address typed at sign-in, unless the user remembers to pause. Nothing lets a server ask
for a pause, or learn that one has started.

**Recommendation:** C, with A always available, and a clear statement of who may receive each stream. We first recommended B, which can be too
late. **We would choose D** where the server cannot trust the host.

## 9. Should MCP define a common way to hand over control?

Browsers, terminals and remote desktops all need to know who may act now.

| Option | For | Against |
| --- | --- | --- |
| **A. Leave it to each server** | Nothing to standardize. Servers can fit it to their use. | A host cannot show who has control, stop its model, or offer "take over" for a server it does not know. |
| **B. A common way to announce it.** For example: who has control, whether it is shared, a request to take or return it, and what happened to pending actions. The server keeps the rules. | Hosts can give people one familiar, reliable control. | Has to fit very different uses. Could be mistaken for access control. |
| **C. Common rules too,** such as "a person always wins" | Predictable everywhere. | Wrong for some uses, such as several people sharing one canvas. |

**What we saw.** The shared browser has three modes, human, agent and shared. A person's click takes control back, the model's
actions are then refused with a reason, and the model reads the new state after handover. All of this is private to that server.

The terminal now has a small version of B: `shared`, `person` or `agent`, and a message to change it. An App and a command-line host both use it. In
[a test with scripts](../../evidence/README.md#11-a-person-and-an-agent-in-one-terminal), every rule that a server can apply alone either let the agent spoil the person's
work or never gave it a turn. With explicit control, none of 36 tasks went wrong. But an agent waits for ever if the person forgets to hand back.

**Recommendation:** B. The browser and the terminal both came to the same three modes, and the same rule that a person's input takes control, though one author wrote both. Next, give the browser
the terminal's message and see whether one definition fits both. **We would choose A** if it does not.

## 10. How should a host relate media, state and actions in time?

A model sees a booking in the video. The user selects another. The new state arrives as text, but the video still shows the old one, and the
model calls "cancel". Which booking did it mean?

| Option | For | Against |
| --- | --- | --- |
| **A. Nothing.** Each part arrives when it arrives. | Simple. Enough when a person is watching each step. | Wrong actions are possible, and hard to explain later. |
| **B. State revisions, and conditions on actions.** "Cancel booking 7, if the state is still revision 41." | Works with ordinary tools. Several prototype tools already do it. | Does not cover what the model saw or heard. |
| **C. B, plus shared timestamps** for media and state | Can say what was visible at a given moment, and what the user pointed at while speaking. | Needs a common clock and support in live models. |

**What we know.** Sending everything on one connection does not solve this. WebRTC delivers media and data by different
mechanisms, and arriving in order on one says nothing about the other. Our earlier documents implied otherwise. We
have not measured how often it causes a wrong action.

**Recommendation:** try B in the shared browser with a person and a model acting at once, and add C for a drawing with
speech. **We would choose A** if wrong actions turn out to be rare or harmless.

## 11. Which interactions, beyond media, deserve a shared profile?

Without a profile, a host can open an unfamiliar source and read a description of it, but cannot take part.

| Candidate | Why it might deserve one | Why it might not |
| --- | --- | --- |
| **Terminal** | Its parts are well known: output, keys, size, interrupt, exit. A command-line host could use any server's terminal with no App. | An App with its own connection works where Apps are supported. SSH exists. |
| **Conversation** between agents and people | Agents in different hosts can answer and stop each other before a message is complete. | Only useful if hosts keep agents live. Finished messages by Events are enough for most work. |
| **Remote display and input** | Browsers, desktops and hardware consoles need the same pointer, keys and control. | The person can use an App. |
| **Timed data** | Waveforms, pointer paths and clocks lose their meaning as "latest state". | Events might carry it. A model may only need a summary made by the server. |
| **Shared editing and drawing** | Models could follow and join in as it happens. | Every app merges changes differently. Pi Roam's agent reads on demand. |
| **None: application data only** | The least to agree on. Servers bring an App for people. | Leaves hosts without Apps out, and every server on its own. |

**What we know.** We built a [terminal profile](profiles/terminal.md) and a command-line host that uses it with servers it has never seen. Then we gave three
other designs an equally exact agreement and [compared them](../../evidence/README.md#10-an-unfamiliar-terminal).

| | **A. Terminal profile on `realtime`** | **B. The same agreement on tools and Events** | **C. An agreed way to return an SSH address** |
| --- | --- | --- | --- |
| Speed and order in our test | Good | **The same as A** | Good, but Ctrl-C was slow |
| New things to agree on | `realtime`, then six messages | A tool to type, a tool for earlier output, an Event, how to number keys, and how to say what arrived | The address, password and key |
| Uses what exists | WebSocket | **Tools and Events** | **SSH** |
| Lost connection | Continues. Keys typed meanwhile are lost | Continues, and keeps the keys | Starts again and redraws |
| Cost of a key | 10 bytes | One tool call, about 1.4 KB, to exempt from approval | 72 bytes |
| Handover to an agent | In the profile | Could be added | Not in SSH |
| Where it works | Wherever `realtime` does | Hosts with Events, which are in Beta | Not in browsers. Needs another port |

**Earlier we wrote** that we would drop profiles for data if a host could use an unfamiliar terminal just as well with tools and Events. **The result falls between.** With
what is specified today it cannot, in any design. With an agreement it can, and the two differ by about 1 ms for each key. So the test supports the *agreement*
and does not show that it needs `realtime`.

**A second test gave the same answer.** We built a [conversation profile](profiles/conversation.md) for agents that talk to each other in text and sound, on `realtime` and on tools with Events, and
[compared them](../../evidence/README.md#12-agents-that-talk-to-each-other). Both did everything. At an 80 ms round trip:

| | **`realtime`** | **Tools and Events** |
| --- | --- | --- |
| Stop an agent that says something wrong | 165 ms, at most 167 | 173 ms, at most 332 |
| Send a turn of 60 words | 5 KB | 48 KB, in 61 requests |
| New things to agree on | `realtime`, six messages, a sound frame | The same messages, a tool, two Events, numbered calls, and how much sound goes in one |
| Exists today | No | Yes, but Events are new, and hosts do not keep agents live |

**Recommendation:** define what a terminal or a conversation is, apart from how it travels. Prefer A if `realtime` goes ahead for media anyway, because less has to be invented. **Choose B** if
`realtime` would be added mainly for terminals or for agents that talk in text. We are not sure, and would like the group's view. Leave merging, presence and roles to applications. Next, try
an interaction where the timing of each sample matters, such as drawing while speaking, because neither the terminal nor the conversation separated A from B. Also try the conversation with real voice models.
