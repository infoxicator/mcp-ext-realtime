# Realtime for MCP

- **Status:** Draft for discussion. Not a SEP.
- **Author:** Ruben Casas ([@infoxicator](https://github.com/infoxicator))
- **Related:** [Tool Streaming Brief (PR #43)](https://github.com/modelcontextprotocol/transports-wg/pull/43), [Events (SEP-3415)](https://modelcontextprotocol.io/seps/3415-events-extension), [Pluggable Transports (SEP-2598)](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2598), [Sessionless MCP (PR #25)](https://github.com/modelcontextprotocol/transports-wg/pull/25)
- **Prototype:** [mcp-realtime-channels-poc](https://github.com/infoxicator/mcp-realtime-channels-poc)
- **More:** [questions for the group](discussion.md), [evidence](../../evidence/README.md), [how and why this changed](decisions.md), [prototype changes](prototype-changes.md)

## Summary

> How can any MCP host and server set up a live, supervised interaction in which people, apps and
> models take part continuously, whatever they exchange and however it travels?

MCP lets a model ask a question, start work, or learn that something happened. It has no
agreed way to **take part in something while it is happening**: a conversation, a browser or
terminal that a person is also using, a drawing in progress, a camera.

Servers can already build these with private connections and conventions. Each one then works
only with hosts written for it. MCP Apps solved the same problem for user interfaces: servers could
already return HTML, and what was missing was a form that every host understood.

This proposes exploring an optional extension, `realtime`, in three parts that can be decided separately:

1. **A common lifecycle.** How a host finds, opens, authorizes, pauses and ends a live interaction.
2. **Interaction profiles.** What each kind of interaction needs, such as media, a terminal, or remote
   display and input.
3. **Taking part.** How people, apps and models share an interaction, hand over control, and
   know what the others were seeing.

**We want to keep the question broad and the first specification small.** The first version could be the
lifecycle and one or two profiles. The rest is for experiments, some of which may show that MCP already
has what is needed.

We would like the working group to discuss the problem, help choose the first experiments, and say where the
work belongs. We are not asking for space in the March 2027 release.

## The gap

Four uses lead this proposal, because each asks something different of a design.

**Shared browser.** An agent gets stuck at a login page. The user takes over, signs in, and hands
back. The person needs live video and input. The agent must not see the password, must stop
acting while the person has control, and must know what is true when it resumes.

**Voice conversation.** A user talks with a server that translates or answers. Sound goes both ways, and the
user can interrupt. After a bad connection, old speech should be dropped, not played five seconds late.

**Interactive terminal.** A person and an agent share one running program. Both need its output in order, and a
way to type, interrupt, resize and take over. This should work in a command-line host with no UI for Apps.

**Collaborative canvas.** "While I draw this, tell me which dependencies I forgot. What about *this*
service?" The model needs to connect speech, pointing and drawing in time, and perhaps sketch
alongside.

Cameras, machine sounds, telemetry and shared documents raise the same questions, and we keep them in
[the experiments](#what-to-try-next).

### What today's features can do

There are two questions here, and an earlier draft mostly asked the first: can today's features do it, and can a host
do it with **a server it has never seen**?

| Need | Best option today | Can it be done? | With an unfamiliar server? |
| --- | --- | --- | --- |
| Model acts, or checks something | Tools | Yes | **Yes** |
| Model learns that something happened | Events | Yes | **Yes** |
| Model reads the current state | Resource and subscription | Yes | **Yes** |
| Model looks at a picture now and then | Subscribed picture resource | Yes | **Yes** |
| Person sees and controls something live | App with its own connection | Yes, as fast or faster | **Partly.** Needs a host with Apps. The host cannot see, pause or stop the stream. |
| Model watches or listens continuously | Video or audio pieces from a tool | Yes, on good networks | **No.** Nothing says which tool is a live source, or how to read it. |
| User speaks to a server | Audio chunks to a tool | Yes, at similar speed | **No.** Nothing says which tool wants the microphone, in what format, or to ask first. |
| User holds a conversation | The same, with Events for the reply | Yes, at similar speed | **No.** Also needs rules for playback and interruption. |
| Person and agent share a terminal, with no App | Tools to type, and Events for the output | Yes, as fast | **No.** Nothing says which tool types, or what the output looks like. |
| Model follows a drawing, gestures or raw measurements | Tools, Events or resources | **Not tested** | **Not tested** |

The first question decides whether MCP needs a new *ability*. The second decides whether it needs an *agreement*, which is what a
protocol provides. In our tests, every working design for continuous audio, video and terminals needed agreements that MCP does not have,
and more than one design worked once it had them.

**Speed is not the case for this extension.** Today's features were often as fast on a good network. WebRTC did give
sharper and steadier video on slow or unreliable ones.

### What we do not know

Our tests measured how quickly small pieces of state and media arrive. They did not measure what an agent does with them.
These questions are open:

- Does a live model make better decisions when it perceives continuously?
- Can a host supervise a whole interaction, including pausing it and handing over control?
- What does live data other than media need? We tested a short text description of the current state, which resources handle well, and
  a terminal, where tools with Events matched `realtime` once both had an agreement. Drawing, gestures and raw measurements are untested.

An earlier draft limited `realtime` to audio and video because of those tests. They did not support that, and we
[withdrew it](decisions.md#why-we-widened-the-scope-again).

### Different information needs different delivery

"Live data" is not one thing. This is the distinction the earlier draft missed.

| Kind | Example | What matters | Where to start |
| --- | --- | --- | --- |
| Current state | Temperature now, the page that is open | Only the latest | Resource subscription |
| Occurrence | Temperature crossed a limit | It must not be lost | Events, with replay if the server offers it |
| Ordered changes | Terminal output, edits, drawing strokes | Every step, in order | **Open.** Events or a live connection. For a terminal, both worked equally well |
| Timed samples | A waveform, a pointer's path, a musical clock | When each happened | **Open** |
| Continuous media | Voice, video | Freshness, or completeness for a transcript | **Open.** WebRTC, or WebSocket for audio |
| Input from a person | Keys, pointer, control | Order and quick response | **Open** |

## Three parts

### 1. A common lifecycle

This is the smallest useful piece, and the same for every use:

- Describe a **source**, such as a browser or a microphone, and refer to it from a tool result.
- Open it with a check of access and consent, agree on a connection, and get a deadline.
- Pause, end or revoke it, and clean up.

The live traffic itself travels over WebRTC or WebSocket, outside JSON-RPC.

### 2. Interaction profiles

A lifecycle alone lets a host connect to an unfamiliar terminal and read a description of it. The host still cannot type
into it, because nothing says how to send a key. An earlier version of the prototype had a message schema for each server. We
removed them, because a schema did not tell a model what to do. That left a gap: **the prototype treats this traffic as
private to the server and its App.** The exceptions are two experiments: a [terminal profile](profiles/terminal.md) and a [conversation profile](profiles/conversation.md).

A profile would define the least that two strangers need to agree on. A source would name the profiles it supports, and a host would
support the ones it wants. Candidates, none of them decided:

| Profile | What it might define | Reuse first |
| --- | --- | --- |
| **Media** | Kind, direction, format, playback, interruption | WebRTC, and formats that live models use |
| **Terminal** ([tried](profiles/terminal.md)) | Output, keys, size, exit, who has control. It could also run on tools and Events | Existing terminal conventions |
| **Conversation** ([tried](profiles/conversation.md)) | Who speaks, words as they come, stopping, what others got. It could also run on tools and Events | Events, and the audio format of live voice models |
| **Remote display and input** | Pointer and key events, size, who has control | Remote desktop conventions, and media for the picture |
| **Timed data** | Timestamps, order, gaps, sampling rate | Events' payload schemas, telemetry formats |
| **Application data** | Nothing about the content. It stays private to the server and its App. | What the prototype does today |

Merging documents, presence and roles stay with the application. They differ too much between apps to share.

### 3. Taking part

**How a model takes part.** "Watching" can mean three things, and they need different support:

| Mode | What happens | State today |
| --- | --- | --- |
| Informed | The model gets the latest information when it next runs | Works with a resource or an observation |
| Woken | Something important starts or interrupts a turn | Events, with the host deciding |
| Continuous | A live model perceives and responds at the same time | **The least tested,** and the main reason for this work |

Waking and taking part fit together. When assistants woke each other with Events, each needed 15 to 25 seconds to start. In our
[agent conversation](../../evidence/README.md#12-agents-that-talk-to-each-other), an Event can invite an agent, which then stays. **What removes the wait is a host that keeps
its agent live, not a faster connection,** and no protocol can give a host that.

**Who has control.** Browsers, terminals and remote desktops all need to say who may act now, whether control is shared, how a
person takes it back at once, what happens to actions already on their way, and when the agent may resume. The prototype does part of this
for its browser and its terminal. We think the way to **announce** a change of control may be common, while the rules for who
may take it stay with the server.

**What was true when the model acted.** Media, state and actions can arrive at different moments, even on one connection.
A model may see one booking in the video, read about another in the state, and then cancel the wrong one. Timestamps, state
revisions and conditions on an action ("only if this is still selected") could prevent that. Several prototype tools already
refuse an action based on an old revision, but nothing links a revision to a moment in the video.

**Who receives what.** A stream may be for the person, the model, an App, or all of them. Before a private moment, such as a
login, the host needs to confirm that the model has stopped receiving. A notice that arrives after the frames is
too late.

**Apps.** One connection owned by the host could serve the person, a restricted App and the model. The prototype does this. We
suggest a companion profile, developed with the Apps extension, so that `realtime` works without Apps and Apps can use it when
both are present.

## How it works

1. The server describes a source. The host finds it from a tool result, or by listing.
2. The **host** decides whether to connect, applying its policy and asking the user if needed.
3. The host opens the source with one MCP request.
4. Live traffic flows directly between server and host. The host shares it with the person, the model or an App.
5. For actions with consequences, the model uses **ordinary tools**.
6. Either side can end the connection by closing it.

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
    Server-)Host: Live video and state
    Host-)Model: What the model should see
    Model->>Host: Call browser_click
    Host->>Server: tools/call
    Server-->>Host: Result: login page needs the user
    Note over Host,Server: Person takes control. Model stops receiving and acting
    User-)Host: Signs in
    Host-)Server: User input on the live connection
    Note over Host,Server: Person hands back
    Server-)Host: Signed in, booking page open
    Host-)Model: Latest state
    Model->>Host: Call browser_click
```

The model never receives a socket, ticket or SDP, and the user never chooses a transport. The first tool call finishes at
the handoff, so nothing has to interact with a call that is still running.

### Why the model acts through tools

A tool call has a schema, approval and a result. In early versions of the prototype the model acted over the live
connection, and it was told that edits had worked when the server had rejected or dropped them.

So tools are the right default for anything with consequences. That experience says nothing about light, short-lived
actions, such as an agent's pointer, a temporary mark or a sketch. We would like to
[leave room for those](discussion.md#5-should-the-model-act-through-tools-or-over-the-connection).

Servers decide who acted from the authorized caller, not from the content of a message.

### If live access is not available

The source must still be useful. A server also offers an ordinary tool or resource for the current state. A host without
the extension ignores the reference and uses the rest of the tool result.

### When something simpler is enough

- **Something happened:** use Events. Ask for replay if it must not be missed, because it is optional.
- **The current state of something:** use a resource, with a subscription.
- **Partial output from one tool call:** use Tool Streaming.
- **An occasional look at a document or picture:** use a tool or resource.
- **Safety control of a machine:** keep it on the server. A live view can help a person supervise, but must not be what keeps it safe.

## Relation to other work

| Work | Relation |
| --- | --- |
| Tool Streaming (PR #43) | We suggest that it covers output from one call, and `realtime` covers sources that exist before and after a call. **The group has not settled this.** PR #43 also mentions supervision by a model or user, and handover to live models. |
| Events | The first choice for occurrences, and possibly for ordered changes. A timed data profile could reuse its schemas. |
| Resource subscriptions | The first choice for current state. They do not say how fresh the state must be, whether it should replace what the model has, or how it relates to a live stream. |
| Tasks | They report the status and result of work. A connection does not keep a task alive, and closing it does not cancel one. |
| MCP Apps | Optional, with a companion profile. |
| [A2A](https://a2a-protocol.org/latest/specification/) | The better choice for giving another agent a task. It has no live media, and no rules for who speaks. |
| Pluggable Transports (SEP-2598) | They carry MCP messages. This traffic is not MCP messages. |

## Illustrative protocol

This shows the lifecycle in the prototype. Names and fields are not final, and there are
[other ways to do it](discussion.md#3-do-we-need-new-methods-or-only-an-agreed-address). [contract.md](contract.md) has the
full version. Apart from the terminal experiment, it does not yet include interaction profiles, control, shared time, or recipients.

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

With WebSocket it returns a URL and a short-lived, single-use ticket. `realtime/close` cleans up when the connection cannot be
closed normally. To continue after the deadline or a lost connection, the host opens the source again.

**State for the model** has two forms in the prototype: a subscribed resource, or a message on the connection that replaces the
one before it. [Question 1](discussion.md#1-how-should-a-model-follow-the-current-state) compares them.

## Design questions

### Could a resource advertise `camera://host:9999`?

For naming a source, yes. It may be better than a new list method.

For connecting, we earlier said that a fixed address cannot negotiate WebRTC and is unsafe. **That was too strong.** It is true of the
address we tested, which was a WebSocket with no authentication. A fixed HTTPS address can check a token, accept a WebRTC offer and return
an answer. [WHIP](https://www.rfc-editor.org/rfc/rfc9725.html) does this for sending media one way, and a similar convention could
work both ways. An address created by reading a resource also worked in our tests.

We still lean towards an explicit open operation, because it puts access, consent, a deadline and ending in one place.
We have not yet compared it with the strongest version of the alternative.
[Question 3](discussion.md#3-do-we-need-new-methods-or-only-an-agreed-address) sets this out.

### Is audio and video separate from the general case?

The media itself is, and WebRTC already handles it. Finding a source, handing off from a tool, consent, access and
ending are the same for a camera and a terminal, and a shared browser needs media, input and state together. That is why we
suggest one lifecycle with separate profiles.

### Can people on different hosts share a source?

Yes. The server holds the shared state, and each host opens its own connection with its own authorization. Presence, roles and
conflicts are for the server to decide.

### What about Streamable HTTP and stdio?

The MCP messages are ordinary requests and work over either. The live connection is separate:

- **Streamable HTTP:** the host connects directly, or through a TURN relay when WebRTC has no direct route.
- **stdio:** the server can listen on loopback, but some environments forbid local ports. The
  [HTTP/2 over STDIO](https://github.com/modelcontextprotocol/transports-wg/pull/79) work may offer a better path.

### Does this bring sessions back?

It does not add an MCP session, and no other request depends on the connection. But a live connection is state, and one
server instance holds it. A server with several instances needs shared storage or routing, which the prototype supports.

## Security requirements

- Opening a source uses the same authorization as other MCP requests. The server checks access to the specific source.
- Tickets are short-lived, single-use, and not placed in a URL. A `connectionId` is not a credential.
- The deadline is enforced on the live connection. Its name and end reasons should match the subscription
  authorization drafts ([PR #67](https://github.com/modelcontextprotocol/transports-wg/pull/67),
  [PR #68](https://github.com/modelcontextprotocol/transports-wg/pull/68)).
- Hosts need consent before connecting, and a visible indication while anything is received or sent. A microphone or camera
  needs separate, explicit consent.
- **Hosts must control who receives each stream:** the person, the model, an App, or a model provider. Before private activity
  starts, the host confirms that the model has stopped receiving and that its actions are on hold. Content already in a buffer
  must not be sent on, and a reconnection must not end the pause
  ([question 8](discussion.md#8-how-should-private-moments-be-handled)). The prototype has a pause in the host,
  but no confirmed handover.
- WebRTC can reveal network addresses. Hosts should be able to require a relay.
- Media and state are untrusted input. Text on screen or speech can carry a prompt injection, and must not authorize a tool call.
  Text can be marked with who said it. The voice APIs we read treat all sound as the user, so a host should give a model that hears other agents no tools with consequences.
- **An account does not say who acts.** A person and their agents can share one. A server that treats them differently needs a separate grant for each agent.

## Evidence so far

The prototype has twelve example servers, a browser host, a command-line client and a host for live agents. All of it comes from one author, so it
shows feasibility, not interoperability. The [evidence](../../evidence/README.md) has the numbers and their limits.

| Shown | Not shown |
| --- | --- |
| One host, with no code for a particular server, opened video and audio from servers it had never seen. | Independent hosts and servers working together |
| It works without an App. A command-line host became a full terminal for two servers it had never seen. | That a terminal needs `realtime`. Tools with Events performed the same once both had an agreement |
| The lifecycle works: checked access, an enforced deadline, and closing from another instance. | stdio, a full OAuth login, a TURN relay |
| Events recovered an alert that a live connection lost, on a server that offers replay. | Drawing, gestures, raw telemetry or a shared clock compared with today's features |
| Tools carried audio and a conversation at a similar speed, with private agreements. | Whether real speech and people prefer fresh or complete audio |
| Agents in separate hosts talked, interrupted and recovered live, through a host with no code for the server. | That this needs `realtime`: tools with Events were 5 to 9 ms slower. Or that real models gain from it |
| At the same picture rate, tools and realtime missed the same things. | **Whether continuous perception helps a real model.** No live model has been tested |
| A person can take over and hand back a shared browser and a terminal. In a test with scripts, this prevented every wrong command in the terminal. | How often real people and models collide |

## What to try next

The next experiments should measure outcomes, not more delays: whether the task succeeded, wrong actions, lost
interactions, cost, what people thought, and **how much had to be agreed privately**. Each should include the best version with
today's features, and we will report it if that is enough.

| Experiment | What it would tell us |
| --- | --- |
| A live model answers "did the vibration start before the warning light, and did the sound change?" | Whether continuous perception improves decisions |
| Two independent hosts use the same unfamiliar server | Whether the lifecycle and a profile are enough to agree on |
| A person and an agent act in one browser at the same time | Whether handover and revisions prevent wrong actions |
| ~~A command-line host opens an unfamiliar terminal, with no App~~ **Done** | An agreement for terminals is useful. It works [as well on tools and Events](discussion.md#11-which-interactions-beyond-media-deserve-a-shared-profile) |
| ~~Several agents talk to each other live~~ **Done with scripts** | The agreement works, [as well on tools and Events](discussion.md#11-which-interactions-beyond-media-deserve-a-shared-profile) |
| The same with real voice models from different companies | Whether they interrupt usefully, whether slow ones get a turn, and what it costs |
| Someone draws, points and talks while a model responds | Whether continuous collaboration does something a snapshot cannot |
| A long voice session with interruptions and lost connections | Which rules for freshness and recovery people prefer |
| One connection shared by a person, a restricted App and a model | Whether a host in the middle improves privacy and portability |

## Prior work

- **[SEP-1288, WebSocket Transport](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/1288):**
  closed. A main concern was that browser WebSockets cannot set an authorization header. Here, authorization happens on the MCP
  request instead.
- **[SEP-2433, Transfer Descriptors](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2433):**
  closed. A broader proposal for negotiating transfers outside MCP.
- **[SEP-2532, Resource Streaming](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2532):**
  binary resource content. It could suit finite media, but does not negotiate a live connection.
- **[ext-apps #737](https://github.com/modelcontextprotocol/ext-apps/issues/737):** an independent request about
  keeping WebRTC sessions alive for server-rendered CAD in Apps.
- **[Pi Roam](research/pi-roam.md):** a shared workspace for people and agents. It is built on live connections, ordered
  changes and presence, while its agent reads documents only when asked. That shows one way for an agent to take part, not
  the only one.
- **[Review of PR #43](https://github.com/modelcontextprotocol/transports-wg/pull/43#discussion_r3431589556):**
  Peter Alexander noted that live media has unclear model integration and may warrant its own working group. We agree
  that model integration is the hard part, and have made it a part of its own.

## Questions for the group

[discussion.md](discussion.md) has the options, the case for and against each, what we know and what we recommend.

**About the shape of the work**

- [Question 9](discussion.md#9-should-mcp-define-a-common-way-to-hand-over-control): should MCP define a common way to hand over control between people and agents?
- [Question 10](discussion.md#10-how-should-a-host-relate-media-state-and-actions-in-time): how should a host relate media, state and actions in time?
- [Question 11](discussion.md#11-which-interactions-beyond-media-deserve-a-shared-profile): which interactions, beyond media, deserve a shared profile?
- [Question 7](discussion.md#7-where-does-this-work-belong): where does this work belong?

**About the mechanism**

- [Question 1](discussion.md#1-how-should-a-model-follow-the-current-state): how should a model follow the current state?
- [Question 2](discussion.md#2-webrtc-only-or-websocket-too): WebRTC only, or WebSocket too?
- [Question 3](discussion.md#3-do-we-need-new-methods-or-only-an-agreed-address): do we need new methods, or only an agreed address?
- [Question 4](discussion.md#4-how-does-a-host-find-a-source): how does a host find a source?
- [Question 5](discussion.md#5-should-the-model-act-through-tools-or-over-the-connection): should the model act through tools or over the connection?
- [Question 6](discussion.md#6-should-the-first-version-include-the-users-microphone-and-camera): should the first version include the user's microphone and camera?
- [Question 8](discussion.md#8-how-should-private-moments-be-handled): how should private moments be handled?

## Next steps

1. Discuss the problem and the three parts with the group. We do not think every design question needs an answer first.
2. Choose two or three experiments together, and find a second host or server to take part.
3. Bring in people who work on Apps, Events and live models.
4. Specify the lifecycle first, then add profiles as experiments support them.
