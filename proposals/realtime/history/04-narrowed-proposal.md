> **Superseded.** The proposal as of commit `9dcad3b`, 22 December 2026, before its scope was widened again. Only the links are changed. See [why it changed](../decisions.md#why-we-widened-the-scope-again).

# Realtime for MCP

- **Status:** Draft for review. Not a SEP.
- **Author:** Ruben Casas ([@infoxicator](https://github.com/infoxicator))
- **Related:** [Tool Streaming Brief (PR #43)](https://github.com/modelcontextprotocol/transports-wg/pull/43), [Pluggable Transports (SEP-2598)](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2598), [Sessionless MCP (PR #25)](https://github.com/modelcontextprotocol/transports-wg/pull/25)
- **Prototype:** [mcp-realtime-channels-poc](https://github.com/infoxicator/mcp-realtime-channels-poc)
- **More:** [questions for the group](05-narrowed-questions.md), [evidence](../../../evidence/README.md), [decisions and earlier versions](../decisions.md), [prototype changes](../prototype-changes.md)

## Summary

MCP lets a model ask a question, start work, or learn that something happened. It has
no way for a model to **follow something while it is happening**: a camera, a voice, a
browser that a person is also using.

This proposes an optional extension, `realtime`, that lets a host open a live
connection to a source on an MCP server. The connection can carry audio, video and live
state, in either direction. MCP carries the request to connect and the authorization.
The live traffic travels over WebRTC or WebSocket, outside JSON-RPC.

The extension defines only what has to be shared for any host to work with any server:

1. How a server describes a source, and how a tool result refers to one.
2. How a host opens and closes a connection to it.
3. How a model learns the current state of a source, so the host needs no code for each server.
   We have two options for this and would like the group's view.

The model still acts through ordinary tools. Nothing here replaces them.

We would like the working group to agree or disagree with the gap and the interaction
model, and to decide where the work belongs: Transports, or a separate group that
Transports helps to form. We are not asking for space in the March 2027 release.

## The gap

**Watching.** On a voice call, a user says "watch the loading bay and tell me when the
truck arrives." An MCP server has the camera. It can return a snapshot, but the model
cannot watch.

**Working together.** An agent is using a remote browser and gets stuck at a login page.
The user takes over, signs in, and hands it back. The agent needs to see what changed
while the user was in control, and it needs to see it without knowing to ask.

**Listening.** A user speaks to a server that transcribes or translates as they talk. The
server needs audio continuously, and the user needs results before they finish.

**Doing this without a UI.** A command-line, voice-only or background agent needs the
same access, with no iframe to run code in.

### What the best alternative can do

The fair comparison is with everything MCP has today, used well: tools, resource
subscriptions, Events, and an MCP App with its own connection to the server.

| Need | Best option today | Was it enough in our tests? |
| --- | --- | --- |
| Model acts on something | Tool | **Yes.** Realtime does not change this. |
| Model checks something when asked | Tool | **Yes.** |
| Model learns that something happened | Events | **Yes.** |
| Person sees something live | App with its own connection | **Yes.** |
| Model knows what a person selected in an App | `ui/update-model-context` | **Yes,** if the host shows Apps. |
| Model looks at a scene now and then | Repeated snapshots, or a tool that returns recent history | **Yes.** At the same image rate, realtime misses the same things. |
| Live model watches or listens continuously | None that a host can recognize | **No.** Tools can return pieces, but nothing tells a host that they are a live source. |
| Server listens to the user | Short audio chunks sent to a tool | **Partly.** It is as fast. No standard tells a host to stream a microphone this way. |
| User talks with a server | Audio chunks to a tool, and Events for the reply | **Partly.** It is as fast. Again, no standard tells a host how. |
| Person controls remote video | App with its own connection | **Yes, if the host shows Apps.** It is as fast or faster. |
| Model follows live state with no App | Resource subscription, then a read, or an Event | **Yes,** including fast changes. |
| Host controls what an App streams | None. The App's connection is private to it. | **No.** The host cannot show, pause, record or stop it. |

The rows that are not "Yes" are the main case for the extension. In those rows, what is missing is mostly an
**agreement**, not an ability. When we gave a general host servers it had never seen, it could not use live video or a
microphone through tools alone, because nothing told it which tool to use or how. It could use both once a design
defined that, and more than one design worked ([question 3](05-narrowed-questions.md#3-do-we-need-new-methods-or-only-an-agreed-address)).

**Speed is not the case for this extension.** On good networks, today's features were usually as fast. The case is that any
host could use any live source, with or without a UI, and that the host could show, pause and stop it. WebRTC
also gives clearer and steadier video on slow or unreliable networks.

For live state, our tests
suggest that existing features may be enough. We would like the group to check that
conclusion, because it affects how much the extension should cover.

### When to use something simpler

Based on what we have measured, we suggest `realtime` only if at least one of these is true:

- It carries continuous audio or video.
- A person shares control of that audio or video, such as a remote browser.

Otherwise:

- **Alerts, thresholds and live state with no media:** use Events or resource subscriptions,
  even if the state changes quickly.
- **Partial output from a tool:** use Tool Streaming.
- **A live display for a person only:** use an MCP App.
- **Machine control loops:** keep them on the server. A model is too slow.

### Why not extend another feature?

| Feature | Why it does not fit |
| --- | --- |
| Tool Streaming (PR #43) | It covers output from one call, with a start and an end. These sources exist before the call and continue after it. PR #43 lists handover to live models as something to consider; this is a proposal for that part. |
| Events | They work well for alerts and for live state. They do not carry media or a person's input. |
| Resource subscriptions | They say that a resource changed, and the host then reads it. This works well for live state. It does not carry media or a person's input. |
| Tasks | They report the status and result of work. |
| MCP Apps | They need a UI, and the host cannot see their private connections. |
| Pluggable Transports (SEP-2598) | They carry MCP messages. This traffic is not MCP messages. |

## Interaction model

1. The server describes a **source**, such as a camera or a shared browser.
2. The host learns about it by listing sources, or from a tool result that refers to one.
3. The **host** decides whether to connect, applying its policy and asking the user if
   needed.
4. The host opens the source with one MCP request.
5. Live traffic flows directly between server and host. The host shares it with the
   model, the user, or both.
6. The model acts through **ordinary tools**. The effect appears on the live connection.
7. Either side ends the connection by closing it.

```mermaid
sequenceDiagram
    actor User
    participant Model
    participant Host
    participant Server as MCP server
    User->>Host: Book the 9am train
    Host->>Model: User request
    Model->>Host: Call open_browser
    Host->>Server: tools/call
    Server-->>Host: Result refers to source browser-1
    Note over Host: Check policy and user consent
    Host->>Server: realtime/open
    Server-->>Host: Connection details and deadline
    Server-)Host: Live video and observations
    Host-)Model: What the model should see
    Model->>Host: Call browser_click
    Host->>Server: tools/call
    Server-->>Host: Result: login page needs the user
    User-)Host: Takes over and signs in
    Host-)Server: User input on the live connection
    Server-)Host: Observation: signed in, booking page open
    Host-)Model: Latest observation
    Model->>Host: Call browser_click
```

The model never receives a socket, ticket or SDP, and the user never chooses a transport.
The first tool call finishes at the handoff, so the model does not have to interact with a
call that is still running.

### What the model sees

Audio and video already have a common form. The host can send a track to a live model, or
sample it into images for one that is not live.

Live state does not. A terminal sends bytes and a whiteboard sends shape updates, and the
host cannot know what either means to a model. In our prototype this led to separate host
code for every server, which defeats the purpose of a protocol.

So the server should say what the model needs to see: a complete description of the current
state, as ordinary MCP content. We have two ways to deliver it, and both stay in the prototype so
that they can be compared.

**A subscribed resource.** The source names a resource with its current state. The host subscribes
to it and reads the latest version when it changes. This uses only existing MCP features, and is
what we currently recommend.

**An observation.** The server sends the state on the live connection:

```json
{
  "kind": "observation",
  "seq": 41,
  "content": [
    { "type": "text", "text": "Signed in as the user. Booking page open, 3 trains listed." }
  ]
}
```

Each observation replaces the one before it, much like `ui/update-model-context` in MCP Apps. This
keeps everything on one connection and saves a request, but adds a message type for something MCP can
already do. [Question 1](05-narrowed-questions.md#1-how-should-a-model-follow-live-state) compares them.

Everything else on the connection, such as keystrokes or document changes, is
application data. The host passes it between the server and the user's view without
interpreting it.

### Why the model acts through tools

A tool call has a schema, approval and a result. A message on a socket has none of these.
Early versions of the prototype sent model actions over the live connection, and the model
was told an edit or keystroke had worked when the server had rejected or dropped it.

Servers decide who acted from the authorized caller, not from the content of a message. How a
message arrived does not prove whether a person or a model sent it, because an MCP App can call
tools too.

### Responsibilities

| | Responsible for |
| --- | --- |
| **Server** | Describing sources, authorizing each open, producing media and observations, enforcing limits, ending access |
| **Host** | Consent, opening and closing, choosing who receives what, adapting it to the model |
| **Model** | Asking for a source and acting through tools |
| **MCP App** | Optional view. How a host passes live traffic to an App belongs in the Apps extension. |

### If live access is not available

The source must still be useful. A server also offers an ordinary tool or resource for the
current state, such as a snapshot. A host without the extension ignores the reference and
uses the rest of the tool result.

## Illustrative protocol

Names and fields are not final. [contract.md](../contract.md) has the full prototype version.

A tool result refers to a source:

```json
{
  "content": [{ "type": "text", "text": "The browser is ready." }],
  "_meta": {
    "io.modelcontextprotocol/realtime": { "sourceId": "browser-1" }
  }
}
```

`realtime/list` describes sources:

```json
{
  "sources": [{
    "id": "browser-1",
    "title": "Shared browser",
    "profiles": ["webrtc"],
    "media": [{ "kind": "video", "direction": "server-to-host" }],
    "data": ["observations", "app"],
    "stateResource": "browser://browser-1/state"
  }]
}
```

`realtime/open` connects to one. With WebRTC it exchanges an offer and answer:

```json
{ "sourceId": "browser-1", "profile": "webrtc", "offer": "v=0..." }
```

```json
{
  "connectionId": "rt_8f2c",
  "profile": "webrtc",
  "answer": "v=0...",
  "authorizedUntil": "2027-01-12T17:00:00Z"
}
```

With WebSocket, for sources that have no media, it returns a URL and a short-lived,
single-use ticket.

`realtime/close` takes a `connectionId`, for cleanup when the connection cannot be closed
normally. There is no refresh method: to continue past the deadline or after a lost
connection, the host opens the source again. We should add one only if that gap proves to
be a real problem.

## Design questions

### Could a resource advertise `camera://host:9999`?

For naming a source, yes. A resource URI may be better than a new list method, and we would
like the group's view.

For connecting, a **fixed** address is enough only when the endpoint is already reachable, the format
is fixed, and access is handled elsewhere. WebRTC needs an offer from the host before the
server can answer, and anyone with a copy of a fixed address can use it.

A **fresh** address avoids both problems. Reading the resource returns an address that works once, and
the host sends its WebRTC offer there. This is how WHIP and WHEP work, it needs no new MCP method, and it
worked in our tests. Its limit is that each connection carries media one way, with no channel for a
person's input. `realtime/open` puts media, state and input on one connection.
[Question 3](05-narrowed-questions.md#3-do-we-need-new-methods-or-only-an-agreed-address) compares them.

### Is audio and video separate from the general case?

The media itself is separate, and WebRTC already handles it. Finding a source, handing off
from a tool, consent, authorization and ending access are the same for a camera and a shared
terminal. A shared browser needs both video and state on one connection. Two extensions would
define the same steps twice.

If the group prefers to split the work, media could go first without changing this design.

### Why two connection types?

The prototype supports both. WebRTC gave better video on slow and unreliable links. WebSocket is simpler,
and in our tests it was usually faster for audio. Whether the second is worth its cost is
[question 2](05-narrowed-questions.md#2-webrtc-only-or-websocket-too).

### Can people on different hosts share a source?

Yes. The server holds the shared state, and each host opens its own connection with its own
authorization. One person can use Claude and another ChatGPT with the same browser on the same
server, if both hosts support the extension.

Who is present, what each person may do and how conflicts are settled are decisions for the
server. They differ between apps, so they do not belong in the protocol. A shared document or
whiteboard can often work this way with tools, subscriptions and an App, without `realtime`.

### How does it work with Tasks and Events?

They stay separate and can refer to the same source. An event can say "motion at the loading
bay," and the host can then open the camera. A connection does not keep a task alive, and
closing it does not cancel one.

### What about Streamable HTTP and stdio?

The MCP messages are ordinary requests and work over either. The live connection is separate:

- **Streamable HTTP:** the host connects directly, or through a TURN relay when WebRTC has no
  direct route.
- **stdio:** the server can listen on loopback, but some environments forbid local ports. The
  [HTTP/2 over STDIO](https://github.com/modelcontextprotocol/transports-wg/pull/79) work may
  offer a better path.

### Does this bring sessions back?

It does not add an MCP session, and no other request depends on the connection. But a live
connection is state, and one server instance holds it.

We tested the first prototype with two instances and no shared storage. A ticket issued by one
was rejected by the other. A close request sent to the other did nothing, and the connection
stayed open. A server with several instances needs shared ticket state or routing. Closing the
connection itself always works, because it reaches the instance that holds it.

### Why an extension?

Most servers and hosts will never need it, it adds dependencies, and it can be tested without
changing core.

## Security requirements

- `realtime/open` uses the same authorization as other MCP requests. The server checks access
  to the specific source, not only to the server.
- Tickets are short-lived, single-use, and not placed in a URL.
- A `connectionId` is not a credential. Closing requires the same authorized caller.
- `authorizedUntil` is enforced on the live connection. The name and end reasons should match
  the subscription authorization drafts
  ([PR #67](https://github.com/modelcontextprotocol/transports-wg/pull/67),
  [PR #68](https://github.com/modelcontextprotocol/transports-wg/pull/68)).
- Hosts need consent before connecting, and a visible indication while anything is received or
  sent. Sending a user's microphone or camera to a server needs separate, explicit consent.
- WebRTC can reveal network addresses. Hosts should be able to require a relay.
- Shared video can show what a person types, such as an email address at sign-in, even when the text
  state leaves it out. The current design has no way to pause only the model's view
  ([question 8](05-narrowed-questions.md#8-how-should-private-moments-in-shared-video-be-handled)).
- Media and observations are untrusted input. Text on screen, speech or an observation can
  carry a prompt injection, and must not authorize a tool call.

## Evidence so far

The prototype has eleven example servers, a browser host and a command-line client. All of it
comes from one author, so it shows feasibility, not interoperability. The host has no code for any
particular server, and has a view that compares both ways to follow live state side by side.

| Question | Result |
| --- | --- |
| Can one client open different sources with the same code? | **Yes, locally.** The command-line client received media from all six video and audio servers. |
| Can a host use a server it has never seen? | **Yes,** in a test with a server written only for that test. |
| Does it work without an MCP App? | **Yes.** The same client has no UI. |
| Is one request and response enough to connect WebRTC? | **Yes** in these tests, with ICE candidates in the offer and answer. |
| Are message schemas enough for a model to follow live state? | **No.** The first version needed separate code for each source. Observations fix this, but so does a subscribed resource. |
| Can the server run as several instances? | **Only with shared state or routing.** With shared storage, a second instance accepted the first one's ticket and closed its connection. |
| Does access end when it should? | **Yes** in tests, for both connection types. |
| Can a live model watch a remote MCP feed? | **Built, not yet covered by a repeatable test.** |
| Is it better for live state with no media? | **No.** A subscription cost one more round trip. An Event was as fast. |
| Is it better for alerts? | **No.** Events also recovered an alert raised while disconnected. |
| Is it better for video? | **Not shown.** It is faster and uses less data above about three images a second, but we have not shown that a model benefits. |
| Is it better for listening to a user? | **No.** At an 80 ms round trip, a careful tool took 179 ms, WebRTC 181 ms and a WebSocket 136 ms. |
| Is it better for a spoken conversation? | **Not faster.** WebRTC was the slowest on a good link, and the steadiest with heavy packet loss. |
| Is it better for controlling remote video? | **Not faster than an App.** It works without one, and the host can see and stop it. |
| Does it hold up better on a poor network? | **For video, mostly.** WebRTC was sharper and froze for less time on slow and lossy links, but was slower to recover from an outage. **For a microphone, no.** It lost words in outages, and the best alternatives did not. |
| Does audio work in both directions? | **Yes** in tests with generated sound. Not tried with a real microphone. |
| stdio, a full OAuth login, a TURN relay | Not tested |
| Independent host or server | None yet |

## Prior work

- **[SEP-1288, WebSocket Transport](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/1288):**
  closed. A main concern was that browser WebSockets cannot set an authorization header.
  Here, authorization happens on the MCP request instead.
- **[SEP-2433, Transfer Descriptors](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2433):**
  closed. A broader proposal for negotiating transfers outside MCP. This one is limited
  to live connections.
- **[SEP-2532, Resource Streaming](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2532):**
  binary resource content. It could suit finite media, but does not negotiate a live
  connection.
- **[ext-apps #737](https://github.com/modelcontextprotocol/ext-apps/issues/737):** an
  independent request about managing WebRTC sessions for server-rendered CAD.
- **[Review of PR #43](https://github.com/modelcontextprotocol/transports-wg/pull/43#discussion_r3431589556):**
  Peter Alexander noted that live media has unclear model integration and may warrant
  its own working group. The first is why observations exist and why
  media goes straight to the model. We agree the second needs a decision.

## Questions for the group

These are open. [discussion.md](05-narrowed-questions.md) gives the options, the case for and against each, what we
measured and what we recommend.

1. How should a model follow live state: a subscribed resource, or messages on the connection?
2. WebRTC only, or WebSocket too?
3. Do we need new methods, or only an agreed address?
4. How does a host find a source?
5. Should the model act through tools or over the connection?
6. Should the first version include the user's microphone and camera?
7. Where does this work belong?
8. How should private moments in shared video be handled?

## Next steps

1. Discuss the questions above with the group, starting with which uses should come first.
2. Test with a real live model, a real microphone, stdio and a TURN relay.
3. Find a second, independent host or server and test them together.
4. Agree on an owner and an experimental repository.
5. Use the results to decide whether to write an Extensions Track SEP.
