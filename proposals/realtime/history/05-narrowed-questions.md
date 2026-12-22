> **Superseded.** The questions as of commit `9dcad3b`, 22 December 2026, before its scope was widened again. Only the links are changed. See [why it changed](../decisions.md#why-we-widened-the-scope-again).

# Questions for the working group

[proposal.md](04-narrowed-proposal.md) describes the problem and one design. This page lists the choices we would
like the group to make. Each has the options, what we have measured, what we recommend, and what
would change our mind.

**None of these is settled.** The recommendations come from one author's prototype and tests. Where
there are two serious options, the prototype keeps both working so that people can compare them.

| # | Question | Recommendation | Confidence |
| --- | --- | --- | --- |
| 1 | How should a model follow live state? | A subscribed resource | Medium |
| 2 | WebRTC only, or WebSocket too? | WebRTC for video, and WebSocket allowed for audio and data | Low |
| 3 | Do we need new methods, or only an agreed address? | New methods, if one connection must carry media and input | Low |
| 4 | How does a host find a source? | A reference in a tool result, plus one way to list | Medium |
| 5 | Should the model act through tools or over the connection? | Tools | High |
| 6 | Should the first version include the user's microphone and camera? | Yes, with separate consent | Medium |
| 7 | Where does this work belong? | The group's decision | None |
| 8 | How should private moments in shared video be handled? | A signal that asks the host to pause the model's view | Low, not built |

Measurements are from the [evidence](../../../evidence/README.md), which also lists its limits.

## 1. How should a model follow live state?

A model may need to follow something that is not audio or video: a terminal's screen, a shared
document, or which page a remote browser is on.

| Option | For | Against |
| --- | --- | --- |
| **A. Resource subscription.** A source names a resource that holds its current state. The host subscribes and reads it. | Already in MCP. Works with no App, no live connection and no media. | One more round trip and one request for each update. A second path beside the media. State that depends on how the source was opened, such as which camera, needs its own address. With several server instances, change notices have to reach the one the host is subscribed to. |
| **B. Observations.** The server sends the current state on the live connection. | One connection for media, input and state. No extra request. The host can stop everything in one place. | A new message type for something MCP can already do. The same state is still needed elsewhere for hosts without the extension. |
| **C. Events that carry the state.** | As fast as B. Recovers what was missed while disconnected. | No agreed payload that any host can give to a model. Events are still experimental in the SDK. |

**What we measured.** With an 80 ms round trip and one change a second, the typical delay was 124 ms for A,
41 ms for B and 42 ms for C. Above two changes a second, the prototype's own limit hid the difference. All
three always reached the latest state. A model that takes a turn every two seconds had an outdated view 77% of
the time with A and 73% with B.

**What we have not measured.** Whether the difference matters to a live model that reacts continuously, whether
hosts subscribe to resources today, and whether state and video on separate paths get out of step in a way
that confuses a model.

**Recommendation:** A, because it adds the least. **We would choose B** if state needs to stay in step with
media, or if hosts are unlikely to support subscriptions.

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
The prototype's own contract allows WebSocket only for sources with no media, so the audio results come from test code.

**Recommendation:** B. We first recommended A, and said we would change if audio over WebSocket proved good enough. In
these tests it did. **We would go back to A** if hosts will not support two paths, or if WebRTC tuned for low delay closes the gap.

## 3. Do we need new methods, or only an agreed address?

| Option | For | Against |
| --- | --- | --- |
| **A. `realtime/open`** | One connection for media in both directions, live state and a person's input. Checks access each time and gives a deadline. | New methods to implement. |
| **B. A fixed address,** such as `camera://host:9999`. | Very little to add. Good for local devices with a fixed format. | Cannot negotiate WebRTC. In our test, a stranger with a copy of the address got the video. |
| **C. A fresh address from reading a resource.** The host reads the resource, gets an address that works once, and sends its WebRTC offer there. | No new MCP method. Uses [WHIP](https://www.rfc-editor.org/rfc/rfc9725.html), a published standard for sending media, and [WHEP](https://datatracker.ietf.org/doc/draft-ietf-wish-whep/), a draft for receiving it. | Each connection carries media one way, and there is no channel for a person's input. The read has a side effect and must not be cached. |
| **D. An ordinary tool with agreed fields** for the offer and answer. | No new methods. Uses existing approval and authorization. | The host has to recognize a special tool, and the model could call it. In effect a method with another name. |

**What we measured.** We gave one general host two differently written servers for each design, and it had only what the
servers advertise. With tools alone it could not use continuous video or a microphone on either server. With A, B, C or D it
could use both. For pictures, a subscribed resource was enough.

So the gap is a **missing agreement** between hosts and servers, more than a missing ability. Any of the four can
fill it, and even C needs a small extension: a way to mark a resource as a live source.

Speed does not favour any of them. It depends on WebRTC or WebSocket, not on how the connection is opened.

**This depends on which uses come first.** For cameras, screens and transcription, C may be all that is needed. For a shared
browser with a person's input, or a conversation on one connection, A does more.

**Recommendation:** A, because our main examples are the second kind. **We would choose C** if the group wants to start with
one-way media. It adds the least to MCP and reuses more existing work.

## 4. How does a host find a source?

| Option | For | Against |
| --- | --- | --- |
| **A. A reference in a tool result** | Follows from what the user asked for. Matches the handover idea in PR #43. | A person cannot browse what is available. |
| **B. `realtime/list`** | A host can show sources without a model. | Another list method. |
| **C. Sources are resources** with extra metadata | Uses existing listing, naming and subscriptions. Fits question 1, option A. | Reading a live source as a resource needs a defined meaning, such as a snapshot. |

**What we measured.** A and B work in the prototype. We have not built C.

**Recommendation:** A, plus either B or C. C may be the better fit if the group prefers subscriptions for
question 1.

## 5. Should the model act through tools or over the connection?

| Option | For | Against |
| --- | --- | --- |
| **A. Tools** | Schema, approval and a result already exist. Works without the extension. | One request for each action. |
| **B. Messages on the connection** | Faster for very frequent actions, such as moving a pointer. | Needs its own schema, approval and results. |

**What we saw.** An earlier prototype used B. The model was told that edits had worked when the server had
rejected or dropped them. For a person's key presses, the connection used 49 bytes each and a tool call 985, and
overlapping calls sometimes arrived out of order. That is an advantage for a person's input, not for a
model that acts every few seconds.

**Recommendation:** A for the model, and the connection for a person's input. **We would reconsider** if a live
model needs to act many times a second.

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

We have no recommendation. We would like Transports to help frame it, whichever option is chosen.

## 8. How should private moments in shared video be handled?

When a person takes over a shared browser to sign in, the model may still receive the video.

| Option | For | Against |
| --- | --- | --- |
| **A. The user pauses the model's view** in the host | Needs nothing in the protocol. The user is in control. | People forget. The host does not know that a moment is private. |
| **B. The server signals a private moment,** and the host stops passing media to the model until it ends | Automatic. The person still sees the video. | A new message. The server has to trust the host to act on it. |
| **C. The server sends a separate, redacted stream** for the model | The server enforces it. | More work and bandwidth. The server has to know what to hide. |

**What we saw.** The prototype keeps what a person types out of the text state, and tests check this. The video still
shows it: an email address typed at sign-in is readable. Nothing in the current design lets a server ask the host to
pause the model's view.

**Recommendation:** B, with A always available. **We would choose C** where the server cannot trust the host.
