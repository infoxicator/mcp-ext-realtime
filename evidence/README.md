# What does a live connection add to today's MCP?

The [realtime proposal](../proposals/realtime/proposal.md) says a host needs a live connection for some tasks. This folder
does those tasks with the strongest version we could build from existing MCP features, and with realtime, and measures both.

It is meant to support a discussion, not to settle it. Each task says what we measured, what that suggests, how confident
we are, what it does not show, and which result would change our mind. **One author wrote every option, so please add
your own** ([how](#add-your-own-option)). The questions are in [discussion.md](../proposals/realtime/discussion.md).

**These tests measure delivery: how fast, how reliably and at what cost.** They do not show what a model does better or worse with a
live source, and they cover only one kind of live data without media: a short text description of the current state, at most about twice a second.
A later task, [10](#10-an-unfamiliar-terminal), adds ordered data: a terminal. They still say little about drawing, editing, raw telemetry or a shared clock. An earlier version of the proposal used them to
limit its scope to audio and video, which [went too far](../proposals/realtime/decisions.md#why-we-widened-the-scope-again). The
[next experiments](../proposals/realtime/proposal.md#what-to-try-next) should measure outcomes.

> **Later note, 23 December 2026.** The numbers below are unchanged, but two conclusions were worded too strongly. Tools with Events are said to "perform the same" as realtime for a terminal: that is
> true of the delay for a key, and not of traffic, requests, recovery or flow control, which [the table](#10-an-unfamiliar-terminal) shows. The cost of staying connected was not measured. And a host is said to be unable to stop
> an App's own connection: it can close the App and restrict where it connects, but has no agreed way to manage one stream. See [decisions.md](../proposals/realtime/decisions.md#what-the-second-review-changed).

## At a glance

| Task | What we found | What it suggests | Confidence |
| --- | --- | --- | --- |
| [1. Watching](#1-watching) | At the same image rate, tools and realtime miss the same things. | Pictures at the rate live models take today do not need a live connection. | High for pictures. Low for what continuous video adds. |
| [2. Shared control](#2-shared-control) | An Event or an App was as fast as realtime. A subscription took one more round trip. | Following the current state is not a reason for realtime. Taking part was not tested. | High for state |
| [2b. Live state, no media](#2b-live-state-with-no-app-and-no-media) | 124 ms by subscription, 41 ms by observation, at an 80 ms round trip. | The difference is too small to justify observations by itself. | High for the numbers. Medium for whether they matter. |
| [3. Listening](#3-listening) | 250 ms chunks to a tool: 195 ms. Realtime: about 60 ms. | Text while the user speaks does not need realtime. | High on a good network |
| [4. Alerts](#4-threshold-alert) | Events recovered an alert raised during an outage, 5 of 5. Realtime with the current state, 0 of 5. | Use Events. | High |
| [5. Watching, poor network](#5-watching-on-a-poor-network) | On lossy and slow links, WebRTC froze for less time and was sharper than a WebSocket. Encoded video over a WebSocket was fresher at the median in nearly every condition, and recovered faster from an outage. | Loss and slow links are a real reason for WebRTC. A tool that sends video is workable only on a good link, at least as we built it. | Medium |
| [6. Listening, poor network](#6-listening-on-a-poor-network) | Audio over a WebSocket was fastest in 10 of 12 conditions and lost nothing. Tools lost nothing if they repeated late chunks. Realtime lost 6 to 16% of words in outages. | Sending a microphone does not need WebRTC on the networks we tried. | High for our setup |
| [7. Conversation](#7-spoken-conversation) | First sound at 80 ms: WebSocket 429 ms, tools 468 ms, realtime 519 ms. With 8% loss the slowest replies took 549 ms by realtime and 662 ms or more by the others. | Tools and Events can hold a conversation. WebRTC is steadier with loss, not faster. | Medium |
| [8. Remote control](#8-a-person-controls-remote-video) | An App with its own connection matched realtime, or beat it. On a clean link, so did tools that carry video. | Realtime's advantage here is not speed. It is that it works with no App, and that the host can see and stop it. | High that an App matches. Medium for tools. |
| [9. Unknown servers](#9-what-a-host-has-to-be-told) | A host could use an unseen server's microphone or video stream only where a design defines how. For pictures, today's MCP is enough. | The clearest gap is a missing agreement between hosts and servers, not a missing ability. A new method is one way to fill it, not the only one. | High that the agreement is missing. Low on which form is best. |

| [10. Unfamiliar terminal](#10-an-unfamiliar-terminal) | With an equally exact agreement, tools with Events performed the same as realtime. Without an agreement, no design works with an unfamiliar server. | A terminal profile is useful. That it needs realtime is **not** shown. | High for the numbers. Medium for what they suggest. |
| [11. Sharing a terminal](#11-a-person-and-an-agent-in-one-terminal) | Only control that a person takes and hands back protected all their work and still let the agent act. | Control should be part of an agreement for terminals. | Medium. Both were scripts. |
| [12. Agents that talk](#12-agents-that-talk-to-each-other) | Tools with Events did all that realtime did, 5 to 9 ms slower at an 80 ms round trip. Realtime was steadier and used less traffic. An agent that stays in the conversation matters far more than either. | Agents need an agreement and hosts that keep them live. That they need realtime is **not** shown. | High for the numbers. Low for real models: almost all were scripts or stand-ins. |
| [12b. An agent that is about to act](#12b-an-agent-that-is-about-to-act) | A server that checks at the last moment prevented every wrong action if it had heard an objection, over both connections. An agent that only cancels its own call did not. Agents that a message wakes objected 15 s too late. | Hearing early helps only if the server uses it. That needs an agreement, and works without realtime. | High that the checks work. Scripts only. |

**Results that count most against realtime:** existing features matched it for state, alerts and pictures. A tool with short
chunks gives text while the user speaks. And three designs with no new MCP method let a host open live audio and
video on a server it had never seen. On poor networks, a plain WebSocket was usually faster than WebRTC, and tools held a
conversation. Tools with Events also carried a full terminal, and a live conversation between agents.

**Results that count most for it:** with packet loss or a slow link, WebRTC's video stayed sharper and froze for less time, and its replies had
the most even timing. No tool version had an interface that a host could use without being told how.

## What this says about the discussion questions

**1. How should a model follow live state?** Any of the three works. Speed is not a strong reason to choose, because the most a
subscription cost was one more round trip and one request for each update. What could decide it is not measured here: how
state relates in time to what the model sees, and what hosts support today. Sharing a connection does not settle the first.

**2. WebRTC only, or WebSocket too?** An earlier version of the page recommended WebRTC only, unless audio over a WebSocket proved good enough. **In these tests it did.** Its median was
the lowest in every audio condition but two, both with loss, and it lost no words. WebRTC's advantage is video with loss or on a slow link, and more even timing with heavy loss.
That suggests WebRTC for video and WebSocket as a reasonable choice for audio alone, but two paths cost more to secure and
test, and we did not test proxies, relays or browsers.

**3. New methods, or only an agreed address?** Reading a resource can return a fresh address that works once, and the host can post its WebRTC offer there, with no new MCP method. This is how
[WHIP](https://www.rfc-editor.org/rfc/rfc9725.html) (a published standard, for sending) and
[WHEP](https://datatracker.ietf.org/doc/draft-ietf-wish-whep/) (a draft, for receiving) work. It ran in our tests with two servers the host had
never seen. The poor-network results add one point: they do not favour `realtime/open`, because the speed depends on WebRTC or WebSocket and not on how
the connection was opened. The case for `realtime/open` rests on both directions, messages and a deadline on one connection. See [the options](#simpler-designs).

**6. Should the first version include the microphone?** A tool can already carry it, also on a poor network and in a conversation. Performance is not the reason to
include it. No existing feature tells a host which tool wants the microphone, in what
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

**What it does not show.** Whether state and video get out of step in a way that matters, on one connection or two, or whether hosts support subscriptions today.
On a poor network, only the first round's fixed delay was tested.

| Option | For | Against |
| --- | --- | --- |
| Subscription | Already in MCP. Any host can read it. Also serves hosts without the extension. | One more round trip, and more data. A second path beside media. |
| Observation | One connection to manage and to stop. The least data. | A new message type to specify, secure and support. The state is still needed elsewhere for other hosts. |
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

## How tasks 5 to 8 were tested

Two Linux containers, one for the server and one for the host, are joined by a private network. `tc` adds delay, loss, jitter and a speed limit to what each one
sends, so WebRTC's UDP and the TCP of everything else go through **the same rules**, with the kernel's own retransmission and congestion control. Loss is random and
applies in each direction. Three repeats of each. Every row is in [results/network-tables.md](results/network-tables.md).

- **Check of the conditions:** with nothing added, a round trip took under 1 ms, so the harness itself adds almost nothing. UDP and TCP both got what was asked for.
  "Jitter 20 ms" also raises the round trip to about 120 ms, because packets wait to stay in order.
- **Realtime** uses libwebrtc, the stack in Chrome, on both sides, with its default settings. The host side is the package's own client. The package's server uses
  another WebRTC library, werift, which **we did not test on a poor network**.
- **The WebSocket** carries the same Opus or VP8 as bytes, with our own rate control and reconnection. The contract does not allow this today: it stands for an App's own
  connection, or for a possible addition.
- **The tool versions** ask for data before it exists, use several connections at once, and repeat what is late.
- **Load:** the average was 3.6 to 8.4 on 14 cores before each repeat, with 26 to 28% of the processor busy. Timers ran at most 3.2 ms late (99th percentile). Differences
  under about 20 ms should not be used to rank options.

**What helped each side.** Our tool and WebSocket clients were told the round trip time, and in task 8 their server was told the link speed. A real one would have to find out. In task 7 their whole reply was ready at once.
On the other side, our rate control is a few dozen lines against years of work in libwebrtc.

## 5. Watching on a poor network

640x360 at 10 frames a second, at most 1 Mbit/s for every option. "Behind live" is the age of the newest picture, median / 95th percentile. Quality is
against the original, in dB; higher is better.

| Condition | Snapshot tool, 1/s | Video from a tool | Video over a WebSocket | Realtime (WebRTC) |
| --- | --- | --- | --- | --- |
| 80 ms round trip | 700 / 1,160 ms | 120 / 220 ms, 38.9 dB | **100 / 140 ms**, 38.9 dB | 273 / 320 ms, 37.8 dB |
| and 1% loss | 773 / 1,220 ms | 147 / 333 ms, 38.9 dB | 127 / 280 ms, 38.3 dB | 233 / 280 ms, 36.8 dB |
| and 3% loss | 860 / 1,373 ms | 213 / 560 ms, **38.8 dB** | 120 / 447 ms, 32.4 dB | 207 / 300 ms, 36.1 dB |
| and 8% loss | 1,167 / 1,933 ms | 313 / 1,067 ms, 32.5 dB | 127 / 440 ms, 29.2 dB | 220 / 387 ms, **33.1 dB** |
| 200 ms, 3% loss | 1,140 / 1,827 ms | 253 / 1,100 ms, 31.4 dB | 180 / 767 ms, 29.6 dB | 260 / **367 ms**, **36.2 dB** |
| 80 ms, jitter 20 ms | 753 / 1,200 ms | 140 / 293 ms, 38.9 dB | **120 / 160 ms**, 38.9 dB | 313 / 373 ms, 36.8 dB |
| 80 ms, 500 kbit/s | 1,273 / 1,720 ms | 160 / 2,553 ms, 28.6 dB | 120 / 380 ms, 31.3 dB | 260 / **313 ms**, **34.8 dB** |
| 80 ms, 250 kbit/s | could not keep up | could not keep up | 140 / 513 ms, 29.2 dB | 247 / **327 ms**, **32.3 dB** |

The longest freeze with 8% loss was 0.2 to 0.4 s for realtime, 0.5 to 0.7 s for the WebSocket and 1.2 to 1.6 s for the tool.

**After an interruption**, the time until the view was as fresh as before:

| | Snapshot tool | Video from a tool | WebSocket | Realtime | Realtime, no rate cap |
| --- | --- | --- | --- | --- | --- |
| 2 s outage | 0.3 s | 0.5 s | 0.4 to 0.6 s | 11 s once; twice not within 14 s | 2.8 to 4.6 s |
| 5 s outage | 0.3 s | 0.6 to 0.7 s | 0.5 s | 11 s once; twice not within 11 s | 1.9 to 4.0 s |

Realtime did show pictures again. They stayed 0.2 to 0.5 s older than before. **Part of this is our test.** WebRTC was held to 1 Mbit/s like the others, and without that limit it recovered sooner and
was 54 ms fresher on a clean link. It was still the slowest to recover.

**What it suggests.** WebRTC earns its place with loss or on a slow link: the picture stays sharp and even. On a good link its waiting buffer makes it later
than a WebSocket. That is a default setting, and may be adjustable. For one picture a second, a snapshot tool keeps working in everything but the slowest link, and there a host would ask less often.

**Confidence:** medium. Against the WebSocket, WebRTC was sharper and its longest freeze shorter in every repeat with 3% loss or more, and on the 250 and 500 kbit/s links. For how far behind live
the slowest 5% were, the order was the same in every repeat on slow links and at 200 ms with 3% loss. At 80 ms with 3% or 8% loss one repeat in three went the other way, so we do not rank the two there. The tool version's collapse at 500 kbit/s and below is at least partly our client,
which opens many connections, so it does not prove that tools cannot do this.

**What it does not show.** Loss in bursts, mobile networks, relays, 30 frames a second, a tuned WebRTC, or whether a model cares about any of it.

| Option | For | Against |
| --- | --- | --- |
| Snapshot tool | Simple, works today, recovers at once. | About a second behind. Large for its rate. |
| Video from a tool | Nearly live on a good link, with no new connection. | Long freezes with loss. Complex in the host, and nothing describes how to do it. |
| WebSocket | The freshest median. Light. One ordinary connection. | Every server and host writes its own rate control. Blurrier with loss. |
| Realtime (WebRTC) | Shortest freezes with loss or on a slow link, and sharper than a WebSocket. Rate control is built in, and browsers have it. | Slowest to connect (0.9 s at 80 ms, against 0.2 s) and to recover. A heavy dependency. |

**What would change this:** a tool or WebSocket version that stays as steady at 3% loss, for example over HTTP/3. Or a WebRTC setup that is as fresh as a WebSocket on a good link, which would remove
its main cost.

## 6. Listening on a poor network

The user talks for 30 seconds. Delay is from the end of a word to the host holding its text, median / 95th percentile.

| Condition | Tool, 250 ms chunks | Tool, adaptive chunks | Audio over a WebSocket | Realtime (WebRTC) |
| --- | --- | --- | --- | --- |
| 80 ms round trip | 275 / 373 ms | 179 / 228 ms | **136 / 146 ms** | 181 / 198 ms |
| 200 ms | 394 / 493 ms | 312 / 352 ms | **257 / 266 ms** | 301 / 314 ms |
| 80 ms, 3% loss | 281 / 448 ms | 191 / 378 ms | **146 / 269 ms** | 181 / 691 ms |
| 80 ms, 8% loss | 338 / 1,176 ms | 204 / 514 ms | 226 / 383 ms | **181** / 681 ms |
| 200 ms, 3% loss | 427 / 751 ms | 319 / 755 ms | 377 / 624 ms | **299** / 885 ms |
| 80 ms, jitter 20 ms | 275 / 381 ms | 186 / 262 ms | **151 / 195 ms** | 249 / 285 ms |
| 80 ms, 64 kbit/s | 275 / 370 ms | 374 / 662 ms | **136 / 146 ms** | 182 / 198 ms |
| 2 s outage: words lost | none | none | none | 5.6% |
| 5 s outage: words lost | 55% | none | none | 16% |

- **Realtime's slow 5% was the way back, not the audio.** The text returns on WebRTC's data channel, which waits about half a second to repeat a lost message: 541 of the 681 ms at 8% loss.
- **Gaps in the audio:** at 8% loss WebRTC made up 1.5 to 1.8 of the 30 seconds. All our words survived it. Real speech might not. The other options had no gaps, only late audio.
- **After an outage** the tool and WebSocket deliver what was said, up to 5.5 s late. Realtime drops it and is live again at once. Which is better depends on the use: a transcript wants all of it.
- **The plain 250 ms tool lost over half its words after a 5 s outage** because it never repeats a failed call and later chunks wait for the missing one.

**What it suggests.** Performance is not a reason to prefer WebRTC for sending a microphone. A WebSocket did it best, and a careful tool did it well.

**Confidence:** high for our setup: medians differed little between repeats. A medium guess that it holds for real speech.

**What it does not show.** Real speech recognition, a browser's microphone, or a link shared with other traffic.

| Option | For | Against |
| --- | --- | --- |
| Tool with chunks | Works today. Loses nothing if late chunks are repeated. Uses existing approval. | Numbering, repeats and format must be agreed. Fixed chunks fail badly in a long outage. |
| WebSocket | Fastest and lightest. Loses nothing. Some live model APIs already work this way. | Needs an agreed frame format, and a rule for reconnecting. |
| Realtime (WebRTC) | Audio delay barely changes with loss. Works in every browser. | Drops words in an outage. Slower than a WebSocket on a good link. |

**What would change this:** real recognition that fails on audio arriving late, or on audio with gaps.

## 7. Spoken conversation

The user speaks, the server answers for 3 seconds, and every other answer is interrupted. **First sound** is from the end of the user's sentence, and includes 300 ms of quiet that ends a turn.
**Reply stops** is from the start of the interruption to the last sound played, buffers included, and includes 60 ms of speech that counts as an interruption. Median / 95th percentile.
There were 21 replies and 9 interruptions for each cell, so the second number for "stops" is simply the worst.

| Condition | | Tool, polled | Tool, reply as Events | WebSocket | Realtime (WebRTC) |
| --- | --- | --- | --- | --- | --- |
| 80 ms round trip | First sound | 468 / 513 ms | 468 / 514 ms | **429 / 439 ms** | 519 / 556 ms |
| | Reply stops | 169 / 223 ms | 168 / 223 ms | **142 / 151 ms** | 261 / 301 ms |
| 200 ms | First sound | 594 / 660 ms | 604 / 668 ms | **548 / 558 ms** | 634 / 666 ms |
| | Reply stops | 283 / 360 ms | 270 / 325 ms | **264 / 280 ms** | 382 / 483 ms |
| 80 ms, 3% loss | First sound | 469 / 794 ms | 480 / 680 ms | **431** / 519 ms | 487 / 514 ms |
| | Reply stops | 170 / 221 ms | 180 / 244 ms | 145 / 242 ms | 221 / 243 ms |
| 80 ms, 8% loss | First sound | 478 / 747 ms | 501 / 662 ms | 474 / 663 ms | 503 / **549 ms** |
| | Reply stops | 191 / 542 ms | 182 / 226 ms | 202 / 360 ms | 240 / 262 ms |
| 200 ms, 3% loss | First sound | 679 / 1,353 ms | 602 / 758 ms | 604 / 787 ms | 606 / **627 ms** |
| | Reply stops | 268 / 463 ms | 292 / 685 ms | 302 / 645 ms | 350 / **364 ms** |
| 80 ms, jitter 20 ms | First sound | 486 / 525 ms | 493 / 563 ms | **435 / 474 ms** | 628 / 642 ms |

Silent gaps inside a reply, on average at 8% loss: 128 ms polled, none with Events, 14 ms by WebSocket, none by realtime.

**What it suggests.** **A conversation does not need WebRTC, or even a new connection.** Tools with replies as Events were 50 ms faster than realtime at 80 ms, and stopped 93 ms sooner. Realtime's
buffer costs time on a good link and pays it back as even timing with loss: its slowest replies were the quickest of the four from 3% loss up.

**Confidence:** medium. The order at the median was clear. The slowest cases rest on few samples, so with loss we would not rank the "stops" numbers.

**What it does not show.** A real model, whose thinking time may hide all these differences. Echo, overlapping speech, or a person's opinion. A host that notices the interruption itself could stop
at once with any option.

| Option | For | Against |
| --- | --- | --- |
| Tools, polled | Works with today's MCP. | Gaps in the reply. Most requests. The most for a host to be told. |
| Tools and Events | As quick as polling, with almost no gaps. | Events are experimental, and were not made for audio. The host must know to play them and when to stop. |
| WebSocket | Fastest on most links. | The host must know the format. Small gaps with loss. |
| Realtime (WebRTC) | The most even with loss. Audio both ways, playback and buffers are defined already. | Slowest on a good link, and worst with jitter. |

**What would change this:** a listening test in which people prefer steady timing to a faster start, or the reverse.

## 8. A person controls remote video

A scripted person drags and types in a remote page that redraws 30 times a second. Time from each input to the first picture that shows it, median / 95th percentile.

| Condition | Tool calls and 10 snapshots/s | Tool calls and video from a tool | App, own WebSocket | App, own WebRTC | Realtime |
| --- | --- | --- | --- | --- | --- |
| 80 ms round trip | 193 / 231 ms | 116 / 132 ms | **97 / 114 ms** | 125 / 142 ms | 121 / 138 ms |
| 200 ms | 401 / 721 ms | 242 / 273 ms | **221 / 224 ms** | 245 / 252 ms | 240 / 247 ms |
| 80 ms, 3% loss | 500 / 1,087 ms | 131 / 714 ms | **113 / 228 ms** | 137 / 256 ms | 134 / 239 ms |
| 80 ms, 8% loss | 1,259 / 2,323 ms | 366 / 1,323 ms | 160 / 465 ms | 140 / **292 ms** | 169 / 305 ms |
| 80 ms, 500 kbit/s | 1,279 / 2,110 ms | 115 / 131 ms | **98 / 115 ms** | 162 / 183 ms | 161 / 181 ms |

**What it suggests.** An App with its own WebRTC connection performs the same as realtime, as expected, because it is the same connection opened another way. An App with a WebSocket was faster on most links.
So **realtime's advantage for remote control is only that a host without Apps can do it, and that the host can see, pause and stop it.** Tools that carry encoded video matched realtime while nothing
was lost. At 3% loss their slowest 5% took three times as long.

**Confidence:** high that an App matches realtime. At 8% loss the two differ, but so do repeats of realtime (148 to 198 ms), so we cannot rank them there. Medium for tools: their server was told the link speed.

**What it does not show.** A real browser, or video that changes all over. This page changes little, which suits a simple encoder. No person judged it.

| Option | For | Against |
| --- | --- | --- |
| Tool calls and snapshots | Works today. | Twice as slow or worse, and unusable with loss. |
| Tool calls and video from a tool | As fast as realtime on a clean link. | Long waits with loss. About 30 calls a second. No agreed way to describe it. |
| App with its own connection | As fast or faster. In use today. The server's author controls both ends. | Needs a host that shows Apps. The host cannot see or stop the stream. |
| Realtime | As fast as an App's WebRTC. Works with no App. The host is in control. | A new extension to support, for no gain in speed. |

**What would change this:** hosts everywhere supporting Apps, with a way to see and stop an App's connections. Then little would be left for realtime here.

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
| Fixed live address on a resource (WebSocket, no authentication) | one `_meta` field, an agreed frame format | 2 of 2 | **2 of 2** | **2 of 2** | A stranger with a copy of the address, and no MCP access, got the video too. |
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
| Fixed address, no authentication | The least to add. Fine on a local, trusted network. | The address is the credential. No per-person access, deadline or way to end it. |
| Fixed HTTPS address with authentication. **Not tested** | No new MCP method. Can check a token and answer a WebRTC offer, as WHIP does. | Which token to send, consent, a deadline and ending still have to be defined. |
| Fresh address from a resource | No new method. The read is authorized by MCP. Works with existing WHIP and WHEP servers and libraries. Listing, naming and subscriptions come from resources. | Reading now creates something, which reads normally do not, and caches must not keep it. WHIP and WHEP each carry media one way, so a conversation needs two connections, and neither defines a channel for a person's input or messages. A deadline still has to be defined. |

**The simplest thing that would work** may be one `_meta` field on a resource, with the kind and direction of its media, and a fresh address in the result of reading it.
That covers cameras, screens and transcription. It does not cover well a shared browser with input, or a conversation on one connection. If those are the main
cases, `realtime/open` earns its place. If cameras and transcription are, it may not.

**What would change this:** someone building the resource design for a shared browser and finding that it is no harder.

---

## 10. An unfamiliar terminal

A person uses a terminal on a server that their host has never seen, with no App. Run it with `pnpm evidence:terminal`, in about a minute and a half.

**Four designs.** Each has a server that takes any program, and one host. We gave each design what it needs to work well:

| Design | How it works | What strangers must agree on that nothing specifies today |
| --- | --- | --- |
| Tools only | One tool types. Another waits for output after a position. | Both tools and their fields, how to number keys, the size and exit fields |
| Tools and Events | One tool types. An Event carries output, and the host says how much it received. | A tool to type, a tool for earlier output, how to number keys, the Event's name and fields, the size and exit fields |
| Realtime with a [terminal profile](../proposals/realtime/profiles/terminal.md) | Keys and output are binary frames. Six small messages do the rest. | The realtime extension, and the profile |
| SSH | A tool returns an address, a one-time password and the server's key. SSH does the rest. | Only the fields for the address |

**Two programs:** Bash on a real terminal, and the console of a simulated network switch, which has no terminal device at all.

| | Tools only | Tools and Events | Realtime | SSH |
| --- | --- | --- | --- | --- |
| Echo of a key, 80 ms round trip (median / slowest 5%) | 110 / 155 ms | 84 / 89 ms | 83 / 89 ms | 83 / 86 ms |
| Echo of a key, 200 ms round trip | 303 / 397 ms | 203 / 206 ms | 202 / 204 ms | 202 / 206 ms |
| 1,000 fast keys in order, resize, exit code | yes | yes | yes | yes |
| 200,000 lines, all in order (20 Mbit/s) | 2.5 s | 1.1 s | 0.7 to 0.8 s | 0.7 to 1.2 s |
| Ctrl-C stops a flood | 205 to 505 ms | 124 to 194 ms | **100 to 153 ms** | 919 to 1,307 ms |
| Lines lost or repeated after 2 s offline | none | none | none | none, but the screen is drawn again |
| Output again after the network returns | 0.3 s | 0.4 to 3.3 s | 0.6 s | 1.1 s |
| Keys typed while offline that arrived | **10 of 10** | **10 of 10** | 0 of 10 | 0 of 10 |
| For each key: requests, and bytes both ways | 1.8 and 1,840 | 1 and 1,370 | none and 10 | none and 72 |

The echo is from Bash. For the other program, the medians were within 4 ms. Every cell is in [results/terminal.md](results/terminal.md).

**What it suggests**

- **Against realtime:** once strangers agree on the details, **tools with Events are as good as realtime for a terminal.** Their median echoes were about 1 ms apart. Tools also kept the
  keys typed while offline. SSH needs the smallest new agreement of all.
- **For an agreement:** no design works between strangers without one. A terminal's bytes are standard, but nothing in MCP says which tool takes them.
- **For realtime:** there is less to invent. Order, both directions and the end of the connection come with it, so the profile has six messages. The Events version needed
  numbered keys, a separate tool for earlier output, and care that they do not overlap. It also makes one tool call for each key, which hosts would have to exempt from
  approval and logs.

**It also changed our profile.** Our first version took about 850 ms to stop a flood. The Events version was faster because its host says how much it received, so we copied that.

**The host.** The [command-line host](../README.md#headless-cli) has no code for either program. Vim showed the same screen through it as when run directly, also after
moving, searching and resizing. It lost no lines when the network was cut. This is in the [tests](test/terminal.test.ts).

**Confidence:** high for the numbers. Over three runs the median echo at 80 and 200 ms changed by less than 10 ms, and only the time for Events to reconnect varied much. Low on which design is best: **one author wrote all of them.**

**What it does not show**

- What people think of it. No person took part.
- Packet loss, a real network, a browser as the host, or several server instances. SSH needs another open port and cannot run in a browser. We did not test either.
- Whether a model could work out a terminal's tools from their descriptions.
- The Events client waits a random time before it reconnects. Another client could be quicker. SSH's slow Ctrl-C comes from how much this library sends ahead, and could be tuned.

**What would change this:** a second author who builds the Events version as easily, or hosts that already show Events well. Then a terminal agreement should be built on tools and Events.

## 11. A person and an agent in one terminal

Both use the same Bash. The person does 36 tasks: long commands with a pause to think, two commands where the second needs the first, and answers that the
screen does not show. The agent tries to run a command every half second to two seconds. Run it with `pnpm evidence:terminal-control`, in about a minute.

| When the agent may type | What it needs | Person's tasks that went wrong | Agent's commands that went wrong | Agent's wait (median) |
| --- | --- | --- | --- | --- |
| Always | nothing | 36 of 36 | 119 of 216 | none |
| 1 s after the person's last key | the server alone | 36 of 36 | 36 of 104 | 1.3 s |
| 5 s after it | the server alone | **0** | none ran | never got a turn |
| Only at an empty prompt | the server alone, if it knows the prompt | 12 of 36, all pairs of commands | 0 of 82 | 1.0 s |
| **Not after a key, until the person hands it back** | a way to hand back, and to show who has control | **0** | 0 of 48 | 5.5 s |
| The same, but they never hand it back | the same | **0** | none ran | never got a turn |

**What it suggests.** A server can protect a half-typed line by itself, by looking for its prompt. It cannot know that two commands belong together. Only the person can
say that they are done, so a host needs a way to pass that on. The price is that an agent can wait for ever.

**It is not a case for realtime.** The same message could go through a tool.

**Confidence:** medium. Both sides were scripts and the agent was very active, so this shows what each rule allows and **not how often people and models collide.** The longest
pause was 4 seconds, so the 5-second rule looks safer than it is.

## 12. Agents that talk to each other

Three agents and a person talk, each in its own host. It began with a real setup: three assistants from different companies, connected with MCP Events. An Event took about 1.6 s to
arrive, and the assistant then needed **15 to 25 s to start.** Those are the author's own observations, not part of this test. Run the test with `pnpm evidence:agents`, in about two minutes.

**Three ways,** all with the same server and the same [agreement](../proposals/realtime/profiles/conversation.md):

| Way | How it works |
| --- | --- |
| Finished messages | A tool sends a whole message. An Event delivers it. This is what hosts can do today. The test leaves out the start of the agent. |
| Tools and Events, live | The agent stays. A tool call sends each word or piece of sound. One Event carries words, with replay. Another carries sound, without. |
| Realtime | The agent stays. Words are messages, and sound is binary frames, on one WebSocket. |

**Results at an 80 ms round trip** (median, and lowest to highest):

| | Finished messages | Tools and Events, live | Realtime |
| --- | --- | --- | --- |
| Someone finishes, until the first word of the answer arrives | 176 ms (171–182) | 175 ms (171–330) | 166 ms (163–178) |
| A wrong word, until its speaker stops | **not possible.** All 39 remaining words are sent | 173 ms (168–332), 2 more words | 165 ms (163–167), 2 more words |
| The same with sound, in pieces of 20 ms | – | 172 ms (170–331) | 167 ms (165–182) |
| The same with sound, in pieces of 60 ms | – | 233 ms (225–394) | – |
| Words lost after 2 s without a network | – | 0 | 0 |
| All words there again after the network returned | – | 1.2 s (0.3–4.9) | 0.6 s |
| Sound lost in the same outage | – | 2.3 s (2.2–4.1) | 2.6 s |
| Sent for a turn of 60 words | **1.7 KB** in 2 requests | 47.7 KB in 61 requests | 5.4 KB |
| Sent for 2 s of sound | – | 161 KB in 48 requests, or 201 KB in 102 | 96 KB |

Other round trips are in [results/agents.md](results/agents.md). At 200 ms the two live ways differed by 8 to 22 ms, when both sent pieces of the same size.

**Rules,** with scripts that always want to talk:

| Rule | Without it | With it |
| --- | --- | --- |
| One at a time | Several spoke at once for 53% of the time with realtime, and 54% with Events | 0% with both. 6 to 12 words were wasted, by agents that started and were turned away |
| Agents wait after 12 turns without a person | Two polite agents took 45 turns in 6 s and did not stop | Stopped at 12 |

**What it suggests**

- **Against realtime:** it is not needed for this. Once hosts agree on the messages, tools with Events do the same, and nobody would notice 5 to 9 ms.
- **What helps is an agent that stays.** Five answers that each wait 15 to 25 s cost 75 to 125 s. The network cost of all five is under a second in any design. No protocol gives a host this. It has to keep a model session open.
- **For realtime:** the slowest stop took 182 ms, against 331 to 394 ms with tools, because a tool call sometimes had to open a new connection. It needs no numbered calls and no choice of piece size, and much less traffic.
- **Live is worth it only if someone reacts early.** For answers alone, finished messages were as fast, with a third of the traffic of realtime and a thirtieth of that of live Events.
- **The rules matter however words travel.** Loops and collisions were the same in both.

**From the person's question to the end.** `pnpm evidence:agents-aloud` asks the demo's scripts by voice, through a WebRTC microphone and Apple's speech recognition. Times count from the
last sound of the question, one run each ([results](results/agents-aloud.md)):

| Way | First reply | Last answer over | Of that, simulated start of agents |
| --- | --- | --- | --- |
| Events wake an agent, text | 20.5 s | 85.8 s | 75.0 s |
| Tools and Events, stays live, text | 1.0 s | 8.4 s | none |
| Realtime, text | 2.5 s, usually 1.0 | 9.8 s, usually 8.3 | none |
| Tools and Events, stays live, voice | 1.0 s | 38.0 s | none |
| Realtime, voice | 1.0 s | 38.0 s | none |

About 0.8 s of each first reply is noticing that the person has stopped, and writing down the words. **The simulated 75 s are our assumption, not a measurement:** 15 s for each of five answers. Voice takes longer because
the speech itself does. In all, 17 of 19 live runs answered after 1.0 to 1.1 s. Two took 2.5 and 3.5 s, both with realtime. **We could not make this happen again and do not know why.**

**Reacting before someone has finished.** Our first version passed on sound as it came, but its adapters for OpenAI, xAI, Meta and text models asked for an answer only *after* each turn. An
independent review found this. With real keys, agents would have waited for each other. Now each agent asks its model during the turn. What we checked:

| Check | How | Result |
| --- | --- | --- |
| A correction is heard before the speaker finishes | Tests with stand-ins for all four adapters. The words are only in the test | Yes. The same test shows that asking only at the end cannot do it |
| Silence, a person who speaks first, stop and go on, two agents that object at once, late answers, the limit | The same tests | Pass |
| A question asked only aloud, a correction, a person who interrupts aloud, and an answer to that | `pnpm evidence:agents-aloud --answers stand-in`. Real speech, recognition, server and hosts. **Fixed answers in the place of a model** | One agent stopped another in the middle. The person's voice stopped an agent after 0.2 s. [Transcript](results/agents-aloud-stand-in.md) |
| The same with a real model | One try with Qwen3 8B on the author's laptop | **Not passed.** It answered a new question in its own words, but after 19.6 s. No agent corrected another, and the follow-up got no answer. The laptop was too slow to run three agents |
| The same with voice models of OpenAI, xAI and Meta | Four short runs with real accounts, with a typed question | They spoke and interrupted each other. **Too few runs to judge** how well. See "What it does not show" below |

**What depends on the model.** The three kinds need different things, and most assistants today are the first:

| Model | Gains from a live conversation |
| --- | --- |
| Runs for one turn, and starts again each time | Almost nothing. The start hides everything else |
| Text model that a host keeps ready | It can interrupt and be interrupted, if the host asks it during a turn. It needs words, so someone has to write down speech |
| Live voice model | It hears tone, and needs no recognition. By its documentation it still does not interrupt by itself, so the host has to ask it too. Meta's cannot listen while it prepares an answer |

**Confidence:** high that the two live ways are close. Low on whether live conversation gives better results.

**What it does not show**

- **How well real models talk to each other.** On 2026-12-23 GPT, Grok and Muse talked live with real accounts, in four runs of 45 to 50 s with one typed question. They interrupted each other and added facts, and also repeated themselves and stopped each other
  in the middle. Their first sound came 0.7 to 1.7 s after most questions. At first Muse never spoke in the group, because stand-ins that followed the documentation had hidden three faults of our host. After the fixes it did, in the one run we made.
- What it costs. Asking during every turn adds up to 6 requests for each listener in 10 seconds of speech.
- How often real agents would interrupt well, or badly.
- Packet loss, a real network, or several server instances. The network with a delay carries TCP only.
- The three assistants themselves. Their apps cannot stay in a conversation on an MCP server. The demo imitates their start with a fixed wait of 15 s.
- One author wrote every way. Our first realtime host was worse at outages than the Events version (4.1 s of sound lost), only because it waited longer before it tried again. Such choices matter as much as the protocol.

**What would change this:** real voice models that use the difference in the slowest cases, or many agents at once, where hundreds of tool calls a second become a cost. Then realtime would have a stronger case. If hosts
begin to keep agents live with Events, the case is weaker.

## 12b. An agent that is about to act

An agent says that it installs version A, and calls an ordinary tool. The action waits 1.5 s for objections. Someone knows that A is wrong. Does it happen anyway? Run it with `pnpm evidence:agents-actions`, in about a minute, with no
keys. **Everyone is a script that reacts at once, and the action changes one word in memory.** Round trip 80 ms.

**When someone objects 300 ms after the agent began,** with the check that the [profile](../proposals/realtime/profiles/conversation.md#acting-while-others-talk) asks for (median, and lowest to highest):

| How words travel | Objection | Wrong action happened | It was stopped after | The agent was silent after | The right action was done after |
| --- | --- | --- | --- | --- | --- |
| Finished messages | 12 words | 0 of 8 | 765 ms | it had finished | 2.4 s |
| Finished messages | 40 words | **8 of 8** | – | it had finished | 4.2 s |
| Tools and Events, live | either | 0 of 16 | 46 ms (44–249) | 93 ms (87–730) | 2.3 and 4.1 s |
| Realtime | either | 0 of 16 | 44 ms (41–314) | 87 ms (82–1113) | 2.4 and 4.2 s |

Times count from the first word of the objection, and include the words themselves and the new wait. **Stopping the action and stopping the voice are two things.** The server ended the action when the first word arrived. The voice
stopped half a round trip later.

**What has to check?** In each case the agent's host also cancels its call as soon as it hears the objection. How often the wrong action happened:

| Case | Connection | The server checks nothing | Only the control number | The number, and that nobody spoke |
| --- | --- | --- | --- | --- |
| The objection reaches the server just before the action | Tools and Events | 9 of 11 | 9 of 11 | **0 of 11** |
| | Realtime | 10 of 10 | 9 of 9 | **0 of 10** |
| A person takes control and hands it back while the request is on its way | either | 20 of 20 | **0 of 20** | **0 of 20** |
| After an outage, the host sends the request again. A person stepped in meanwhile | either | 8 of 8 | **0 of 8** | **0 of 8** |

In that outage the agent also spoke. Its old words and sound did not reach anyone as new, in 24 of 24 runs.

**A slow start is a separate matter.** With finished messages and a simulated start of 15 s, the objection came long after the action. The wrong version was installed after 1.7 s and replaced after 34 s, of which 30 s were two starts. With
[the demo's own agents](../examples/roundtable-server/README.md#without-an-app), the same story had its first reply after 0.3 s live and 19.5 s woken. The wrong version was stopped after 0.3 s live, and ran for 33 s woken.

**What it suggests**

- **For an agreement:** an agent that hears early and cancels is not safe by itself. The server has to check at the moment it acts, and has to know what the agent knew. Nothing in MCP says how to pass that on.
- **Against realtime:** all checks work the same with tools and Events. The action is a tool call in both.
- **For realtime:** an objection sent 25 ms before the last moment arrived in time in 10 of 12 runs, and with tools in 1 of 12, because an idle host often has to open a new connection. An agent that stays silent used 32 bytes a minute, against 479.
- **Against realtime, smaller:** its open connection does not carry the tool call. After a correction, the right action was often 150 ms later than with tools and Events, whose connections were still warm.
- **The check has a price.** Any words end the attempt. "Good idea, I think" delayed a right action by 0.6 to 0.8 s, and an objection that was taken back by 0.8 to 1.0 s. An agent that never stops talking could block the others.

**What it does not show**

- **Whether a model would notice the mistake,** or decide well the second time. The text model adapter can act, and was tested only against a stand-in. The voice adapters have no tools on purpose.
- **A quiet machine.** Other work was running, which explains the slowest times. In a run just before this one, one of 8 wrong actions happened with tools and Events and 40 words. We did not record whether its objection had reached the
  server. It did not come back in 128 more runs, in which objections took up to 1.1 s to arrive. The wait must be longer than the slowest objection.
- An objection after the action. Nothing here can take it back. Some actions need an undo, or a person's approval first.
- **Safety against a host that lies** about what its model knew.
- How long to wait. 1.5 s is our choice. Agents that need 15 s to start need minutes, or an approval that MCP hosts already offer.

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
- **Task 10:** add a design to [designs.ts](src/terminal/designs.ts). **Task 11:** add a rule to [control.ts](src/terminal/control.ts).
- **Task 9:** add two servers and one host to `designs` in [discovery.ts](src/discovery.ts).

To test your own server, start with the row it should improve, and send us the numbers even if they are bad for realtime.

## Run it

Needs Node 20 or later, pnpm, and `ffmpeg` with `libvpx`. No keys, and nothing leaves the machine.

```sh
pnpm install
pnpm build:ext
pnpm evidence                       # everything, about 17 minutes
pnpm evidence live-state            # one task: watching, shared-control, live-state, listening, alert
pnpm evidence listening --runs 1    # one repeat
pnpm evidence:discovery             # can a host use a server it has never seen? About 15 seconds
pnpm evidence:terminal              # four ways to offer a terminal, about 90 seconds; needs python3 and Bash
pnpm evidence:terminal-control      # a person and an agent in one terminal, about a minute
pnpm evidence:agents                # agents that talk to each other, about two minutes
pnpm evidence:agents-actions        # an agent that is about to do the wrong thing, about a minute
pnpm evidence:agents-aloud          # the demo's agents, asked by voice, about two minutes. Needs macOS 26
pnpm evidence:network               # poor networks, about an hour; needs Docker, and changes nothing on your machine
pnpm evidence:network listening --condition "3% loss" --runs 1 --save-as try   # one part, in under a minute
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

- **The machine was busy in the first round** (tasks 1 to 4). Other builds and browser tests ran at the same time. CPU load was recorded only for listening and
  alerts: 29 to 37% of 14 cores. For the first three tasks we have only the timer lateness, whose 99th percentile was at most 4.1 ms in any
  run of any task, and the spread: subscription medians at 80 ms stayed within 123 to 127 ms over five runs. No suggestion rests on a difference under 40 ms.
- The branch was rebased after the first round, so the commits named in its result files are not in this branch. The test code is the same. The realtime package
  has since changed how a source describes its state. A repeat of the live-state task gave the same delays wherever they were stable, so we kept the first results.
- Tasks 1 to 4 have no bandwidth limit, jitter or packet loss, and their added delay does not apply to WebRTC. Tasks 5 to 8 do. Task 10 has a speed limit for large output only.
- While building task 10 we found that the test's network could swap two packets when a speed limit was on. Only task 10 uses a limit, and it was fixed before its results.
- No real speech, and no speech or vision model.
- Video and audio were encoded before the test. Decoding video took under 1 ms a frame and is not in the delays.
- One video size (640x360, 10 frames a second except in task 8, 1 Mbit/s), one state size (548 characters) and one author.
- stdio, several server instances, webhooks and many simultaneous users were not tested.
- Events are marked experimental in the SDK, so hosts may not support them yet.
