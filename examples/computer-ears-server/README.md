# Computer Ears (`computer-ears-server`)

> **Port:** `3114` · **Transport:** WebRTC (`Opus` audio, no MCP App UI) · **Source:** `computer-audio` (`server-to-host`) · **State Resource:** `computer-ears://state`

Lets an agent hear what an app on your computer plays: live, or as clips from a tool. No virtual cable, no driver and no change to your sound settings.

![Computer Ears in the MCP Realtime Host Playground](../../docs/screenshots/computer-ears-server.png)

## The Use Case

> be @xQc<br/>
> -wants a pc audio app<br/>
> -sees it's paid<br/>
> -one-shots a replacement with claude instead<br/>
> indie devs are offically cooked 💀
>
> — [@manyfacedqod on X, 25 December 2026](https://x.com/manyfacedqod/status/2136481524178629016)

An agent that controls a computer, such as OpenAI's Skydive, sees the screen and [hears the microphone](https://learn.chatgpt.com/docs/features/skydive.md). It does not hear the computer. The post's two screenshots show two ways around that:

| | How the agent hears | What is missing |
| --- | --- | --- |
| **[Ears](https://github.com/zootzootzoot/ears)**, the paid app | An MCP server. A plugin in a music program copies the sound, and a `listen` tool returns clips of exact bars, with a spectrogram and measurements | Not live: the agent hears a passage after it was played. Music programs and files only |
| **Relay**, the replacement | It appears to mix the computer's sound into the microphone that Skydive listens to | The agent cannot tell your voice from a video. Relay itself warns: *"Skydive can act on speech from your computer"* |

This example gives the computer's sound **a source of its own**. A host can show it, ask about it, pause it, and keep it apart from your voice.

*What we know of Ears is from its documentation, and of Relay only from the screenshot. We ran neither. This example has none of their code, and does not connect to Skydive, which has no public API that we could find.*

## How It Works

```mermaid
flowchart LR
  App["An app on this Mac"] --> Tap["Core Audio process tap\n(mac/ears.swift)"]
  Player["Demo player\n(any computer)"] --> Server
  Tap --> Server["computer-ears-server (:3114)\nlast 30 s, in memory"]
  Server -->|"WebRTC audio + state"| Host["MCP Realtime Host"]
  Server -->|"record_app: WAV clips"| Model["Model / Agent"]
  Host --> Model
```

| Tool | What it does |
| --- | --- |
| `list_apps` | Lists the apps that have sound open, and which play now |
| `open_ears` | Refers the host to the live sound of one app |
| `record_app` | Records a clip. With `after` from the previous result, it returns everything since, without a gap |
| `control_player` | Plays or pauses the demo player |

The **demo player** needs no Mac and no permission. Its tune starts to crackle 8 to 16 seconds after it starts to play. Nothing says so in words: the agent has to hear it, and pause it.

## How to Run

```bash
pnpm build:ext
pnpm ears          # the apps on this Mac, and the demo player
```

For the Host Playground, run everything with `COMPUTER_EARS_APPS=1 pnpm start`, open **http://localhost:8080**, and ask for an app, or in Mock mode type `open_ears {"app":"Spotify"}`. A plain `pnpm start` offers **only the demo player**.

Real apps need macOS 14.2 and Apple's command line tools. macOS may ask whether your terminal may record system audio. If you only get silence, look at **System Settings > Privacy & Security > Screen & System Audio Recording**.

```bash
pnpm cli --url http://localhost:3114/mcp --source computer-audio --duration 5
pnpm cli --url http://localhost:3114/mcp --call record_app --args '{"app":"Spotify","seconds":3}'
```

- **A host in a browser plays the sound again.** Turn its **Sound** off, or you hear it twice.
- **`Everything` leaves browsers out,** because the host's own sound would come back in a loop. To hear a browser, ask for it by name and turn the host's sound off first.
- An app that is restarted has to be opened again.

### In ChatGPT Voice

With `pnpm chatgpt --computer-sound`, the [Chrome extension](../../extensions/chatgpt-channels-polyfill/README.md#computer-sound) lets ChatGPT Voice hear an app live. There the sound is mixed into your microphone's line, as Relay appears to do, because ChatGPT has no other place for it. So ChatGPT cannot tell it from your voice.

## Privacy

- **Real apps are off** until you start the server with `pnpm ears` or `COMPUTER_EARS_APPS=1`.
- **It records only while someone listens,** and up to 10 seconds after a clip so that the next can follow. It keeps 30 seconds in memory, and writes nothing to disk.
- **A yes to one app stays with that app.** Another app ends the connection, so the host has to ask again. The hosts here show which app was asked for.
- **`record_app` does not go through that question.** Your host's own approval of tool calls is all that guards it.
- **Websites and other browser extensions are refused.** Any page can send requests to `localhost`, so the MCP SDK answers other origins with a 403, and a test checks it. Only this repository's extension may connect. Other programs on your computer can still use it.
- It listens on `127.0.0.1` only, and [`pnpm chatgpt`](../chatgpt-gateway/README.md) never offers it at its public address.

## Show the Comparison

```bash
pnpm ears:compare       # about 35 seconds
```

A scripted listener has to pause the player once it crackles. This is the time from the first crackle to the pause, median / slowest of 12 runs on one computer:

| | It answers at once | It needs 2 s to answer |
| --- | --- | --- |
| **Live** | **0.19 / 0.25 s** | **2.19 / 2.24 s** |
| 0.5 s clips | 0.45 / 0.89 s | 3.03 / 3.77 s |
| 1 s clips | 0.97 / 1.32 s | 3.29 / 4.15 s |
| 3 s clips | 2.07 / 3.19 s | 4.06 / 5.18 s |
| 8 s clips | 4.03 / 8.09 s | 6.01 / 10.08 s |

- **Live was soonest, and steadiest.** Half-second clips took about 0.3 s longer, or 0.8 s when each turn takes 2 s, because a clip has to wait for the turn before it.
- **Short clips cost turns.** The agent took a turn for each clip, about 18 of them in 9 seconds, and all but the last found nothing.
- **How clips are made matters more.** In our first version, a clip did not include what played while the agent was thinking. In that version, half-second clips took 29 s when each turn took 2 s.

**What it does not show:** a real model. The listener is a script that finds sharp noises, so this says how soon the sound gets there, not whether a model notices it. The [raw numbers](results/compare.json) are in the repository.

## How to Test

```bash
pnpm test:ears
```

On a Mac, one test plays a quiet tone with `afplay` and hears only that program.

## Why Not a Tool, an Event, or an App?

### For realtime (Pros)
- **Reacting to a moment:** "stop when it distorts", or following a game or a call. The agent does not have to keep asking.
- **A source of its own:** the host knows that this is the computer and not the user, and can ask, show it and pause it. Mixed into a microphone, none of that is possible.

### Against (Cons)
- **For mixing music, clips are probably better.** An agent can hear the same bars again and compare before and after, as Ears does.
- **Half-second clips were only 0.3 s behind,** with tools that exist today.
- **A separate source is only half the answer.** The live voice APIs we read treat all sound as the user. The state says that this is not the user, but nothing enforces it, so give a model that hears your computer no tools with consequences.
- **Few models get the sound in our playground.** Only Gemini Live does, and only while the microphone is off. The playground does not pass a clip's sound to models at all. We tried the live sound once by hand: with a browser's sound, the consent question named the app and the model heard it. We did not measure how well, and did not try clips with a model.
