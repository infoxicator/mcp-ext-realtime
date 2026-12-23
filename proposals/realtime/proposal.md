# Realtime for MCP

- **Status:** Draft for discussion. Not a SEP.
- **Author:** Ruben Casas ([@infoxicator](https://github.com/infoxicator))
- **Related:** [Tool Streaming Brief (PR #43)](https://github.com/modelcontextprotocol/transports-wg/pull/43), [Events (SEP-3415)](https://modelcontextprotocol.io/seps/3415-events-extension), [Sessionless MCP (SEP-2567)](https://modelcontextprotocol.io/seps/2567-sessionless-mcp), [Pluggable Transports (SEP-2598)](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2598)
- **Prototype:** [mcp-realtime-channels-poc](https://github.com/infoxicator/mcp-realtime-channels-poc)
- **More:** [questions for the group](discussion.md), [evidence](../../evidence/README.md), [how and why this changed](decisions.md), [prototype contract](contract.md)

## Summary

> Should MCP define how people, apps and models take part in a live interaction, and let each interaction
> use the delivery that suits it?

MCP lets a model ask a question, start work, or learn that something happened. It has no agreed way to
**take part in something while it is happening**: a browser or terminal that a person is also using, a conversation, a camera.
Servers can build these today, but each one works only with hosts written for it.

We suggest exploring an optional extension, `realtime`, with two parts kept apart:

- **What the interaction means:** what the source is, who may follow it, who has control, how it pauses and ends, and what
  happens after a gap.
- **How it travels (a binding):** existing tools and Events where they fit, or a WebSocket or WebRTC connection where they do not.

**The question is broad. The [first specification](#a-small-first-specification) should be small.** Most of this page is a candidate design
or an open experiment, and [the status table](#what-exists-today) says which. We ask the group to discuss the problem, help choose experiments, and
say where the work belongs. We are not asking for space in the March 2027 release.

## Two requirements

### 1. Take over the exact browser the agent is using

> Let me take over the exact browser the agent is operating, inspect its current state, interact with it freely, and
> hand it back at any moment.

Signing in is one example. Others are choosing a seat, correcting a form, or stopping a mistake. MCP already has features for parts of this, and they
should be used where they fit:

| Approach | Good at | Leaves open |
| --- | --- | --- |
| [URL elicitation](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation#url-mode-elicitation-requests) | **Secrets and third-party access.** The host opens an address and must not be able to inspect the page or what is typed. | It gives the *server* a credential. It does not sign in the browser the agent is using. The server asks, in reply to a request, and the host is not told the outcome. |
| URL elicitation to a page that shows the agent's own browser. **Not tested** | The person gets the exact browser, and the host sees nothing. | The host cannot show who has control or stop its model by an agreed signal. The person cannot start it directly. Needs a web page. |
| [Tasks](https://modelcontextprotocol.io/extensions/tasks/overview) | **Long work that stops to ask for input,** and survives a lost connection. | The server chooses when to ask. Cancelling is a request that the server [may not honor](https://modelcontextprotocol.io/seps/2663-tasks-extension#task-cancellation), so it does not stop the agent at once. Carries no picture or input. |
| [MCP App](https://modelcontextprotocol.io/extensions/apps/overview) with its own connection | Seeing and controlling it, today, as fast as or faster than our prototype. | Needs a host that shows Apps. No agreed way to give its stream to a model or manage it. |
| `realtime`, as proposed | Watching, control and handover that any host could offer. | A new agreement. The host passes on what the person types and sees, so it is trusted with it. |

If the need is only "sign in to this service for me", URL elicitation may be enough. The case for something new is taking over *this* browser, at a moment the
person chooses.

### 2. Realtime with no iframe and no App

The host follows a source on the model's behalf. The model observes, reacts and acts with ordinary tools, and no UI has to exist. An App is optional, and
could show the same source to a person.

1. The host opens or subscribes to the source, within what the user allowed in advance.
2. It keeps what is recent, and decides what the model gets and when to start or interrupt a turn.
3. The model acts through tools. Results say whether the action took effect.

With no person watching, consent, a deadline, limits on cost and rules for which tools may run have to be set beforehand.

**This does not always need a new connection.** Resources and Events already do it for current state and for things that happen. What is missing is an agreement for
continuous or ordered sources, and for control.

**What about Apps?** Our earlier drafts were too negative. An App from an unfamiliar server works in any host that supports Apps. The host
[builds its network policy and may restrict it further](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx), and can
tear the view down, which ends its connections. What nobody has agreed is how a host follows, pauses or passes to a model **one stream** inside an App. An App can send the
model content, which the host may hold until the next user message.

## The gap

Two questions matter: can today's features do it, and can a host do it with **a server it has never seen**?

| Need | Best option today | Can it be done? | With an unfamiliar server? |
| --- | --- | --- | --- |
| Model acts, or reads the current state | Tools, resources | Yes | **Yes** |
| Model learns that something happened | Events | Yes | **Yes** |
| Model looks at a picture now and then | Subscribed picture resource | Yes | **Yes** |
| Person signs in to a service for the server | URL elicitation | Yes | **Yes** |
| Person sees and controls something live | App with its own connection | Yes, as fast or faster | **Yes, with Apps.** Not without, and the model does not share the stream |
| Person takes over the agent's browser, with no App | URL elicitation to a page that shows it | **Not tested** | **No.** Nothing says who has control, or stops the model |
| Model watches or listens continuously | Video or audio pieces from a tool | Yes, on good networks | **No.** Nothing says which tool is a live source, or how to read it |
| User speaks to a server | Audio chunks to a tool, with Events for a reply | Yes, at similar speed | **No.** Nothing says which tool wants the microphone, in what format, or to ask first |
| Person and agent share a terminal, with no App | Tools to type, Events for output | Yes, with similar delay and more traffic | **No.** Nothing says which tool types, or what the output looks like |
| Model follows a drawing, gestures or raw measurements | Tools, Events or resources | **Not tested** | **Not tested** |

The gap is mostly a missing **agreement**, not a missing ability. In our tests several designs worked once they had one.
**Speed is not the case for this extension.** Today's features were often as fast on a good network. WebRTC gave sharper and steadier video on poor ones.

## Candidate design

### Meaning, separate from delivery

An earlier draft assumed that live traffic always needs a connection outside MCP. The terminal experiment showed otherwise.

| | On tools and Events | On a WebSocket or WebRTC |
| --- | --- | --- |
| Follow | A push subscription | Open a connection |
| Input from a person | Numbered tool calls | Frames |
| Order | Per subscription, for [push and poll only](https://modelcontextprotocol.io/seps/3415-events-extension#ordering-and-delivery-guarantees). Webhooks are best effort | Per WebSocket, or per ordered WebRTC data channel. Not between media and data |
| Catch up after a gap | Replay, [if the event type offers it](https://modelcontextprotocol.io/extensions/events/overview#cursors-and-delivery-guarantees) | Only what the agreement adds |
| Slow receiver | [No flow control in the protocol](https://modelcontextprotocol.io/seps/3415-events-extension#cursors-replay-and-reliability). The agreement adds it | Partly built in. Our terminal had to add it too |
| Audio and video | [Out of scope for Events](https://modelcontextprotocol.io/seps/3415-events-extension#choice-of-delivery-modes) | WebRTC, or WebSocket for audio |

A binding on tools and Events needs no second network endpoint, which is a real advantage. It also has real limits: Events are designed for "human and automation scale".
[Question 12](discussion.md#12-does-every-live-interaction-need-its-own-connection) compares them beyond typical delay.

**Profiles** say the least that strangers must agree on for one kind of source. We built two, for a [terminal](profiles/terminal.md) and a [conversation](profiles/conversation.md) between agents and people. Media, and remote display and input, are
candidates. Merging documents, presence and roles stay with applications.

### Three things with different lifetimes

| | What it is | Example of what should not end it |
| --- | --- | --- |
| **Source** | The browser, terminal or camera | Nobody watching |
| **Interaction** | This person and this agent working together, and who has control | A lost connection, or a renewed token |
| **Connection** | One socket, or one Events subscription | |

The prototype names sources and connections, but not interactions. Before inventing anything we would try the ordinary answer: a tool returns
[an explicit handle](https://modelcontextprotocol.io/specification/2026-07-28/server/tools#stateful-tools), and later calls name it. A handle is a name, not a permission, and the server checks access on
every call ([question 13](discussion.md#13-what-should-survive-a-lost-connection)).

### Control that a late command cannot bypass

Announcing "the person has control" is not enough:

```mermaid
sequenceDiagram
    actor Person
    participant Host
    participant Server
    Note over Server: The agent has control, generation 7
    Host-)Server: Agent's click, generation 7 (delayed)
    Person->>Host: Take over
    Host->>Server: Take control
    Server-->>Host: Person has control, generation 8
    Person->>Host: Clicks and types
    Host-)Server: The person's input
    Person->>Host: Hand back
    Host->>Server: Return control
    Server-->>Host: Agent has control, generation 9
    Note over Server: The late click arrives
    Server-->>Host: Refused. It belongs to generation 7
```

The candidate is a **control generation**: a number that the server changes at every handover and checks immediately before it carries out an action. It is separate from a revision
of the page or document, because control can change twice while the page stays the same. It cannot undo an action that has already run.

The prototype checks who has control when a command runs, so it refuses this click while the person has control. After the handback it would run it.
**Generations are not built for the browser or the terminal.** The conversation profile has one, and in our test it refused every such action ([question 9](discussion.md#9-should-mcp-define-a-common-way-to-hand-over-control)).

### Recovery depends on the data

| After a gap | Suits |
| --- | --- |
| Continue from a known position | Terminal output, edits |
| Deliver what was missed | Alerts |
| Replace with the current state | A dashboard, the open page |
| Drop it | Live speech, pointer movement |
| Check again before running | Commands typed while offline |

No transport can choose for us, so a profile should. In our terminal test, tools kept all ten keys typed while offline and `realtime` lost all ten. Neither is right by default: an old command can be
harmful at a new prompt.

### Who receives, and who acts

- **Tools for anything with consequences.** They have a schema, approval and a result. Early versions of the prototype acted over the connection, and the model was told that
  edits had worked when they had not. Light actions, such as an agent's pointer, are [still open](discussion.md#5-should-the-model-act-through-tools-or-over-the-connection).
- **One account can hold several participants:** a person, their agent, an App, a second host. Authorization names the account, not which of them acted
  ([question 14](discussion.md#14-how-does-a-server-know-who-is-acting)).
- **The model can be informed, woken or continuous.** Informed means that it sees the latest state when it next runs. Woken means that something starts a turn. Continuous means that a live model perceives as it
  responds, and is the least tested.
- **Waking and staying fit together.** When assistants woke each other with Events, each needed 15 to 25 seconds to start. In our [agent conversation](../../evidence/README.md#12-agents-that-talk-to-each-other),
  an Event can invite an agent, which then stays. What removes the wait is a host that keeps its agent live, not a faster connection, and no protocol can give a host that.
- **A continuous source does not need a continuous model.** A host or a server could keep recent history, and give an ordinary model the part it needs
  ([question 15](discussion.md#15-how-can-a-model-that-takes-turns-use-live-sources-from-several-servers)).

## What exists today

| | Status |
| --- | --- |
| `realtime/list`, `open` and `close`, over WebRTC and WebSocket, with access checks and an enforced deadline | **Implemented prototype** ([contract](contract.md)) |
| State for a model by resource or on the connection. Sources opened with no App | **Implemented prototype** |
| Control in the browser and the terminal: person, agent or shared, checked when a command runs | **Implemented prototype.** Two versions, not one definition |
| Terminal on four designs. Rules for sharing it. Poor networks. Unfamiliar servers | **Experiments, with results** ([evidence](../../evidence/README.md)) |
| A conversation between agents in separate hosts, on tools with Events and on a WebSocket, with a control number that refuses late actions | **Experiment, with results** ([12](../../evidence/README.md#12-agents-that-talk-to-each-other), [12b](../../evidence/README.md#12b-an-agent-that-is-about-to-act)). Scripts, and a few short runs with real voice models |
| Interaction handles, control generations in the browser and the terminal, confirmed private handover, participant identity, declared recovery | **Candidate design.** Not built |
| Whether a real live model does better, history kept by the host, several servers at once, drawing, gestures, raw measurements | **Open experiments.** No result here |

Everything comes from one author, so it shows feasibility, not interoperability.

**Results in favour**

- With an agreement, one general host opened video and audio from servers it had never seen, and a command-line host became a full terminal, with no App.
- WebRTC's video was sharper and froze for less time with packet loss or a slow link.
- Explicit handover prevented every wrong command in 36 scripted tasks, and still let the agent act.
- Agents in separate hosts talked, interrupted and recovered live, through a host with no code for the server. Stopping a wrong speaker took at most 167 ms, against 332 ms with tools and Events.
- A terminal key cost 10 bytes on the connection, and one request and 1,370 bytes with tools and Events.

**Results against**

- Tools with Events carried the same terminal, with much the same typical and slowest delay for a key, and kept keys that `realtime` lost.
- Tools with Events also carried the agents' conversation, typically 5 to 9 ms slower. Checks that stopped a wrong action worked the same on both.
- An App with its own connection matched or beat `realtime` for remote control. A plain WebSocket was usually faster than WebRTC, and tools held a spoken conversation.
- At the same picture rate, tools and `realtime` missed the same events. Subscriptions were enough for short text state.
- Events recovered an alert that a live connection lost.
- The handover message could travel through a tool, so it is not a case for a connection.

## A small first specification

If the experiments support it, a first SEP could contain only:

1. **A description of a live source,** and a way to refer to it from a tool result.
2. **Start, pause and end,** with consent, access checks and a deadline.
3. **One profile, with its rules for control and recovery,** on the binding or bindings that proved enough.

It would leave out cross-server features, participant identity, shared time, history, confirmed private handover and every other profile. We would
not fix `realtime/list`, `open` and `close` as the answer until the same interaction has run on two bindings, and someone else has built a host or server from the text alone.
MCP asks for [two independent implementations](https://modelcontextprotocol.io/extensions/overview#creating-extensions) before an extension is stable.

A tool result in the prototype refers to a source like this. Names are not final, and the [contract](contract.md) has the rest:

```json
{
  "content": [{ "type": "text", "text": "The browser is ready." }],
  "_meta": { "io.modelcontextprotocol/realtime": { "sourceId": "browser-1" } }
}
```

A host without the extension ignores the reference and uses the rest of the result, and an ordinary tool or resource gives it the current state.

## What to try next

Each experiment includes the best version we can build with today's features. We will report it if that is enough. Measure whether the task succeeded, wrong actions,
the slowest cases, interruption, recovery, traffic and the cost of staying connected, not only typical delay.

| Experiment | It would weaken the case for `realtime` if |
| --- | --- |
| **1. Take over the agent's browser.** Compare URL elicitation and Tasks, an App with its own connection, and a host-managed version. Include commands in flight, private moments and a lost connection | URL elicitation or an App does it as well, in hosts people use |
| **2. One interaction, two bindings.** The same control and recovery rules on tools and Events, and on a connection | Tools and Events are enough. Then define the meaning only |
| **3. A stranger's implementation.** Someone builds a host or server from the text alone | They need private help, or find that a convention would do |
| **4. A headless agent across several servers,** with history kept by the host or by each server | A history tool on each server answers as well |
| **5. A real live model.** "Did the vibration start before the warning light, and did the sound change?" | Continuous perception does not improve answers |
| **6. Draw, point and talk** while a model responds | A snapshot after each sentence works as well |
| **7. A long voice session** with interruptions and lost connections | People do not notice the difference |

Done: a [command-line host with an unfamiliar terminal](discussion.md#11-which-interactions-beyond-media-deserve-a-shared-profile). It supported the agreement and not a particular binding.
A conversation between agents gave the same answer, with scripts. Real voice models from three companies talked in a few short runs, which say nothing yet about quality or cost.

## Security

- **A pause is not isolation from the host.** Pausing keeps the model from receiving. The host still shows the picture and passes on the keys, so its software could see a password. Secrets that must not pass through the
  host belong in [URL elicitation](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation#url-mode-elicitation-requests).
- Before private activity starts, the host should confirm that the model has stopped receiving and acting. Buffered content must not be sent on, and reconnecting must not end the pause
  ([question 8](discussion.md#8-how-should-private-moments-be-handled)). The prototype has a pause, but no confirmation.
- **Losing a connection is not handing back.** In the prototype, once the last view is gone the browser lets the agent act again within two seconds, and the terminal after 15. The first is probably wrong during a sign-in.
- Access is checked for each source, connection and action. Handles and connection IDs are not credentials. Tickets are single-use, short-lived and not placed in a URL.
- Microphone and camera need separate, explicit consent, and a visible sign while in use.
- **Speech cannot be marked as untrusted.** The voice APIs we read treat all sound as the user, so a host should give a model that hears other agents no tools with consequences.
- WebRTC can reveal network addresses. Hosts should be able to require a relay.
- Media, state and Events are untrusted input. Text on a screen must not authorize a tool call, above all when no person is watching.
- Safety controls of a machine stay on the server. A live view can help supervise, but must not be what keeps it safe.

## Relation to other work

| Work | Relation |
| --- | --- |
| Tool Streaming (PR #43) | We suggest that it covers output from one call, and this covers sources that exist before and after it. **The group has not settled this.** The brief also mentions steering, and handover to live models |
| Events | First choice for things that happen, and a candidate binding for ordered data at modest rates. Its authors leave multimedia and high-throughput streams to [a separate proposal](https://modelcontextprotocol.io/seps/3415-events-extension#choice-of-delivery-modes) |
| Resource subscriptions | First choice for current state |
| Tasks, URL elicitation | First choice for long work, for input it needs, and for secrets |
| [A2A](https://a2a-protocol.org/latest/specification/) | The better choice for giving another agent a task. It has no live media, and no rules for who speaks |
| MCP Apps | Optional. One connection held by the host can also serve an App, which the prototype does. A companion profile could define it |
| Pluggable Transports (SEP-2598) | Carries MCP messages. Audio, video and terminal bytes are not MCP messages |

This does not bring sessions back. No other request depends on the connection. But a live connection is state, and one server instance holds it.

**Prior work:** [SEP-1288, WebSocket Transport](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/1288) (closed, partly because browser WebSockets cannot set an authorization header, which is why we authorize on an MCP
request); [SEP-2433, Transfer Descriptors](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2433) (closed); [SEP-2532, Resource Streaming](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2532) (open,
for finite binary content); [ext-apps #737](https://github.com/modelcontextprotocol/ext-apps/issues/737) (an independent request about WebRTC sessions in Apps); [Pi Roam](research/pi-roam.md) (a shared workspace whose agent
reads on demand); and [a review comment on PR #43](https://github.com/modelcontextprotocol/transports-wg/pull/43#discussion_r3431589556), which says that live media has unclear model integration and may
need its own group.

## Next steps

1. Discuss the problem and the two requirements. The [15 questions](discussion.md) do not all need answers first.
2. Choose two or three experiments, and find a second host or server.
3. Decide [where the work belongs](discussion.md#7-where-does-this-work-belong). It spans several groups.
4. Write a SEP only for what the experiments support.
