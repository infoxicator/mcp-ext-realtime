# Does realtime do anything today's MCP cannot do well?

The [realtime proposal](../proposals/realtime/proposal.md) says a host needs a live connection for some tasks.
This folder does the same tasks with the strongest version we could build from existing MCP features, and with
realtime, against the same server state, and measures both.

## Verdicts

| Task | Is realtime needed? | Why |
| --- | --- | --- |
| 1. Watching video | **Unclear** | Not needed for pictures at the rate live models accept today. It delivers continuous video faster and with less data, but we have not shown that a model benefits. |
| 2. Shared control, following state | **Not needed** | Events and resource subscriptions deliver the same state, with no App. |
| 2b. Observations when there is no media and no input from a person | **Not needed** | The difference is one network round trip and about 1.2 KB for each update. **Observations should not be justified on this basis.** |
| 3. Listening to a user | **Unclear** | Not needed to get text back while the user speaks: a tool that takes short chunks does that. Realtime is about 135 ms faster than 250 ms chunks. Spoken conversation and poor networks are untested. |
| 4. Threshold alert | **Not needed** | Events win. An Event survives a lost connection; a latest-state connection does not. |

"Unclear" means the advantage is real but we have not shown that a task depends on it. No task here shows that
realtime is needed. The case left to prove is **continuous media**.

## Main results

Delays are median / 95th percentile. All rows for every rate are in [results/tables.md](results/tables.md).

### 1. Watching

A white box, standing in for a truck, appears over street footage at known times for 0.5 to 10 seconds.
Results are scored by reading the pixels each side received.

| | Missed, visible 0.5 s | Missed, 1 s | Missed, 2 s or more | Delay (visible 2 s) | Wire KB/min |
| --- | --- | --- | --- | --- | --- |
| Snapshot tool, 1 image/s | 50% | 0% | 0% | 444 / 939 ms | 2,353 |
| Realtime video, host samples 1 image/s | 50% | 0% | 0% | 437 / 937 ms | 7,868 |
| Snapshot tool, every 5 s | 90% | 80% | 60% at 2 s, 40% at 3 s, 0% from 5 s | 742 / 1,739 ms | 474 |
| History tool (2 images/s kept by the server), every 5 s | 0% | 0% | 0% | 2,241 / 4,543 ms | 4,053 |
| Event when the server recognises the truck, then one image | 0% | 0% | 0% | 6 / 8 ms | 557 |
| Snapshot tool, 10 images/s | 0% | 0% | 0% | 48 / 98 ms | 23,525 |
| Realtime video, every frame reaches the host | 0% | 0% | 0% | 3 / 4 ms | 7,868 |

