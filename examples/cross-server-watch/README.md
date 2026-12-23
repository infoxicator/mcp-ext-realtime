# Three servers, one question

A press shakes for a moment, a light comes on, and its sound changes. *Did the vibration start before the light, what changed in the sound, and what should we report?* No single server can answer that. Three independent MCP servers each know a part, and only the host has all of it.

The host has no UI: no MCP App, no iframe and no browser. A model asks it to follow live sources, looks back at what they sent, and reports an incident with an ordinary MCP tool.

```bash
pnpm install && pnpm build:ext     # once. Also needs ffmpeg
pnpm cross-server                  # about 20 seconds, no API key
```

It prints each consent, each tool call, the answer, what the maintenance server has afterwards, and what really happened. Everything the model received, with the pictures, is saved in `out/` as JSON and as a page.

**The default "model" is a script** ([stand-in.ts](src/stand-in.ts)), so that everyone gets the same result. It receives what a model would, no more. To use a real one, set its key and name the provider. It then receives the pictures and numbers, and you pay for it:

```bash
OPENAI_API_KEY=… pnpm cross-server --provider openai      # or anthropic, gemini
```

**No real model has been run on this yet**, because no key was available. The code is the browser host's own ([agent-providers.ts](../realtime-host/agent-providers.ts)), but this use of it is untested.

| Also | |
| --- | --- |
| `pnpm cross-server --kind light-first --seed 3` | Another incident. The names are in [world.ts](src/world.ts) |
| `--ask` | Decide yourself about each source and each report |
| `--refuse press-camera`, `--stop press-camera` | Refuse a source, or stop it half way |
| `pnpm cross-server:compare` | The comparison below, one of each incident. Add `--full` for all 96 |
| `pnpm --filter @mcp-realtime/cross-server-watch serve` | Only the servers, for your own MCP client. Add `--every 60` to have the incident come again every minute |
| `pnpm cross-server:chat` | The same in the browser host's chat, see below |
| `pnpm test:cross-server` | The tests |

### In the chat

`pnpm cross-server:chat`, then open <http://localhost:8290>. The servers have no MCP App, and the chat needs none.

1. Say *Follow the live sources of the press.* The host asks about each one. Or press **Follow** under **Feeds**.
2. Wait until a light comes on in the picture, and a few seconds more. It comes every 40 seconds.
3. Ask *Did the vibration start before the light, what changed in the sound, and what should we report?*

Open a "The model received" line to see exactly what it got, with the pictures. Without a key, **Mock** is the script, and its answers say so. For a real model, choose a provider and set its key.

To see the two ways to give a model live state, press **Compare** next to a source under **Feeds**, as with the other example servers. It opens that one source, and shows its subscribed resource and its observations next to each other, below the video and beside the chat.

The browser host now follows several sources at once ([followed.ts](../realtime-host/src/followed.ts)) and offers the model the same tools as the headless host, from [the same code](src/host/tools.ts). This is apart from the one source that a user has open. Three things differ from the headless host: it takes pictures only while the tab is visible, its sound times can be off by about 60 ms more, and, as before, the chat does not ask before a tool changes something.

## How it works

| Server | Knows only | Live source | Ordinary MCP |
| --- | --- | --- | --- |
| `press-camera` | pictures and sound | camera (WebRTC, VP8, 10 a second), microphone (WebRTC, Opus) | `camera_pictures`, `machine_sound`, an Event when the lamp changes, state resources |
| `press-vibration` | vibration, 100 times a second | vibration (WebSocket) | `vibration_history`, an Event above a limit, a state resource |
| `press-maintenance` | the log, and the guide for what to report | none | `maintenance_log`, `report_incident`, `list_incidents`, `withdraw_incident` |

