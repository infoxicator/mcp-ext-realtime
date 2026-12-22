# Disco Studio

A shared four-bar groove on port 3109. The server owns the musical clock. Each App makes the sound itself with Web Audio, so only
notes and settings travel, not audio.

Run it with `pnpm build:ext && pnpm disco`, and its tests with `pnpm test:disco` and `pnpm smoke:disco`.

| Tool | What it does |
| --- | --- |
| `open_disco_studio` | Opens the App and returns the groove |
| `disco_get_state` | Returns the groove, exact values and the bar and beat playing now |
| `disco_apply_patch` | Changes tempo, chords, stems, melody, effects, visuals or a whole preset |

Changes start on a beat or a bar, so the result says either that the change was applied, or that it is queued and from which bar.
A change takes the groove revision the model last saw. It is refused if someone else changed the same setting after that.

**The state** lists the tempo, chords, stems, effects, what is queued, and the changes of the last five minutes with who made them.
It leaves out the bar and beat playing now, which would change it all the time and say nothing new. The resource
`disco://studio/state` and the observations on the `disco-synth-studio` source carry the same text. Everyone who can reach the
server shares one groove.

## Existing MCP features or realtime?

| Part | What it gives this demo |
| --- | --- |
| Only tools | A model can read and change the groove, and learns when a change will be heard. |
| Resource subscription | The host hears when a queued change starts and when someone else changes the groove. No App needed. |
| Events | Not used. "The user pressed Play" could be one, but the latest groove is what matters. |
| App | The controls, the sound and the visuals. Alone, it could play a groove that it reads from time to time, but not in time with other listeners. |
| Realtime connection | Carries the clock on every beat, so that all listeners play together, and the state as observations. |

**For realtime here:** a beat at 160 BPM lasts 375 ms. The App needs the clock on time, and tool calls or subscriptions at two updates
a second cannot give it. Observations share the connection that the App already uses.

**Against:** the clock is for the App, not the model. The model changes the groove a few times a minute, and a tool call or a
subscription is quick enough for that. One person listening alone needs no server clock.

## Show the comparison

1. Press **Start Audio**, then choose two presets a few seconds apart. Each one is an update when it is queued and another when it starts.
2. Mute and unmute stems as fast as you can. Both ways send at most two updates a second, and end with the same mixer.
3. Ask the model: "Switch to phaser organ, add tambourine, and play D minor 7 for two bars, then F major 7, then G7."
