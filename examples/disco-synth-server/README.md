# Disco Studio (`disco-synth-server`)

> **Port:** `3109` · **Transport:** WebSocket (`/realtime/ws`) · **Source ID:** `disco-synth-studio` · **State Resource:** `disco://studio/state` · **MCP App:** `ui://disco-synth/mcp-app.html`

A shared four-bar disco groove and live 3D studio where the **server owns the musical clock**. Each connected MCP App synthesizes audio locally with **Web Audio** inside its `connect-src 'none'` sandbox. The studio server exchanges musical state, beat pulses, and queued bar-boundary transitions with the host.

![Disco Studio with the Neon Tunnel scene](../../docs/screenshots/disco-synth-server.png)

## How It Works

```mermaid
flowchart LR
  Clock["Server Musical Clock\n(4-bar progression + transition queue)"] <--> Server["disco-synth-server (:3109)"]
  Server <-->|"WebSocket /realtime/ws (beat sync + patches)"| Host["MCP Realtime Host"]
  Host <-->|"postMessage"| App["Sandboxed Web Audio Synth & 3D Visuals\n(connect-src 'none')"]
  Model["Model / Agent"] -->|"disco_get_state / disco_apply_patch"| Server
```

### Tools

| Tool | What it does |
| --- | --- |
| `open_disco_studio` | Opens the App (`ui://disco-synth/mcp-app.html`) and returns the current groove + realtime reference |
| `disco_get_state` | Returns the groove, exact parameter values, and the bar & beat playing now |
| `disco_apply_patch` | Changes tempo, chords, stems, melody, effects, visuals, or a whole preset atomically |

### Musical Clock & State Model

- While playing, chord and preset changes are queued for the **next bar**, play/pause applies immediately, and other changes start at the **next beat**. Tool results say whether a change was applied immediately or queued (and from which bar).
- A change takes the groove `revision` the model last saw and is refused if someone else changed the same setting after that.
- **The state** lists the tempo, chords, stems, effects, what is queued, and the changes of the last five minutes with who made them. It intentionally leaves out the bar and beat playing now (which would churn state constantly and add nothing new). The resource `disco://studio/state` and the observations on `disco-synth-studio` carry the exact same text. Everyone who can reach the server shares one groove.

## How to Run

### Standalone

```bash
pnpm build:ext && pnpm disco
```

Or run with every demo using `pnpm start`. Open **http://localhost:8080** → **Feeds** → **Disco Studio**, and press **Start Audio**.

Use **Speaker volume** to adjust or mute your playback. It applies to your studio view.

### Let ChatGPT Voice hear the groove

> [!WARNING]
> **Not working in ChatGPT yet.** Disco Studio's music did not work when tested in the real ChatGPT, and the cause is not known yet. The automated check passes, but it uses a stand-in for chatgpt.com. Until this is fixed, use the [test host](#standalone). The steps below are how it is meant to work.

Open Disco Studio in ChatGPT using the [MCP Channels extension](../../extensions/chatgpt-channels-polyfill/README.md). Connect the App, press **Start Audio**, and start a ChatGPT Voice call. Choose **Share live music with Voice** in the MCP Channels panel. The extension sends the studio mix even when your speakers are muted. Use **Stop sharing music** to end the stream while staying in the call. Pausing or disconnecting the source in the panel also ends sharing.

### Try a Multi-Change Prompt

Ask a model for several musical changes in one prompt (or in zero-key Mock mode, type `disco_apply_patch {"bars":["Dm7","Dm7","Fmaj7","G7"],"bpm":124}`):

> *"Switch to phaser organ, add tambourine, and play D minor 7 for two bars, then F major 7, then G7."*

It applies the whole patch cleanly via `disco_apply_patch`. Both `disco_get_state` and `disco_apply_patch` also work without opening a realtime source:

```bash
pnpm cli --url http://localhost:3109/mcp --call disco_get_state
```

## Show the Comparison

1. Press **Start Audio**, then choose two presets a few seconds apart (with **Compare** open in the Host Playground or `--compare` in the CLI). Each preset produces one update when it is queued and another when it starts.
2. Mute and unmute stems as fast as you can. Both subscribed resources and observations coalesce to **at most two updates a second**, and end with the exact same mixer state.
3. Ask the model: *"Switch to phaser organ, add tambourine, and play D minor 7 for two bars, then F major 7, then G7."*

## How to Test

```bash
# Unit and integration tests
pnpm test:disco

# Full WebSocket smoke test on port 13109 (run `pnpm build:demos` first)
pnpm smoke:disco
```

## Existing MCP Features or Realtime?

| Part | What it gives this demo |
| --- | --- |
| **Only tools** | A model can read and change the groove, and learns when a change will be heard. |
| **Resource subscription** | The host hears when a queued change starts and when someone else changes the groove. No App needed. |
| **Events** | Not used. *"The user pressed Play"* could be one, but the latest groove is what matters. |
| **App** | The controls, the sound, and the visuals. Alone, it could play a groove that it reads from time to time, but not in time with other listeners. |
| **Realtime connection** | Carries the clock on every beat, so that all listeners play together, and the state as observations. |

### For realtime here (Pros)
- A beat at 160 BPM lasts **375 ms**. The App needs the clock on time, and tool calls or subscriptions at two updates a second cannot give it.
- Observations share the connection that the App already uses.

### Against (Cons)
- The clock is for the App, not the model. The model changes the groove a few times a minute, and a tool call or a subscription is quick enough for that.
- One person listening alone needs no server clock.

## Stage rendering

The App bundles [Three.js (MIT)](THREE-LICENSE.txt) and builds all geometry and shaders locally. No remote models or textures are required. The four scenes use an octagonal tunnel, concentric rings around the mirror ball, a wireframe planet and star grid, or a triangular laser fan. The original canvas visualizer remains available when WebGL 2 is unavailable.

The same fractional sixteenth-note clock that drives the deck sets the dancers' steps and a four-bar camera arc. Kick hits light the tiles, bass moves the speaker cones and hips, claps lift the arms, and tambourine accents pulse the mirror ball. The chord root shifts the floor pattern, with chords and lead notes lighting the portals. Effects and measured energy shape the haze. Reduced motion holds the camera, poses and light sweeps steady while the transport continues.