- **Separate for real.** Three processes, each with its own port, clock and part of the settings. None has another's address or data. What really happened is known only to the scorer. [Tests](test/separation.test.ts) check this.
- **The host is generic.** It has no word for this machine. It keeps 30 seconds of each followed source and offers the model `live_sources`, `follow_source`, `stop_source`, `look_back` and `wait`, next to the servers' own tools.
- **The model does not get every frame.** `look_back` spreads at most 20 pictures or 100 measurements over the time asked for. The model asks again for a shorter time where something changed.
- **Each time has an uncertainty.** The host asks each server for its clock, puts all times on its own, and says how far they can be off (`plusMinusMs`). It lists times for which nothing came (`missing`), so a gap is not taken for silence.
- **Sound is given as numbers**, because most models that use tools take no audio: level, main tone and how much it knocks, every 250 ms.
- **Consent is for each source.** Refusing or stopping one leaves the others, and deletes what was kept of it.
- **Actions are guarded by the server.** A report needs the revision of the log it was based on and evidence less than a minute old. It is tied to the account that made it, can be withdrawn, and only adds to a list in memory.

What the model gets from one `look_back`, shortened:

```json
{"source":"press-vibration","status":"live","times":"host clock","plusMinusMs":1,"unit":"mm/s","partMs":167,
 "columns":["start","peak","mean"],"parts":[["…:43.059Z",1.07,0.86],["…:43.225Z",1.04,0.81]]}
```

## What we found

96 incidents: nine kinds, among them both orders, two starts between the same two pictures (the right answer is "unknown"), a quiet machine, planned work, and a light that the server was not told about. Every way of delivery ran at the same time on the same incident. Full tables: [results/full.md](results/full.md), raw data: [results/full.json](results/full.json).

**Right order and right report**, out of the number in the heading. "Report" is what the maintenance server had at the end.

| | Good conditions, 36 | Clocks wrong, 12 | Late data, 12 | 3 s without network, 12 | Servers keep only 3 s, 12 |
| --- | --- | --- | --- | --- | --- |
| Realtime, history at the host | 36 | 12 | 10 | **0** | 12 |
| Tools polled every 2 s, history at the host | 36 | 12 | 10 | 12 | 12 |
| Subscribed state, history at the host | 33 | 11 | 6 | **0** | 12 |
| Tools that read the servers' history | 36 | 12 | 11 | 12 | **0** |
| Events, and the servers' history | 36 | 12 | 11 | 12 | **0** |
| Events, taking silence for "nothing happened" | 32 | 12 | 12 | 12 | **0** |
| Realtime, history at the host and the servers | 36 | 12 | 11 | 12 | 12 |

With the camera refused (12 more), all of these said "unknown" and reported as the guide says.

1. **For a question about the past, realtime was no better than today's MCP.** Reading the servers' history, or polling into a history at the host, was as good. What mattered was that someone kept the data, with the time it was captured.
2. **Realtime alone does not survive a lost connection.** What was sent meanwhile is gone. The answer was then "unknown", never wrong, because the host listed the gap. Adding the servers' history tools fixed all 12 cases. That cost about 500 KB for the question after a loss, and 2 KB when nothing was missing.
3. **Server history alone fails when the server keeps too little.** The host cannot see that beforehand.
4. **The clock matters more than the transport.** With the same realtime data, believing wrong server clocks gave the wrong order twice and was right in 7 of 12. Using arrival times was right in 24 of 36 even in good conditions, because uneven arrival looks like gaps. Measuring the clocks gave 12 of 12.
5. **Buffering and sampling matter too.** With only the newest picture and sound, or 4 seconds of history, almost nothing could be answered: the question came later. One picture a second could not settle starts 0.4 s apart in 3 of 4 cases. Neither could subscribed state.
6. **An Event is only as good as what the server looks for.** Taking silence for "nothing happened" gave the wrong order in all 4 incidents with the other light. Looking at the history when no Event comes fixed it.
7. **Late data makes a quiet machine uncertain.** The host said "unknown" in 2 of 3 quiet incidents, because the newest measurements had not come. We think that is right, though it is scored as a miss.

### Keeping watch

The time from the first sign to the model's turn depends on what wakes it, not only on the transport:

