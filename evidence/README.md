# What does a live connection add to today's MCP?

The [realtime proposal](../proposals/realtime/proposal.md) says a host needs a live connection for some tasks. This folder
does those tasks with the strongest version we could build from existing MCP features, and with realtime, and measures both.

It is meant to support a discussion, not to settle it. Each task says what we measured, what that suggests, how confident
we are, what it does not show, and which result would change our mind. **One author wrote every option, so please add
your own** ([how](#add-your-own-option)). The questions are in [discussion.md](../proposals/realtime/discussion.md).

## At a glance

| Task | What we found | What it suggests | Confidence |
| --- | --- | --- | --- |
| [1. Watching](#1-watching) | At the same image rate, tools and realtime miss the same things. | Pictures at the rate live models take today do not need a live connection. | High for pictures. Low for what continuous video adds. |
| [2. Shared control](#2-shared-control) | An Event or an App was as fast as realtime. A subscription took one more round trip. | Following state is not a reason for realtime. | High |
| [2b. Live state, no media](#2b-live-state-with-no-app-and-no-media) | 124 ms by subscription, 41 ms by observation, at an 80 ms round trip. | The difference is too small to justify observations by itself. | High for the numbers. Medium for whether they matter. |
| [3. Listening](#3-listening) | 250 ms chunks to a tool: 195 ms. Realtime: about 60 ms. | Text while the user speaks does not need realtime. | High on a good network |
| [4. Alerts](#4-threshold-alert) | Events recovered an alert raised during an outage, 5 of 5. Realtime with the current state, 0 of 5. | Use Events. | High |
| 5 to 8. Poor networks, conversation, remote control | *Being measured.* | | |
| [9. Unknown servers](#9-what-a-host-has-to-be-told) | A host could use an unseen server's microphone or video stream only where a design defines how. For pictures, today's MCP is enough. | The clearest gap is a missing agreement between hosts and servers, not a missing ability. A new method is one way to fill it, not the only one. | High that the agreement is missing. Low on which form is best. |

**Results that count most against realtime:** existing features matched it for state, alerts and pictures. A tool with short
chunks gives text while the user speaks. And two designs with no new MCP method let a host open live audio and
video on a server it had never seen.

## What this says about the discussion questions

**1. How should a model follow live state?** Any of the three works. Speed is not a strong reason to choose, because the most a
subscription cost was one more round trip and one request for each update. What could decide it is not measured here: whether
state must stay in step with media, and what hosts support today.

**2. WebRTC only, or WebSocket too?** *Being measured, with audio and video over a WebSocket as separate options.*

**3. New methods, or only an agreed address?** An address can do more than the question assumes. It is true that a fixed address
cannot negotiate WebRTC, and that a copy of it works for anyone. But if **reading a resource** returns a fresh address that works once, and the
host posts its offer there, both problems go away with no new MCP method. This is how
[WHIP](https://www.rfc-editor.org/rfc/rfc9725.html) (a published standard, for sending) and
[WHEP](https://datatracker.ietf.org/doc/draft-ietf-wish-whep/) (a draft submitted for publication, for receiving) work. It ran in our tests with two servers the host had
never seen. See [the options](#simpler-designs) for what it cannot do.

**6. Should the first version include the microphone?** A tool can already carry it. No existing feature tells a host which tool wants the microphone, in what
format, or that it should ask the user first. That is a reason to define it, and not a reason that
it has to be `realtime/open`.

---

## 1. Watching

A white box, standing in for a truck, appears over street footage at known times for 0.5 to 10 seconds.
Results are scored by reading the pixels each side received. Delays are median / 95th percentile, on localhost. Every rate is in
[results/tables.md](results/tables.md).

| | Missed, visible 0.5 s | Missed, 1 s | Missed, 2 s or more | Delay (visible 2 s) | Wire KB/min |
| --- | --- | --- | --- | --- | --- |
| Snapshot tool, 1 image/s | 50% | 0% | 0% | 444 / 939 ms | 2,353 |
| Realtime video, host samples 1 image/s | 50% | 0% | 0% | 437 / 937 ms | 7,868 |
| Snapshot tool, every 5 s | 90% | 80% | 60% at 2 s, 40% at 3 s, 0% from 5 s | 742 / 1,739 ms | 474 |
| History tool (2 images/s kept by the server), every 5 s | 0% | 0% | 0% | 2,241 / 4,543 ms | 4,053 |
| Event when the server recognises the truck, then one image | 0% | 0% | 0% | 6 / 8 ms | 557 |
| Snapshot tool, 10 images/s | 0% | 0% | 0% | 48 / 98 ms | 23,525 |
| Realtime video, every frame reaches the host | 0% | 0% | 0% | 3 / 4 ms | 7,868 |

**What it suggests.** What a model misses depends on how many images it takes, not on how they arrive. A tool that returns recent
history misses nothing, but is late when polled slowly. Google's Live API takes at most
[one frame a second](https://ai.google.dev/gemini-api/docs/live-api/capabilities), and at that rate polling did equally well with less data.
Realtime used less data above about three images a second.

**Confidence:** high for one image a second. Low for whether a model gains anything from continuous video.

**What it does not show.** No model took part. The Event needs a server that already knows what to look for, so
"tell me when anything odd happens" does not fit it.

| Option | For | Against |
| --- | --- | --- |
| Snapshot tool, polled by the host | Works today. Simple. Costs no model turns if the host does it. | Nothing tells a host that a tool should be polled, or how often. |
| Subscribed picture resource | Works today with a server the host has never seen ([section 9](#9-what-a-host-has-to-be-told)). | One read for each picture. Pictures only. We do not know how many hosts subscribe to resources. |
| History tool | Misses nothing. | Late, or many requests. No agreed cursor or format. |
| Event, then a picture | Fast and nearly free. | The server has to recognise what matters. |
| Realtime | Every frame, in 3 ms. Less data at high rates. A person can watch the same connection. | A media stack in host and server. No shown benefit to a model. |

**What would change this:** a live model that gives better answers from continuous video than from one picture a second of
the same scene. Run the [live model test](#a-real-live-model) with a real key, or a model that takes more frames.

## 2. Shared control

A scripted person signs in, types, opens a dialog for 0.3 s and selects trains in a shared page: 31 changes in about
20 seconds. Pushed states are limited to two a second. This table is with an 80 ms round trip.

| | Works without an App | Delay to the host | View out of date | Requests/min | Wire KB/min |
| --- | --- | --- | --- | --- | --- |
| State tool, every 2 s | yes | 1,022 / 1,949 ms | 60% | 30 | 37 |
| State tool, every 10 s | yes | 4,775 / 9,488 ms | 86% | 6 | 8 |
| Event with the state in it | yes | 161 / 531 ms | 14% | 0 | 27 |
| Event for every change, no limit | yes | 41 / 43 ms | 7% | 0 | 54 |
| Resource subscription, then a read | yes | 216 / 526 ms | 18% | 47 | 72 |
| App with `ui/update-model-context` | **no** | 161 / 531 ms | 14% | 0 | 13 |
| Realtime observations | yes | 154 / 522 ms | 14% | 0 | 16 |

**What it suggests.** An App with `ui/update-model-context`, or an Event with no App, matched realtime. A model that works in
turns gained almost nothing from any push over checking every turn: with 5-second turns, 2.5 to 2.7 s against 2.5 s. Push helps a model that
does not know to check, and any push will do. At two updates a second, every pushed option missed half of the individual states, realtime included.

For **the person's input**, realtime used 49 bytes a key and a tool call 985. Both took about 41 ms. When tool calls overlapped, 15 of 500
arrived out of order and the slowest 5% took about 200 ms. An App's own connection already has the same advantage.

**Confidence:** high. The differences between pushed options are smaller than one round trip.

**What it does not show.** How a live model behaves when state changes in the middle of its answer.

| Option | For | Against |
| --- | --- | --- |
| Event with the state in it | As fast as realtime. No App. | No agreed payload to hand to a model. Marked experimental in the SDK. |
| Resource subscription | Agreed format. No App. | One more round trip and one request for each update. |
| App with `ui/update-model-context` | As fast as realtime. In use today. | Needs a host that shows Apps. |
| Realtime | One connection for state and input, and for video if there is any. | A new message type and a new connection for something MCP can already do. |

**What would change this:** a task where a model does worse with a subscription than with an observation of the same state.

## 2b. Live state with no App and no media

The subscription uses `subscriptions/listen`, the server coalesces, the host reads once for each notification, and drops a read that a newer one
overtook. The state is 548 characters. Delays are medians to the host.

| Server limit | Changes/s | Round trip | Subscription | Observation | Event with state |
| --- | --- | --- | --- | --- | --- |
| 2 updates/s | 0.2 | 80 ms | 283 ms * | 41 ms | 42 ms |
| 2 updates/s | 1 | 80 ms | 124 ms | 41 ms | 42 ms |
| 2 updates/s | 5 | 80 ms | 287 ms | 289 ms | 290 ms |
| 2 updates/s | 20 | 80 ms | 289 ms | 289 ms | 291 ms |
| 2 updates/s | 1 | 200 ms | 304 ms | 101 ms | 102 ms |
| 2 updates/s | 20 | 200 ms | 351 ms | 350 ms | 350 ms |
| None | 5 | 80 ms | 123 ms | not allowed; the bare socket took 41 ms | 42 ms |
| None | 20 | 80 ms | 63 ms | not allowed; the bare socket took 41 ms | 42 ms |

\* Five seconds between reads is longer than Node keeps an idle HTTP connection, so most reads opened a new one. That
costs two more round trips. It is a client setting, not a protocol limit.

**What it suggests.** Observations are hard to justify on this basis alone. No option failed to reach the latest state. At one change a second and 80 ms, a
model that takes in new content every 2 seconds had an outdated view 77% of the time with a subscription and 73% with an
observation. An Event that carries the state was as fast as an observation in every case. Above two changes a second, the
limit on observations hides the difference, and a subscription with no limit is faster.

**The cost of a subscription:** one read for each update, so up to about 120 requests a minute, and about 1,800 bytes for each update against 635 for an
observation and 870 for an Event. The largest median penalty was 600 ms, with a 200 ms round trip and a new connection for each read; 400 ms of
it was reconnecting.

**Confidence:** high for the numbers, which were stable over five runs. Medium for "too small to matter", which is a judgement.

**What it does not show.** Whether state and video on separate paths get out of step in a way that matters, or whether hosts support subscriptions today.
On a poor network, only the first round's fixed delay was tested.

| Option | For | Against |
| --- | --- | --- |
| Subscription | Already in MCP. Any host can read it. Also serves hosts without the extension. | One more round trip, and more data. A second path beside media. |
| Observation | One connection to manage and to stop. The least data. In step with media on the same connection. | A new message type to specify, secure and support. The state is still needed elsewhere for other hosts. |
| Event with state | As fast as an observation. Recovers what was missed. | No agreed payload. Experimental. |

**What would change this:** a live model that acts wrongly on state one round trip older, or a survey showing that few hosts will support subscriptions.

## 3. Listening

About 14 seconds of generated "speech" with 24 words at known times. Every option gets the same Opus packets and the same
recogniser, which needs 40 ms of silence to end a word. On localhost.

| | Delay from the end of a word | Back before the user stopped | Requests/min | Wire KB/min |
| --- | --- | --- | --- | --- |
| Whole recording to a tool | 7,382 / 13,436 ms | 0% | 4 | 245 |
| 1 s chunks to a tool | 532 / 992 ms | 96% | 62 | 304 |
| 500 ms chunks | 334 / 527 ms | 98% | 122 | 364 |
| 250 ms chunks | 195 / 282 ms | 100% | 242 | 483 |
| 100 ms chunks | 102 / 146 ms | 100% | 603 | 838 |
| Realtime, unpaced replies | 57 / 69 ms | 100% | 0 | 361 |
| Realtime, observations | 61 / 307 ms | 99% | 0 | 361 |

**What it suggests.** "Results arrive only after the user stops" is true for one upload and false for chunks. Realtime is about 135 ms faster
than 250 ms chunks. Observations suit transcripts badly: each repeats everything so far (1,906 characters against
131), and the two-a-second limit raised the 95th percentile from 69 to 307 ms.

**Confidence:** high on a good network. Poor networks are in section 6.

**What it does not show.** Real speech, or whether 135 ms matters to a person reading a transcript.

| Option | For | Against |
| --- | --- | --- |
| One upload | Works with any host that can attach audio. | Nothing until the user stops. |
| Short chunks to a tool | Works today between a host and server that agree. Nothing is lost. | No standard says which tool, what format or what order. Up to 600 requests a minute. No defined consent for a microphone. |
| Realtime | The fastest here. One consent and one thing to stop. | A media stack. Sends the most private data in the design. |

**What would change this:** a common convention for sending audio chunks to a tool that hosts actually adopt. That would leave conversation as
the reason for realtime audio.

## 4. Threshold alert

A pump's pressure crosses a limit six times in 26 seconds. The connection is down for four of those seconds, and one alert starts and ends
in that time. Five runs.

| | Missed while connected | Got the alert from the outage | Delay | Messages/min | Wire KB/min |
| --- | --- | --- | --- | --- | --- |
| Events, push | 0 of 25 | 5 of 5 | 3 / 7 ms | 14 | 7 |
| Resource subscription | 0 of 25 | **0 of 5** | 5 / 11 ms | 25 | 34 |
| Realtime, alert state | 0 of 25 | **0 of 5** | 1 / 3 ms | 25 | 12 |
| Realtime, state that repeats recent alerts | 0 of 25 | 5 of 5 | 1 / 3 ms | 25 | 13 |
| State tool, every 5 s | 16 of 25 | 0 of 5 | 691 / 2,200 ms | 12 | 12 |
| Alert log tool, every 5 s | 0 of 25 | 5 of 5 | 2,102 / 4,291 ms | 12 | 12 |

**What it suggests.** Use Events. Realtime recovers the lost alert only by repeating recent ones in its state, which rebuilds part of Events with 3.6 times the
text. The 2 ms difference means nothing.

**Confidence:** high.

**What it does not show.** After an outage, Events took up to 3.6 s to deliver a new alert because the SDK waits before it reconnects. Our other clients
retry every 0.5 s, so do not compare those delays.

| Option | For | Against |
| --- | --- | --- |
| Events | Made for this. Recovers what was missed. | Experimental in the SDK. |
| Subscription, or realtime state | Already there if the source is being followed for another reason. | Loses an alert that starts and ends while disconnected. |

**What would change this:** nothing we can think of for alerts alone.

## 5 to 8. Poor networks, conversation and remote control

*Being measured.* The code is in [src/netlab](src/netlab).

## 9. What a host has to be told

Two parts: what each version in this folder needed the host to know, and a test of whether a host could work it out for itself.

### What each version needed

| Version | What the host had to be told that no MCP feature expresses |
| --- | --- |
| Snapshot tool, polled | That this tool is a camera. That it may be called without asking the model. How often. When to stop. |
| History tool | The same, and that `after` is a cursor and where the next one is in the result. |
| Video from a tool | All of that, and: the codec, that numbered frames can be asked for before they exist, how many at once, which versions there are, where the keyframes are, and how to go back to live. |
| Audio chunks to a tool | That this tool wants the microphone. The codec, sample rate and packing. How to number chunks, whether they may overlap or repeat, how to say that the user has finished, and which part of the result is new text. |
| Conversation over tools or Events | All of the above in both directions, and: how to order the reply, that it should be played, and that "stopped" means throw away what is waiting. |
| Event with state | That the payload is for the model, and that a newer one replaces it. |
| Subscribed text or picture resource | **Nothing.** The media type and the subscription say it all. |
| App with its own connection | Nothing about the stream, because the App brings its own code. But the host cannot see, pause, record or stop it, and it needs a UI. |
| Realtime | What the extension defines: list, open, kind and direction of media. How to use the video is still up to the host. **Not covered:** the `app` messages. A transcript sent that way needs a server-specific host, as before. |

### Can a host work it out?

One generic host, with no name, address or format from any server, tried two servers for each design. The servers were written to differ, as two authors'
would. It may use only what the server advertises and what the design defines. Run it with `pnpm evidence:discovery`.

| Design | Adds to MCP | Live pictures | Continuous video | Microphone | What happened |
| --- | --- | --- | --- | --- | --- |
| Tools only | nothing | 1 of 2, by guessing | 0 of 2 | 0 of 2 | It called read-only tools with no input and found a picture. The other camera needed a dock name. Several tools take a string, and nothing says which one means audio. |
| Subscribed picture resource | nothing | **2 of 2** | not possible | not possible | The media type and a subscription were enough. |
| `realtime/list` and `realtime/open` | an extension with three methods | 2 of 2 | **2 of 2** | **2 of 2** | |
| Tool with agreed fields for the offer and answer | one `_meta` field, agreed input and output | 2 of 2 | **2 of 2** | **2 of 2** | A host that does not know the fields shows these tools to the model. |
| Fixed live address on a resource (WebSocket) | one `_meta` field, an agreed frame format | 2 of 2 | **2 of 2** | **2 of 2** | A stranger with a copy of the address, and no MCP access, got the video too. |
| Fresh address from reading a resource (WHIP/WHEP) | one `_meta` field | 2 of 2 | **2 of 2** | **2 of 2** | The address worked once. A second use got HTTP 404. |

**What it suggests.** The gap for audio and continuous video is a missing agreement, more than a missing ability. Any of the last four fills it. For pictures
there is no gap, which makes a subscribed picture the honest baseline for "the model watches a camera".

**Confidence:** high that nothing in MCP says these things today. Low on which design is best, because we wrote both the servers and the host.

**What it does not show.** A model given the tool descriptions might guess more than our host did, and might guess wrong. We tested whether a host *could* find the
source, and not consent, relays, expiry or several instances.

### Simpler designs

| Option | For | Against |
| --- | --- | --- |
| `realtime/open` | One place for consent, access and a deadline. The model never sees it. Video, audio both ways and messages on one connection. | Three new methods for each SDK and host to support. |
| Tool with agreed fields | No new method. Uses the approval and authorization that tools have. | In effect a method with another name. Old hosts offer it to the model. Hiding it needs something like the Apps extension's `visibility`. |
| Fixed address | The least to add. Fine on a local, trusted network. | The address is the credential. No per-person access, deadline or way to end it. |
| Fresh address from a resource | No new method. The read is authorized by MCP. Works with existing WHIP and WHEP servers and libraries. Listing, naming and subscriptions come from resources. | Reading now creates something, which reads normally do not, and caches must not keep it. WHIP and WHEP each carry media one way, so a conversation needs two connections, and neither defines a channel for a person's input or messages. A deadline still has to be defined. |

**The simplest thing that would work** may be one `_meta` field on a resource, with the kind and direction of its media, and a fresh address in the result of reading it.
That covers cameras, screens and transcription. It does not cover well a shared browser with input, or a conversation on one connection. If those are the main
cases, `realtime/open` earns its place. If cameras and transcription are, it may not.

**What would change this:** someone building the resource design for a shared browser and finding that it is no harder.

---

## What the first round contradicted in the proposal

These rows are from an earlier version of the proposal, which has since been corrected.

| Row | What we found |
| --- | --- |
| Model watches or listens: "It misses what happens between snapshots" | False for a tool that returns history. At equal image rates realtime misses the same. "Has no audio" was not tested. |
| Server listens to the user: "Results arrive only after the user stops" | False for short chunks. |
| Model follows live state with no App: subscription is enough "for slow changes" | It is enough for fast ones too. Events also belong in this row. |
| Events: "older ones should be dropped", so Events do not fit live state | An Event with the latest state worked as well as an observation. The server coalesced, so there was nothing to drop. |
| "When to use something simpler": a person and a model act on the same thing | This is not enough by itself. Without media, Events or a subscription do the same. |
| "When to use something simpler": state that changes faster than a model can usefully ask, with no UI | Same. This condition should go. |

"Host controls what an App streams" was not tested. It is about control, not performance.

## How it works

- Each task starts one server with existing features and one with realtime, sharing the same state in one process. Events, subscriptions and Apps use the
  real SDK classes. The App and its host are joined in memory, not through an iframe.
- Every connection goes through its own proxy ([net.ts](src/lib/net.ts)), which counts bytes and requests, adds delay and cuts the link. With
  delay, a new connection waits two more round trips, as TCP and TLS 1.3 would.
- All realtime calls are in [realtime-adapter.ts](src/realtime-adapter.ts).
- Where the result depends on how often a model asks, we show a range of rates, with ten readers spread over the interval.
- "Delay to the model" is computed from what the host held at the start of each turn. No model runs in these tests.
- Tasks run one at a time, with 3 to 5 repeats, each with a different schedule.

### Protocol limits and limits of this code

| From the protocol or the contract | From this implementation |
| --- | --- |
| A subscription needs a read, so one more round trip | New connections after 4 s idle, from Node's HTTP client |
| Observations hold only the latest state, at about two a second | About 1 KB of HTTP headers and JSON for each call |
| A chunk cannot arrive before it has been spoken | The wait before the SDK's Events client reconnects |
| A tool call's result comes only after a request | Millisecond differences on localhost |

## Add your own option

- **Tasks 1 to 4:** add it to the list of options in [src/tasks](src/tasks), beside the others, so that it shares the same source and clock.
- **Tasks 5 to 8:** give it a name in the task's `arms` in [src/netlab](src/netlab), and handle that name in `serve` (server container) and `host` (host container).
  Then `pnpm evidence:network listening --arm my-option --save-as mine` runs it alone.
- **Task 9:** add two servers and one host to `designs` in [discovery.ts](src/discovery.ts).

To test your own server, start with the row it should improve, and send us the numbers even if they are bad for realtime.

## Run it

Needs Node 20 or later, pnpm, and `ffmpeg` with `libvpx`. No keys, and nothing leaves the machine.

```sh
pnpm install
pnpm --filter @mcp-realtime/ext-realtime build
pnpm evidence                       # everything, about 17 minutes
pnpm evidence live-state            # one task: watching, shared-control, live-state, listening, alert
pnpm evidence listening --runs 1    # one repeat
pnpm evidence:discovery             # can a host use a server it has never seen? About 15 seconds
pnpm evidence:network               # poor networks; needs Docker
pnpm evidence:network probe         # checks that UDP and TCP get the same conditions
pnpm --filter @mcp-realtime/evidence test
```

`results/<task>.json` has the summaries and conditions, and `results/<task>.runs.json.gz` the individual measurements.

### A real live model

```sh
GEMINI_API_KEY=... pnpm evidence:live-model              # scored, three runs
pnpm evidence:live-model --dry-run                       # everything except the model
pnpm evidence:live-model --url https://host/mcp          # any other MCP video feed, not scored
```

The model watches a feed from an MCP server over WebRTC and must read a random four-digit sign, then read it again after it
changes. As a control, it is asked first with no video and must not know the number. Without a key it prints `SKIPPED`.

**This has not been run against a real model, because no key was available.** The dry run passes, and so does a test with a
stand-in for the API. Neither says anything about a real model, so whether a live model can watch a remote MCP feed is **still unproven**.

## Limits

- **The machine was busy.** Other builds and browser tests ran at the same time. CPU load was recorded only for listening and
  alerts: 29 to 37% of 14 cores. For the first three tasks we have only the timer lateness, whose 99th percentile was at most 4.1 ms in any
  run of any task, and the spread: subscription medians at 80 ms stayed within 123 to 127 ms over five runs. No suggestion rests on a difference under 40 ms.
- The branch was rebased after the first round, so the commits named in its result files are not in this branch. The test code is the same. The realtime package
  has since changed how a source describes its state. A repeat of the live-state task gave the same delays wherever they were stable, so we kept the first results.
- Tasks 1 to 4 have no bandwidth limit, jitter or packet loss, and their added delay does not apply to WebRTC. Tasks 5 to 8 do.
- No real speech, and no speech or vision model.
- Video and audio were encoded before the test. Decoding video took under 1 ms a frame and is not in the delays.
- One video size (640x360, 10 frames a second, 1 Mbit/s), one state size (548 characters) and one author.
- stdio, several server instances, webhooks and many simultaneous users were not tested.
- Events are marked experimental in the SDK, so hosts may not support them yet.
