# Questions for the working group

[proposal.md](proposal.md) describes the problem and one design. This page lists the choices we would
like the group to make. Each has the options, what we have measured, what we recommend, and what
would change our mind.

**None of these is settled.** The recommendations come from one author's prototype and tests. Where
there are two serious options, the prototype keeps both working so that people can compare them.

| # | Question | Recommendation | Confidence |
| --- | --- | --- | --- |
| 1 | How should a model follow live state? | A subscribed resource | Medium |
| 2 | WebRTC only, or WebSocket too? | WebRTC only at first | Low |
| 3 | Do we need new methods, or only an agreed address? | New methods for remote WebRTC | Low, still testing |
| 4 | How does a host find a source? | A reference in a tool result, plus one way to list | Medium |
| 5 | Should the model act through tools or over the connection? | Tools | High |
| 6 | Should the first version include the user's microphone and camera? | Yes, with separate consent | Medium |
| 7 | Where does this work belong? | The group's decision | None |

Measurements are from the [evidence](../../evidence/README.md), which also lists its limits.

## 1. How should a model follow live state?

A model may need to follow something that is not audio or video: a terminal's screen, a shared
document, or which page a remote browser is on.

| Option | For | Against |
| --- | --- | --- |
| **A. Resource subscription.** A source names a resource that holds its current state. The host subscribes and reads it. | Already in MCP. Works with no App, no live connection and no media. | One more round trip and one request for each update. A second path beside the media. |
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
| **A. WebRTC only** | One thing to implement and secure. Live models already use it. Carries audio, video and data. | A heavy dependency for some servers. Needs relays on some networks. |
| **B. WebRTC and WebSocket** | Simple for servers with only data or audio, and passes through most proxies. | Two paths to test and secure. If question 1 is answered with a resource, few sources need it. |

**What we measured.** Both work in the prototype. We have not compared them on a poor network, or for audio.

**Recommendation:** A for a first version, leaving room to add another. **We would choose B** if audio over
WebSocket proves good enough for servers that cannot run WebRTC. At least one live model API already works
that way.

## 3. Do we need new methods, or only an agreed address?

| Option | For | Against |
| --- | --- | --- |
| **A. `realtime/open`** | Exchanges the WebRTC offer and answer, checks access each time, and gives a deadline. | New methods to implement. |
| **B. A standard address** in a tool result or resource, such as `camera://host:9999`. | Very little to add. Good for local devices with a fixed format. | Cannot negotiate WebRTC. Access must be handled some other way, or the address holds a secret. |
| **C. An ordinary tool with agreed fields** for the offer and answer. | No new methods. Uses existing approval and authorization. | The host has to recognize a special tool, and the model could call it. In effect a method with another name. |

**What we measured.** One request and one response were enough to connect in local tests. We are now testing how
much a host needs to be told in each case.

**Recommendation:** A for remote WebRTC. **We would choose B or C** if a host can use them with a server it has
never seen, without the weaknesses above.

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
| **A. Yes** | Needed for transcription, translation and spoken conversation with a server. Adds little to the protocol, because WebRTC works in both directions. | The most sensitive data in the design. Needs clear consent and a visible indicator. |
| **B. Not yet** | A smaller first version with less privacy risk. | Leaves out transcription and spoken conversation with a server. |

**What we measured.** Results reached the user in about 60 ms with a live connection, and in 195 ms with audio
sent to a tool in 250 ms chunks. So a tool can do this. What is missing is a standard way for a host to know that it
should.

**Recommendation:** A, with consent that is separate from opening the source.

## 7. Where does this work belong?

| Option | For | Against |
| --- | --- | --- |
| **A. Transports working group** | Closest to related work on streaming, stdio and authorization. | Not on its roadmap. Media and consent go beyond transports. |
| **B. A new interest or working group** | Can bring in people who build media and live models. Suggested in the review of PR #43. | Needs people to run it. Risks drifting away from Tool Streaming and Events. |
| **C. An experimental extension outside a group's roadmap** | Quick to start and easy to stop. | Less review, and easier to ignore. |

We have no recommendation. We would like Transports to help frame it, whichever option is chosen.