| | Median | Worst | Right reports, of 96 | Tokens, estimate |
| --- | --- | --- | --- | --- |
| Events | 75 ms | 159 ms | 87 | 2,200 |
| Realtime, the host notices something unusual | 80 ms | 1,591 ms | 90 | 3,900 |
| Polled every 2 s, the host notices | 1,078 ms | 3,343 ms | **96** | 4,000 |
| Realtime, a turn every 3 s | 1,466 ms | 2,483 ms | 90 | 7,300 |
| Servers' history, a turn every 3 s | 1,494 ms | 2,492 ms | 88 | 7,500 |

Times are in good conditions. Realtime was slow when the light came first, because the host does not look at pictures by itself. Its 6 misses were all cautious reports after a lost network. Here realtime has one real advantage: the host can notice something that the server has no Event for, almost at once. **The reports themselves came about as fast in every way** (medians 1.8 to 2.9 s after the last sign), mostly because the script waits 3 seconds to see the whole incident.

All five watchers were refused once in each of the 4 incidents with planned work, because the log had changed. All then read it again and reported nothing.

### What it costs

For 11.5 seconds and one question, in good conditions:

| | Received while following | Received to answer | HTTP requests to follow | Tokens, estimate | Agreed outside MCP |
| --- | --- | --- | --- | --- | --- |
| Realtime | 747 KB | 0 | 10 | 4,400 | How data says when it was captured, how to compare clocks |
| Polled tools | 918 KB | 0 | 33 | 4,400 | For each source: which tool, its cursor, where the times are |
| Subscribed state | 225 KB | 0 | 90 | 5,200 | The names of the time fields in the state |
| Servers' history | 10 KB | 507 KB | 6 | 4,200 | None in the host. The model reads the descriptions and does the clock arithmetic |
| Events and history | 17 KB | 791 KB | 10 | 2,600 | None in the host, the same |

Realtime sends everything whether or not anyone asks. Without a question, server history costs almost nothing. The difference between 747 and 918 KB is mostly the format: Opus and VP8 against WAV and JPEG. Tokens are the same for realtime and polling, because the host shows the model the same thing.

## What it means for the proposal

These are options for the working group, with what we saw. None is settled.

- **Say when data was captured, and let the host compare clocks.** Without that, two sources cannot be put in order. We used a private `timed-data` interaction ([timed.ts](src/timed.ts)): a ping, a time for each batch, and which moment an RTP timestamp stands for. Tools and Events need it as much, so it may belong outside realtime.
- **Say what a source remembers.** A host could then choose between following and asking later. Today it cannot know that a server keeps 3 seconds.
- **Say how to fill a gap.** Either the connection resumes, or the source names the tool that has its history. Here the model had to find that tool by its description.
- **Consent.** A source can be refused or stopped by itself. For tools and Events, the host had to be told which ones belong to the camera.
- **Do not present realtime as the way to answer "what happened?"** Its case here is noticing without a detector on the server, and only with a history at the host.

## Limits

- **The answers come from a script.** It always looks closely and calculates correctly. A real model may not, above all where it must do the clock arithmetic itself (servers' history and Events). That could change the ranking.
- **We did not test a live model** that hears and sees all the time. That is where realtime may gain most.
- The pictures and sounds are simple and synthetic. The order can be found in them by design.
- Everything ran on one computer. The network was cut, never slow. For WebRTC the host discarded the packets, so the peer itself did not see a cut.
- The computer was busy with other work. 13 runs were repeated because they failed or timers ran more than 60 ms late. That is decided without looking at the answers. How badly arrival times do depends on that load.
- With 12 incidents for each bad condition, a difference of one or two means nothing.
- In the comparison above, the realtime sources send only timed data, no observations, so that nothing is sent twice. The contract says that they should. `cross-server:chat` and `serve` do send them.
- **werift 0.22.9 drops some video packets for good.** It takes an RTP packet for STUN when its size less 20 equals its sequence number. We avoid it by counting from 2000 ([camera.ts](src/servers/camera.ts)). The [evidence](../../evidence/README.md) code counts from 0, so its video could lose packets this way too. We did not check that.
