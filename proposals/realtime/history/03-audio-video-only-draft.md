> **Superseded.** The first rewrite, 2026-12-22, which limited the scope to audio and video. Text unchanged. See [decisions.md](../decisions.md) for what changed and why.

# Realtime Media for MCP

- **Status:** Draft for review. Not a SEP.
- **Author:** Ruben Casas ([@infoxicator](https://github.com/infoxicator))
- **Related:** [Tool Streaming Brief (PR #43)](https://github.com/modelcontextprotocol/transports-wg/pull/43), [Pluggable Transports (SEP-2598)](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2598), [Sessionless MCP (PR #25)](https://github.com/modelcontextprotocol/transports-wg/pull/25)
- **Prototype:** [mcp-realtime-channels-poc](https://github.com/infoxicator/mcp-realtime-channels-poc)

## Summary

Some models can now watch and listen continuously. MCP has no standard way for a
server to give them something to watch or listen to.

This proposes an optional extension, with the working name `realtime`, that lets
a host open a live audio or video connection to an MCP server. MCP carries the
request to connect and the authorization. The media travels over WebRTC, outside
JSON-RPC. The host owns the connection and decides what reaches the model and
the user.

The first version covers audio and video from server to host. Live
application data (cursors, terminals, shared documents) is a separate question,
for the reasons given in [Why start with audio and video](#why-start-with-audio-and-video).

We would like the working group to:

1. Agree or disagree with the problem and the interaction model.
2. Decide where the work belongs: Transports, or a separate interest or working
   group that Transports helps to form.
3. If there is interest, sponsor an experimental extension repository.

We are not asking for space in the March 2027 specification release.

## Problem

**A remote camera and a live model.** A user on a voice call with an assistant
says "watch the loading bay and tell me when the truck arrives." An MCP server
has the camera. Today it can return a snapshot, or a URL that only a host with
custom code can use. The model cannot watch the feed through MCP.

**A remote browser or desktop.** A server runs a browser for the agent. The agent
acts through tools, but the user and the model see the page only as occasional
screenshots. They miss a dialog that opens and closes, or a page that changes
while the model is deciding what to do.

**A host with no UI.** An MCP App can open its own connection and show a video to
the user. The host and model cannot see that connection, and a command-line or
background agent has no iframe to run it in.

In each case the server has a live source, the host may have a model that accepts
live input, and every pair of them needs a private integration.

### Why existing features do not cover it

| Feature | What it does well | What is missing here |
| --- | --- | --- |
| Tool results and Tool Streaming (PR #43) | Output produced by one tool call, with a start and an end | A source that exists before the call and continues after it. PR #43 lists handover to live models as something to consider; this is a proposal for that part. |
| Resources and subscriptions | Naming and reading content, and learning that it changed | Codec negotiation, media timing and packet loss handling |
| Events | Discrete things that happened, including while no one is watching | Continuous media |
| Tasks | Long-running work with a status and a result | A task can tell you that a recording finished. It does not carry the recording live. |
| MCP Apps | Showing a live view to a person | The host and model cannot see media on the App's own connection, and it needs a UI |
| Pluggable Transports (SEP-2598) | Carrying MCP messages over another transport | This is not MCP traffic. It is media that MCP helps to set up. |

### When not to use it

- **Alerts and state changes:** use Events or resource subscriptions.
- **Partial output from a tool:** use Tool Streaming.
- **One image or recording:** return it from a tool or resource.
- **Machine control loops:** a model is too slow and too unpredictable. Keep the
  loop and its safety limits on the server.

## Proposed interaction model

1. The server describes a **realtime source**, such as a camera.
2. The host learns about it by listing sources, or from a tool result that refers
   to one. The second route is the tool handoff.
3. The **host** decides whether to connect, applying its own policy and asking the
   user if needed.
4. The host opens the source with one MCP request, which exchanges a WebRTC offer
   and answer.
5. Media flows directly between server and host. The host sends it to a live
   model, shows it to the user, or both.
6. The model acts on the source through **ordinary tools**.
7. Either side ends the connection by closing it.

```mermaid
sequenceDiagram
    actor User
    participant Model
    participant Host
    participant Server as MCP server
    User->>Host: Watch the loading bay
    Host->>Model: User request
    Model->>Host: Call connect_camera
    Host->>Server: tools/call
    Server-->>Host: Result refers to source loading-bay
    Note over Host: Check policy and user consent
    Host->>Server: realtime/open with WebRTC offer
    Server-->>Host: WebRTC answer and authorization deadline
    Server-)Host: Live video over WebRTC
    Host-)Model: Video track or sampled frames
    Model-->>User: The truck has arrived
```

The model never receives a socket, ticket or SDP. The user never chooses a
transport. The tool call finishes at the handoff, so the model does not have to
interact with a call that is still running.

### Responsibilities

| | Responsible for |
| --- | --- |
| **Server** | Describing sources, authorizing each open, producing media, enforcing limits, ending access |
| **Host** | Consent, opening and closing, choosing who receives the media, adapting it to the model |
| **Model** | Asking for a source and acting through tools |
| **MCP App** | Optional display. The host may pass it the media, but nothing depends on an App. |

### If the host or model cannot use live media

The source must still be useful. A server should also offer a normal tool or
resource for the same information, such as a snapshot. A host whose model accepts
only images can sample frames from the video. A host without the extension ignores
the reference and uses the rest of the tool result.

## Illustrative protocol

This makes the interaction concrete enough to discuss. Names and fields are not
final, and the prototype currently uses `channels/*` with slightly different
shapes.

A tool result refers to a source:

```json
{
  "content": [{ "type": "text", "text": "The loading bay camera is available." }],
  "_meta": {
    "io.modelcontextprotocol/realtime": { "sourceId": "loading-bay" }
  }
}
```

`realtime/list` returns the same sources with enough detail to choose one:

```json
{
  "sources": [{
    "id": "loading-bay",
    "title": "Loading bay camera",
    "media": ["video"],
    "profiles": ["webrtc"],
    "iceServers": []
  }]
}
```

The host opens it:

```json
{
  "method": "realtime/open",
  "params": {
    "sourceId": "loading-bay",
    "profile": "webrtc",
    "offer": "v=0..."
  }
}
```

```json
{
  "connectionId": "rt_8f2c",
  "answer": "v=0...",
  "authorizedUntil": "2027-01-12T17:00:00Z"
}
```

`realtime/close` takes a `connectionId`. It is for cleanup when the media
connection cannot be closed normally.

There is no `realtime/refresh`. To continue past the deadline, or after losing the
connection, the host opens the source again. This is simpler, but it can cause a
visible gap. We should add refresh only if that proves to be a real problem.

## Design questions

### Could a resource advertise `camera://host:9999`?

For naming a source, yes. A resource URI may be a better fit than a new list
method, and we would like the group's view.

For connecting to it, an address alone is enough only when the endpoint is already
reachable, the media format is fixed, and access is handled elsewhere. WebRTC needs
an offer from the host before the server can answer. Remote servers also need to
authorize each connection, and a URL with a long-lived credential in it is easy to
leak. That exchange needs a request and a response, which is what `realtime/open`
provides.

### Why start with audio and video?

Because the host can use them without knowing anything about the server. A video
track can go to any model that accepts video, or be sampled into images for one
that does not. The same host code works for a security camera and a remote browser.

Application data does not work this way yet. Our prototype sends terminals,
whiteboards and shared documents over WebSocket, with a JSON Schema for each
message. The schemas let the host *send* valid messages. They did not tell it what
the model should *see*. We ended up writing separate host code for each data source,
for example to turn terminal bytes into the current screen.

There is also a simpler option for much of that data: the App and server share
state over their own connection, and the model reads or changes it with ordinary
tools. Before including application data, we should show a case where that is not
good enough, and a general way to present the data to a model.

The open request names a `profile`, so another one could be added later without
changing the interaction model.

### How does it work with Tasks and Events?

They stay separate and can refer to the same source. An event can say "motion at the
loading bay," and the host can then open the camera. A task can process a recording
while the user watches it live. A realtime connection does not keep a task alive, and
closing the connection does not cancel one.

### Which direction does media flow?

| Direction | Example | First version |
| --- | --- | --- |
| Server produces, host consumes | Camera, remote browser, generated audio | Yes |
| Host produces, server consumes | User's microphone to a transcription server | Not yet. It needs stronger consent rules, and we have not built it. |

### What about Streamable HTTP and stdio?

The MCP messages are ordinary requests, so they work over either. The media is the
difficult part on stdio:

- **Streamable HTTP:** host and server connect with WebRTC, using a TURN relay when
  no direct route exists.
- **stdio:** WebRTC over loopback should work, but opens local ports, which some
  environments forbid. The [HTTP/2 over STDIO](https://github.com/modelcontextprotocol/transports-wg/pull/79)
  work may offer a better byte stream. We have not tested either.

### Does this bring sessions back?

It does not add an MCP session, and no other request depends on the connection. But
a live connection is state, and one server instance holds it.

We tested this using the prototype's WebSocket path, with two instances and no shared
storage. A ticket issued by the first was rejected by the second (HTTP 401). A close
request sent to the second did nothing, and the connection stayed open.

Using WebRTC avoids most of this: the instance that answers the offer also holds the
connection, and closing the connection ends it without another MCP request. Servers
must detect that closure and clean up. A server that supports `realtime/close` across
instances must route the `connectionId` to the right one.

### Why an extension?

Most servers and hosts will never need it, it adds media dependencies, and it can be
tested without changing core. SEP-2598 also points new methods toward extensions.

## Security requirements

- `realtime/open` uses the same authorization as other MCP requests. The server
  checks access to the specific source, not only to the server.
- A `connectionId` is not a credential. Closing requires the same authorized caller.
- `authorizedUntil` must be enforced on the media connection, not only on the request
  that opened it. The name and meaning should match the subscription authorization
  drafts ([PR #67](https://github.com/modelcontextprotocol/transports-wg/pull/67),
  [PR #68](https://github.com/modelcontextprotocol/transports-wg/pull/68)).
- Hosts need consent before connecting and a visible indication while media is being
  received or sent to a model provider.
- WebRTC can reveal network addresses to the server. Hosts should be able to require a
  relay.
- Audio and video are untrusted input. Text on screen or speech in a feed can carry a
  prompt injection, and must not authorize a tool call.

## Evidence so far

The prototype has ten example servers, a browser host and a command-line client. All
of it comes from one author, so it shows feasibility, not interoperability.

| Question | Result |
| --- | --- |
| Can one client open different video sources with the same code? | **Yes, locally.** The command-line client received VP8 video from all five video servers: a camera, a remote browser and three public feeds. |
| Does it work without an MCP App? | **Yes.** The same client has no UI. |
| Is one request and response enough to connect WebRTC? | **Yes** in these tests, with ICE candidates included in the offer and answer. |
| Are data messages with schemas enough for a model? | **No.** The host needed separate code for each source. |
| Can the server run as several instances? | **Not without routing or shared state.** See above. |
| Host-to-server media, or audio from a server | Not built |
| stdio | Not tested |
| OAuth, expiry and revocation of a live connection | Not built |
| Independent host or server | None yet |

One lesson applies to any version: **sending an action is not the same as completing
it.** Early versions told the model that an edit or keystroke had worked as soon as it
was sent, even when the server had rejected or dropped it. This is a strong reason to
keep model actions in tool calls, which already return a result.

## Prior work

- **[SEP-1288, WebSocket Transport](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/1288):**
  closed. A main concern was that browser WebSockets cannot set an authorization header.
  Here, authorization happens on the MCP request instead.
- **[SEP-2433, Transfer Descriptors](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2433):**
  closed. A broader proposal for negotiating transfers outside MCP. This one is limited
  to live media.
- **[SEP-2532, Resource Streaming](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2532):**
  binary resource content. It could suit finite media, but does not negotiate a live
  connection.
- **[ext-apps #737](https://github.com/modelcontextprotocol/ext-apps/issues/737):** an
  independent request about managing WebRTC sessions for server-rendered CAD.
- **[Review of PR #43](https://github.com/modelcontextprotocol/transports-wg/pull/43#discussion_r3431589556):**
  Peter Alexander noted that live media has unclear model integration and may warrant
  its own working group. Starting with audio and video is our answer to the first point.
  We agree the second needs a decision.

## Questions for the group

1. Is server-to-host audio and video the right first scope?
2. Should sources be resources with extra metadata, or have their own list method?
3. Is a reference in tool result `_meta` the right handoff, and should it match what
   PR #43 adopts?
4. Is WebRTC alone enough for the first version?
5. What must a host tell a server, or the user, when it samples or drops media?
6. Which group should own this?

## Next steps

If the group agrees with the direction:

1. Agree the scope and owner, and set up an experimental repository.
2. Reduce the prototype to the protocol above, including enforced expiry and source-level
   authorization.
3. Add an audio source and test stdio.
4. Find a second, independent host or server and test them together.
5. Use the results to decide whether to write an Extensions Track SEP.
