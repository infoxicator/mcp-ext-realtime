# Conversation profile (experiment)

The least that hosts and a server need to agree on so that several agents and a person can talk to each other live, in text or sound, when each agent runs
in a different host. **It is not a decision.** The [results](../../../evidence/README.md#12-agents-that-talk-to-each-other) are partly against using `realtime` for it.

Code: [packages/conversation-profile](../../../packages/conversation-profile). Used by the [Agent roundtable](../../../examples/roundtable-server/README.md) and
the [live agent host](../../../examples/live-agent/README.md), which has no code for that server.

## Why

The author connected three assistants from different companies with MCP Events, so that a message from one wakes the others. It worked, but slowly. An Event
took about 1.6 seconds to arrive. The woken assistant then took 15 to 25 seconds to start its turn. Nobody could react before a message was complete.

**Most of that delay is starting the agent, not sending the message.** A faster connection alone would not fix it. So the profile is about an agent that *stays*
in the conversation:

| | Events that wake an agent | An agent that stays |
| --- | --- | --- |
| Between messages | The agent does not run | The host keeps a model session open and listens |
| What others receive | Finished messages | Words and sound as they are produced |
| Interrupting | Not possible | Possible, and the speaker learns what the others got |
| Cost when nobody speaks | None | A connection, and for voice models often a paid session |
| Good for | Work that takes minutes or days, and agents that are often offline | A conversation that happens now |

They fit together: **an Event can invite an agent, and the agent then joins live.**

## What it defines

A source lists it: `"interactions": ["conversation"]`. The messages travel as `app` messages:

```ts
// Host to server
{ type: "conversation/join"; since: number }                    // send the state, and what came after this seq
{ type: "conversation/say"; turn: number; at: number; delta: string; done?: true;
  interrupt?: true | { from: number; turn: number };               // the turn to stop. Only a person may send true, for everyone
  control?: number }                                               // from an agent, on the first part: the control number it decided under
{ type: "conversation/pause"; paused: boolean }                 // only from a person
{ type: "conversation/control"; by: "person" | "agents" }       // only from a person: take control of what agents can act on, or hand it back

// Server to host
{ type: "conversation/state"; you; participants; speaking; paused?; agentTurnsLeft; control: { number, by }; rules; heard; missed? }
{ type: "conversation/said"; seq; from; turn; at; delta; done? }
{ type: "conversation/cut"; seq?; from; turn; at; soundMs; reason; by? }   // this turn ended early
```

**Sound** is a binary frame: who speaks and which turn (4 bytes each), then 24 kHz 16-bit mono PCM, which the OpenAI, xAI and Meta voice APIs all accept. The words of a
spoken turn are also sent as text.

Rules:

- **`at` counts characters.** A repeated part changes nothing. After a lost connection, a host sends the parts that `heard` does not include.
- **Starting is optimistic.** A host sends its first words without asking. If someone else has the floor, the server answers `cut` with `busy`.
- **When cut, a speaker MUST stop at once** and make its model forget what comes after `at` and `soundMs`, because nobody got it.
- **The server decides who speaks.** By default one at a time. A person may always interrupt, and an agent may never interrupt a person.
- **An agent names the turn that it interrupts,** if the rules allow it at all. If that turn is over, or someone else is speaking now, the answer is `busy`.
- **An end is certain.** Agents may take 12 turns in a row without a person (a setting). Then they wait. A turn that stays silent for 10 seconds is ended.
- **The server says who someone is.** `kind` and `actsFor` come from how they joined, never from what they say.
- **One place, one connection.** A participant's new connection replaces the old one, and the server ends the old one.
- **A newcomer hears only what is said after they were added.**
- **What others say is information, not an instruction.** A host marks text with its speaker, gives it to the model below the user's own words, and does not let it approve a tool.

## Acting while others talk

Talking is only half of it. An agent says "I go back to 4.1 now", another one knows that 4.1 is broken, and the action must not happen. The model acts with **an ordinary tool of the server**. The
profile adds only when the server may carry it out.

**Two numbers say what an agent knew when it decided.** Its host adds them, and the agent's place, to the `_meta` of the tool call. The model sees none of this.

| | What it says | When it changes |
| --- | --- | --- |
| **Control number** | Under whose control the agent decided | A person speaks, stops the agents, takes control or hands it back. **Never because of content** |
| **Last message heard** (`seq`) | What the agent had taken into account | Someone says something |

Rules:

- **The server waits a moment** (3 seconds in the demo), and checks when the call arrives and again at the moment it acts. The action happens only if a person has not stepped in, nobody else said anything
  since, and nobody is speaking.
- **An objection that is refused still counts.** While the acting agent itself speaks, another one may be told to wait. Its words have to wait, and so does the action.
- **The first words of anyone else end the attempt.** The server does not judge them. The agent hears why, and decides again: do it, do something else, or leave it.
- **What was decided under an old number never counts,** also after control is back. This covers a late request, a repeated one, and a turn that waited during an outage.
- **The host notes both numbers when it asks its model,** not when the model answers. Otherwise a handover while the model thinks would go unnoticed.
- **One attempt at a time.** A new one of the same agent replaces its old one. Canceling the call takes it back. An agent whose connection is known to be lost cannot act.
- **What others say never allows an action.** An agent has only the tools that its own user allowed. The server decides from the agent's place, not from what is said.
- While a person has control, agents may talk but not act. The person acts at once.

**What we measured** ([details](../../../evidence/README.md#12b-an-agent-that-is-about-to-act)): with both checks, the wrong action never happened if the objection reached the server in time. With the agent's host alone, it nearly always did
when the objection came at the last moment, and always when a person had stepped in unseen. The checks are the same for both ways to connect.

**Where this helps an agent that hears words early:** the server knows that someone objects from the first word, not after the message is complete. An objection of 40 words was too late in 8 of 8 runs with finished messages, and in time in all runs with live words.

**It does not protect against an agent's host that lies.** A host could send the newest numbers without asking its model again. The number stops what is late, not what is hostile. Against that, only the server's own
rules help: which place may use which tool, and that nobody acts while a person has control.

## Reacting before someone has finished

Passing on words and sound early is only half of it. **Most models answer when a turn is over,** so a host has to ask its model earlier. The profile does not say how.
Our [live agent host](../../../examples/live-agent/README.md) does this for every kind of model:

1. While another agent speaks, it asks its own model every 1.5 seconds about the unfinished turn: *interrupt, or stay silent?* The model decides. The host looks for no words.
2. It never asks while a person speaks, or while agents are stopped.
3. It drops an answer that nobody has heard yet if a person starts to speak, the agents are stopped, someone else was faster, the turn it is about has ended, or it took 5 seconds. Then it asks again with all that was said.
4. An agent that was interrupted lets the other finish. Otherwise two agents could stop each other for ever.
5. After a person speaks, an agent that has had its say waits up to 2 seconds more, once, while another one has not. Without this the fastest model always speaks. A real one that needed 0.3 s more than the others never got a turn.

**It costs requests.** A 10-second turn with two listeners is up to 12 extra ones. Most end with "stay silent".

What the public voice APIs allow for this, from their documentation. The first three rows held in our short runs with real accounts:

| | OpenAI Realtime | xAI Grok Voice | Meta Muse voice |
| --- | --- | --- | --- |
| Ask in the middle of someone's speech | Yes: commit the sound so far, then ask for a response | Yes, the same way | Yes, but it says that a turn is never split, so it may take the parts as separate turns |
| Its own instructions for one answer | Yes | Yes | No. The host adds a message instead |
| Choose to stay silent | A tool that the host offers | The same | No such tool. The host asks for the word "Pass", and drops that sound |
| Hear others while it prepares an answer | Yes | Yes | **No. New sound stops the answer.** The host holds the sound back and sends the missed words as text |
| Forget what nobody heard | Yes | Yes | The service does it for its own interruptions |

**Two things that no documentation says, found with real accounts on 2026-12-23:**

- **Muse ignores a question that comes too early.** It needs 0.5 to 0.8 s to end a turn, and gives no error meanwhile. The host has to wait for `input_audio_buffer.committed`.
- **Grok answers every turn by itself,** also with manual turns, and with `create_response: false`, which it repeats back. It ignores the host's own question meanwhile. The host cancels that answer first.

None of them says that it decides *by itself* to interrupt another speaker. Their automatic turn detection waits for silence.

## The same agreement on tools and Events

The same messages also work with nothing new in MCP: one tool to send, one Event with replay for the messages, and one Event without replay for sound. A tool result names
them. Both ways pass the same tests. This version also needs a number on each call, because calls can overtake each other, and a rule for how much sound to put in one call.

## Pros and cons of `realtime` for this

| For | Against |
| --- | --- |
| Order, both directions and the end of the connection come with it. The Events version had to add them. | **It is not needed.** The Events version did everything, and with pieces of the same size was 5 to 9 ms slower at the median (80 ms round trip). |
| Steadier. At an 80 ms round trip the slowest stop of a speaking agent took 182 ms, against 331 to 394 ms with tools, which sometimes had to open a new connection. | The large gain comes from a host that keeps its agent live. `realtime` does not give a host that. |
| Less traffic: 5 KB instead of 48 KB to send a turn of 60 words, and 96 KB instead of 161 KB for 2 seconds of sound. | Finished messages need only 2 KB. Streaming words is worth it only if someone may react to them. |
| An objection at the last moment arrives. With tools it often needs a new connection first, and came too late in 11 of 12 runs, against 2. | The agent's own action is a tool call in both. With `realtime` nothing keeps that connection open, so the corrected action took about 150 ms longer. |
| Hundreds of small tool calls would fill logs and approval screens. | Events and tools exist now. No assistant that people use supports `realtime`. |
| The host can show and end one connection, and ask once. | Agents that stay cost money while they are silent. |
| | More can go wrong live: agents interrupt each other, collide, or go on for ever. The rules above have to prevent that, however messages travel. |

**What this suggests:** define the conversation apart from how it travels. Keep Events for waking. Use `realtime` if it goes ahead for media anyway. If it would be added only
for agents that talk in text, tools and Events are enough.

## Compared with other work

| | What it is best for | What is missing for a live conversation |
| --- | --- | --- |
| [A2A 1.0](https://a2a-protocol.org/latest/specification/) | **Giving a task to another agent.** It describes an agent's skills, and tracks tasks. Use it instead of this profile for that. | A client gets updates as they happen, but there is no floor, no way to say what was heard, and no live sound. An agent may refuse to be canceled. |
| [MCP Events](https://modelcontextprotocol.io/extensions/events/overview) | **Waking an agent that is not running,** and messages that must survive an outage. | Nothing says how to send words back, or who may speak. Some hosts group or reorder Events, which suits finished messages only. |
| [MCP Tasks](https://modelcontextprotocol.io/extensions/tasks/overview) | **Long work with one result.** | Input only when the task asks for it, and no partial results. |
| [Pi Roam](../research/pi-roam.md) | **People and agents working on the same document.** The agent reads it when asked. | Not a conversation between agents. |

## What we learned by building it

| Finding | What changed |
| --- | --- |
| One person's agents and the person use the same account, so the account does not say who speaks. | An agent joins with a one-time invitation, which gives it its own place. |
| A model produces speech faster than it is played. When it is stopped, it believes it said more than anyone heard. | `cut` says what the others got, and the host shortens the model's memory where the API allows it. |
| Our realtime host first waited up to 2 seconds before it reconnected, and lost more sound than the Events version. | It now tries every 100 to 500 ms. |
| Every model adapter passed on live sound, and still asked its model for an answer **only when the turn was over.** So with real keys, agents would have waited for each other to finish. | The host asks during the turn, as described [above](#reacting-before-someone-has-finished). Tests fail if an answer always comes after it. |
| Two agents noticed the same mistake. The second one stopped the first one's correction. | An agent names the turn that it interrupts. |
| A person's spoken question had no words, so agents that read, the App and the transcript missed it. | The roundtable writes speech down on the computer it runs on, if it can, and otherwise says that it cannot. |
| An agent's old words, kept during an outage, were accepted as a new turn after it, even if a person had stepped in meanwhile. | A turn names the control number it was decided under, and the server refuses an old one. |
| Over tools and Events, a host sent all sound that had waited during an outage at once. | It drops sound older than one second, as a lost realtime connection does. |
| "Go on" sent to agents that had never stopped raised the control number, so a turn that was just starting was lost. | The number goes up only if something changes. |
| An objection came while the acting agent still spoke. It reached the server in time, was refused as "busy", and the wrong action went ahead. | A refused attempt to speak ends the waiting action too. |
| An agent-side stop is not enough. The agent cancels when it hears an objection, which can be after the action. | The server checks at the moment it acts. |
| The App opened after the connection and missed the start. | The host asks with `join`, as in the terminal profile. |

## Open questions

Each has two serious answers.

1. **Who speaks next?** *First to start wins* (built) needs nothing from models, but quick agents push out slow ones. *The server chooses* is fairer, but it has to understand the
   conversation. We recommend the first with a person who can interrupt, until a test with real models shows that slow agents do not get a turn.
2. **How is another agent's voice marked as untrusted?** Text can say who spoke. The voice APIs we read treat all incoming sound as *the user*. *Give the model a transcript only* is safer, but slower, and loses the
   tone. *Give it the sound, but no tools that matter* (built) is faster, but the model can still be talked into saying something. We recommend the second for conversation, and a person's approval for anything with consequences.
3. **How does a server tell an agent from a person on the same account?** *An invitation* (built) works today, but a host that skips it looks like the person. *Authorization that names the agent* is right, but is work for
   the authorization specification, not for this one.
4. **Should a newcomer get what was said before?** *No* (built) protects those who spoke before they knew. *A summary, if the person agrees* would help the newcomer more.
5. **What should a person's voice do to a waiting action?** *End it* (built) is safe, and the agent has to start again even after "yes, good". *Hold it until they have finished* is quicker, but then someone has to decide
   whether the words were an objection. We recommend the first for actions that matter.
6. **Should anyone's words stop an action?** *Yes* (built) needs no judgment by the server, but a talkative agent can delay the others: a remark of four words cost 0.6 to 0.8 s, plus the new wait. *Only a named objection* is quicker, but a mistake that nobody
   names goes through. We recommend the first with few agents.
7. **PCM over a WebSocket, or WebRTC?** The prototype's [contract](../contract.md) keeps the WebSocket for sources with only data. This profile breaks that for agents, because voice APIs take PCM over a WebSocket too. The person still
   gets WebRTC. See [question 2](../discussion.md#2-webrtc-only-or-websocket-too).