- **What a model misses depends on how many images it takes, not on how they arrive.** At equal rates, polling
  and realtime missed exactly the same share. Google's Live API takes at most
  [one frame a second](https://ai.google.dev/gemini-api/docs/live-api/capabilities).
- **"It misses what happens between snapshots" is not a limit of tools.** A tool can return what was recorded
  since the last call. What it cannot do is be both complete and quick at a low polling rate.
- The host can do the polling. That costs no model turns, but no MCP feature tells a host that a tool should be used this way.
- With this footage, realtime used less data than polling above about 3 images a second, and more below that.
- The Event needs a server that already knows what to look for. "Tell me when anything odd happens" does not fit.

### 2. Shared control

A scripted person signs in, types, opens a dialog for 0.3 s and selects trains in a shared page: 31 changes in about
20 seconds. All pushed states are limited to two a second. This table is with an 80 ms round trip.

| | Works without an App | Delay to the host | View out of date | Requests/min | Wire KB/min |
| --- | --- | --- | --- | --- | --- |
| State tool, every 2 s | yes | 1,022 / 1,949 ms | 60% | 30 | 37 |
| State tool, every 10 s | yes | 4,775 / 9,488 ms | 86% | 6 | 8 |
| Event with the state in it | yes | 161 / 531 ms | 14% | 0 | 27 |
| Event for every change, no limit | yes | 41 / 43 ms | 7% | 0 | 54 |
| Resource subscription, then a read | yes | 216 / 526 ms | 18% | 47 | 72 |
| App with `ui/update-model-context` | **no** | 161 / 531 ms | 14% | 0 | 13 |
| Realtime observations | yes | 154 / 522 ms | 14% | 0 | 16 |

- With an App, `ui/update-model-context` matches realtime. Without one, an Event does.
- At two updates a second, half the individual states were never seen by any pushed arm, realtime included. If a brief dialog
  matters, send an Event for every change: it missed none.
- **A model that works in turns gains almost nothing from any kind of push over checking at every turn.** With 5-second
  turns, the median delay was 2.5 to 2.7 s for every pushed state and 2.5 s for a state tool called every 5 seconds. Push helps
  a model that does not know to check, and any push will do.
- **The person's input.** Key presses at 50 a second arrived in about 41 ms both ways. A tool call used 985 bytes a key and
  realtime 49. When calls overlapped, 15 of 500 arrived out of order and the slowest 5% took about 200 ms. That is a real
  advantage for a view that streams input, but an App's own connection already has it.

### 2b. Live state with no App, no media and no input from a person

This is the comparison the proposal had missed. The subscription uses `subscriptions/listen`, the server
coalesces, the host reads once for each notification, and a read that a newer one overtook is dropped. The state is
548 characters. Delays are medians to the host.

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

- **Delay:** on localhost all are within a few milliseconds. With network delay the subscription costs one more round trip.
  Once changes come faster than the two-a-second limit, that limit hides the difference.
- **Missed or stale state:** no arm failed to reach the latest state. At one change a second and 80 ms, the host's view was
  out of date 13% of the time with a subscription and 4% with an observation. For a model that takes in new content every
  2 seconds, that becomes 77% and 73%.
- **Requests:** one read for each update, so at most about 120 a minute with the limit. Observations and Events need none.
- **Bytes for each update:** about 1,800 for a subscription, 870 for an Event and 635 for an observation. At two a second
  that is 214, 104 and 76 KB a minute.
- **An Event that carries the state is as fast as an observation at every rate and delay**, so even the extra round trip
  can be avoided today. It lacks an agreed payload that a host can hand to any model. A subscribed resource already has one.
- Because of the two-a-second limit, a subscription or Event with no limit is *faster* than an observation above two changes a second.

The largest median penalty was 600 ms: a 200 ms round trip, one change every 5 seconds, and a new connection for each read.
With the connection reused it would be 200 ms.

### 3. Listening

About 14 seconds of generated "speech" with 24 words at known times. Every arm gets the same Opus packets and uses the same
recogniser, which itself needs 40 ms of silence to end a word. This table is on localhost.

| | Delay from the end of a word | Back before the user stopped | Requests/min | Wire KB/min |
| --- | --- | --- | --- | --- |
| Whole recording to a tool | 7,382 / 13,436 ms | 0% | 4 | 245 |
| 1 s chunks to a tool | 532 / 992 ms | 96% | 62 | 304 |
| 500 ms chunks | 334 / 527 ms | 98% | 122 | 364 |
| 250 ms chunks | 195 / 282 ms | 100% | 242 | 483 |
| 100 ms chunks | 102 / 146 ms | 100% | 603 | 838 |
| Realtime, unpaced replies | 57 / 69 ms | 100% | 0 | 361 |
| Realtime, observations | 61 / 307 ms | 99% | 0 | 361 |

- **"Results arrive only after the user stops" is true for one upload and false for chunks.**
- For the same data, realtime is about 275 ms faster than chunks. With an 80 ms round trip, chunks took about 80 ms longer; realtime
  audio should take about 40 ms longer, but we calculated that and did not measure it.
- No existing feature tells a host to stream a microphone into a tool like this. That is a missing convention, not a missing ability.
- **Observations are a poor fit for transcripts.** Each one repeats everything so far (1,906 characters against 131), and the
  two-a-second limit raised the 95th percentile from 69 to 307 ms.

### 4. Threshold alert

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

Events win, as expected. Realtime can recover the lost alert only by repeating recent ones in its state, which rebuilds part of Events and
used 3.6 times the text. The 2 ms difference means nothing. After an outage, Events took up to 3.6 s to deliver a new alert, because the
SDK waits before it reconnects. Our realtime and subscription clients retry every 0.5 s, so do not compare those delays.

## What this contradicts in the proposal

Rows are from "The gap" and "Why not extend another feature?".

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

## Run it

Needs Node 20 or later, pnpm, and `ffmpeg` with `libvpx`. No keys, and nothing leaves the machine.

```sh
pnpm install
pnpm --filter @mcp-realtime/ext-realtime build
pnpm evidence                       # everything, about 17 minutes
pnpm evidence live-state            # one task: watching, shared-control, live-state, listening, alert
pnpm evidence listening --runs 1    # one repeat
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
stand-in for the API. Neither says anything about a real model, so the claim that a live model can watch a remote MCP feed is **still unproven**.

## Limits

- **The machine was busy.** Other builds and browser tests ran at the same time. CPU load was recorded only for listening and
  alerts: 29 to 37% of 14 cores. For the first three tasks we have only the timer lateness, whose 99th percentile was at most 4.1 ms in any
  run of any task, and the spread: subscription medians at 80 ms stayed within 123 to 127 ms over five runs. No verdict rests on a difference under 40 ms.
- The first three tasks ran on commit `e04643e`, before a rebase. It has the same test code as `1ee0dfa`. Later changes to the realtime package
  affect a log line and how callers are identified, not what is measured here.
- No bandwidth limit, jitter or packet loss. WebRTC is built for poor networks and could do better there. The added delay does not apply to WebRTC.
- No audio from server to host, no spoken conversation, no real speech, and no speech or vision model.
- Video and audio were encoded before the test. Decoding video took under 1 ms a frame and is not in the delays.
- One video size (640x360, 10 frames a second, 1 Mbit/s), one state size (548 characters) and one author.
- stdio, several server instances, webhooks and many simultaneous users were not tested.
- Events are marked experimental in the SDK, so hosts may not support them yet.
