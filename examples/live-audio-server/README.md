# Live Audio (`live-audio-server`)

> **Port:** `3111` · **Transport:** WebRTC (`Opus` audio, no MCP App UI required) · **Sources:** `motor-sound` (`server-to-host`), `microphone-input` (`host-to-server`) · **State Resources:** `live-audio://motor`, `live-audio://microphone`

Two bidirectional live audio sources — one in each direction — with **zero API keys, zero downloads, and no MCP App iframe**. Because neither source needs custom HTML UI, the Host Playground renders the audio controls right in the LiveBar alongside the server's live text state.

![Live audio motor sound running in the MCP Realtime Host Playground](../../docs/screenshots/live-audio-server.png)

## How It Works

```mermaid
flowchart LR
  subgraph Server["live-audio-server (:3111)"]
    Motor["Synthesized Motor (Opus RTP)\nKnocks above 2400 rpm"]
    Mic["Voice Pitch/Level Detector\n(+ optional local whisper.cpp)"]
  end

  Motor -->|"WebRTC audio (server-to-host)"| Host["MCP Realtime Host"]
  Host -->|"WebRTC audio (host-to-server, explicit consent)"| Mic
  Server -->|"live-audio://motor & microphone OR observations"| Host
  Model["Model / Agent"] -->|"set_motor_speed, record_motor_clip, start_listening"| Server
```

### Sources & Tools

1. **Motor sound (`motor-sound`, `server-to-host`):** Plays a procedurally synthesized motor over WebRTC Opus. Above **2400 rpm**, the motor starts to **knock**. The text state reports the RPM but *never* mentions the knock — the model has to hear it.
2. **Microphone (`microphone-input`, `host-to-server`):** Receives the user's microphone audio (only after explicit consent in the Host UI) and reports live while they are still speaking. **By default it does not recognise words** — it detects voice activity from pitch and level, reporting speaking state, duration, and loudness (music or a steady hum can also count as voice). Without live audio, this server cannot hear the user.

| Tool | What it does |
| --- | --- |
| `listen_to_motor` | Returns motor state and a realtime reference to `motor-sound` |
| `get_motor_state` | Reads the motor's current RPM (its knocking condition can only be heard) |
| `set_motor_speed` | Sets the speed from `0` to `MAX_RPM` for everyone; reports whether it changed |
| `record_motor_clip` | Records a 2-second 16 kHz WAV audio clip (fallback for hosts without live audio) |
| `start_listening` | Requests the host to connect the user's microphone (`microphone-input`), gated by user consent |
| `get_listening_state` | Reads what the microphone has detected so far |

## How to Run

### Standalone

```bash
pnpm build:ext
pnpm --filter @mcp-realtime/live-audio-server start
```

Or run with the Host Playground (`pnpm start`) and open **http://localhost:8080** → **Feeds** → **Motor sound** or **Microphone**.

### Optional: Local Speech-to-Text (`whisper.cpp`)

To transcribe actual words instead of voice-activity pitch/level, point `LIVE_AUDIO_TRANSCRIBE` at any local CLI that accepts a WAV file path and prints text (for example `whisper-cli`):

```bash
LIVE_AUDIO_TRANSCRIBE='["whisper-cli","-m","ggml-tiny.en.bin","-nt","-np","-f"]' \
  pnpm --filter @mcp-realtime/live-audio-server start
```

The server invokes it roughly every two seconds while the user speaks, and once more on pause; temporary WAV recordings are deleted immediately when the process ends.

Each caller has one microphone session (opening another replaces it). Without authentication everyone is the same caller, so the server listens on loopback only (`LIVE_AUDIO_HOST` overrides the bind address).

### Headless CLI

```bash
# Count incoming Opus RTP packets/bytes and follow motor RPM state
pnpm cli --url http://localhost:3111/mcp --source motor-sound --duration 5

# Change motor speed via stateless tool
pnpm cli --url http://localhost:3111/mcp --call set_motor_speed --args '{"rpm":2800}'
```

## Show the Comparison

**To compare the subscribed resource with observations** (via **Compare** in the Host Playground or `--compare` in the CLI):
- **Motor sound:** Ask the model to set the motor to `2800` rpm, then back to `1000` rpm. The state updates with each change while you hear the motor knock and quiet down live.
- **Microphone:** Speak for about five seconds and stop. The state updates when you start, every two seconds while speaking, and when you stop.

## How to Test

```bash
pnpm --filter @mcp-realtime/live-audio-server test
```

## Why Not a Tool, an Event, or an App?

### Hearing the motor (`server-to-host`)
- **For (Pros):** The sound changes continuously while the speed changes, and a model that takes live audio can react to it immediately. A recorded clip has to be requested and misses what happens between clips.
- **Against (Cons):** The knock does not go away, so `record_motor_clip` answers *"does it knock?"* just as well. This demo shows that audio arrives, not that live streaming is strictly needed. Server-to-host sound was not benchmarked separately.

### Hearing the user (`host-to-server`)
- **For (Pros):** Results arrived about **60 ms** after a word over realtime, compared to **195 ms** when sending audio to a tool in 250 ms chunks. No existing MCP feature tells a host that it should stream a microphone to a tool or ask the user first.
- **Against (Cons):** Short chunks sent to a tool also give results while the user speaks, so what is missing is primarily a **convention / agreement** rather than a transport ability. *(Note: poor-network listening and spoken conversation were later measured in [evidence/README.md](../../evidence/README.md#6-listening-on-a-poor-network) — audio over WebSocket was fastest in 10 of 12 poor-network conditions and lost no words.)*

### Live state
- **For observations (Pros):** They arrive on the same connection that carries the audio, with no extra HTTP request.
- **Against (Cons):** A subscribed resource delivers the exact same text. Neither approach suits a long transcript well, because each update repeats the full state.

> All numbers are from the [evidence measurements](../../evidence/README.md), made with generated speech.
