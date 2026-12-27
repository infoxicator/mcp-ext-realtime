# Live Car Diagnosis (`car-telemetry-server`)

> **Port:** `3113` · **Transport:** WebSocket (`/realtime/ws`) + MCP Events, for comparison · **Source:** `car-telemetry` · **State Resource:** `car-telemetry://drive/state` · **MCP App:** `ui://car-telemetry/mcp-app.html`

You drive a car with a fault. The agent watches the engine 20 times a second, tells you what to do next, sees whether you did it, corrects you, and finds the fault. You can talk back at any moment.

It reads a **real car** through an OBD-II adapter, or a **simulated car** that you drive with the arrow keys.

![Chase camera with a live speed target and telemetry](../../docs/screenshots/car-telemetry-server.png)

**Why it only works while you drive.** Each fault shows only under its own conditions. A parked car hides nearly all of them, and two of them store the same code (`P0171`):

| Fault | Where it shows | Where it hides |
| --- | --- | --- |
| Air leak | Fuel trim is about +24% at idle | Almost normal at speed |
| Weak fuel pump | Fuel trim climbs to about +20% at full load | Normal at idle and at a steady speed |
| Slipping clutch | The engine speeds up more than the car does, at full load in third gear or higher | Everything else. No code |
| Ignition misfire | The engine speed drops 150 to 350 rpm for a moment, at high load | Idle and light load |
| Dead radiator fan | Coolant climbs past 103 °C when you stop after driving | Normal on the move |

## How It Works

```mermaid
flowchart LR
  Car["Real car\nOBD-II adapter (ELM327)"] -->|"Wi-Fi or serial"| Reader
  Sim["Simulated car\nwith a hidden fault"] -->|"the same ELM327 commands"| Reader
  Reader["car-telemetry-server (:3113)"] <-->|"WebSocket: 20 readings/s out, pedals in"| Host
  Host <--> App["Sandboxed App\nroad, instruction, live traces"]
  Host -->|"state twice a second, with every half second of the last 10 s"| Agent["Agent"]
  Agent -->|"car_coach_driver, car_give_diagnosis"| Reader
```

- The simulated car answers the same ELM327 commands as an adapter, so one reader ([`src/elm327.ts`](src/elm327.ts)) serves both.
- **What the agent gets** is text, twice a second at most: the values now, the engine light, its instruction and how long you have held it, when you pressed **I felt it**, and a table of the last ten seconds. Each line covers half a second and keeps the range and the biggest drop of the engine speed, so a misfire that lasts one reading is not averaged away.
- **What it does not get** is the gear, because OBD-II does not carry it, or the simulated car's fault. A gear change can look like a slipping clutch. Tell the agent when you changed gear.

| Tool | What it does |
| --- | --- |
| `car_open` | Opens the car in the MCP App and returns its state |
| `car_get_readings` | The state, with up to 60 seconds of readings |
| `car_coach_driver` | Shows the driver one instruction at once, with an optional target such as 80 to 101% load for 6 s. Also corrects or replaces the last one. Refused if it repeats the target that the driver is holding |
| `car_give_diagnosis` | One try for each car. Refused until the car has been driven |

## How to Run

```bash
pnpm install && pnpm build:ext && pnpm build:host
pnpm start        # everything, then http://localhost:8080 → Feeds → Live Car Diagnosis
```

### With a model

1. In **Settings**, choose a model and enter its key. Turn on **Let live changes start a turn**, and set **How often** to **One after another, while it changes**. Each turn is a paid request.
2. Open **Feeds → Live Car Diagnosis**, press **Ask the agent to find it**, click the road and hold `↑`. The engine is off until then, so that no fault shows before you drive. If live changes do not start turns yet, the chat offers to turn that on.
3. Talk to it while you drive. What you type interrupts what the model is doing. Try "that was a gear change" or "I'm on a hill".

| Key | |
| --- | --- |
| `↑` / `↓` (or `W` / `S`) | Accelerator and brake |
| `1` to `9`, `0` | Hold the accelerator still at 10% to 100% |
| `E` / `Q`, `A` | Gear up and down, automatic again |
| `F` or `Space` | "I felt it": marks the moment for the agent |
| `X` | "Can't do that now" |

### By voice

A driver cannot type or read a screen, so this is how it is meant to be used:

1. In **Settings**, choose **GPT-6.3 Astra Live** and enter an OpenAI key. Leave **Enable Mic** on. Turn on **Let live changes start a turn**, and set **How often** to **One after another, while it changes**. Each turn is a paid request, on top of the call.
2. Open the car, press **Start Call**, and say "Something is wrong with my car. Find out what, while I drive."
3. Drive, and talk. Say "that was a gear change", "there, I felt it" or "I can't do that here".

Two loops work at once, because no model answers fast enough for "keep it there… now let go":

| Loop | What it does | How fast |
| --- | --- | --- |
| **The agent, by voice** | Follows the car and stays silent. The voice speaks when there is a new step, a correction or a result | One model turn. In our check with 1-second turns, a correction came 1.5 s after the instruction, and "good, ease off" 2 to 2.5 s after the test was done |
| **The view, by tones** | A tone when you reach the target, rising ticks while you hold it, a low tone when you lose it, a chime when it is done | About 2 ms after the reading arrives. No model takes part |

- **You go first.** When you speak, the host stops what the agent was about to do and gives the voice the newest state. The agent goes on 1.2 s after your last word, and knows what you said.
- **A correction that comes too late is not spoken.** The agent can say "further" when you have just floored it. The server refuses an instruction that repeats the target you are holding, and the host has the voice say something only after the tool accepted it.
- **Tones** can be turned off. Leave **Read aloud** off in a call, or you hear everything twice.
- **Tested without OpenAI.** A stand-in played the voice service over a real WebRTC call in Chrome, and fixed rules played the model. How the real voice sounds, how soon it speaks and how it copes with road noise is not tested.
- **Gemini Live** takes calls too, but follows the car less closely: at most one turn every 10 seconds, and the voice speaks in each. It was tested only against a stand-in for Google's server. Text models such as Claude have no voice in the playground: turn on **Read aloud** to hear their instructions, and type to answer.

### With no key

A scripted mechanic with fixed rules, **not a model**, uses the same tools:

```bash
pnpm --filter @mcp-realtime/car-telemetry-server mechanic            # you drive
pnpm --filter @mcp-realtime/car-telemetry-server mechanic --drive    # it drives too, and you watch
```

### With a real car

You need an ELM327 adapter in the car's OBD-II port and the ignition on.

```bash
OBD_LINK=tcp://192.168.0.10:35000 pnpm --filter @mcp-realtime/car-telemetry-server dev   # Wi-Fi adapter
OBD_LINK=/dev/cu.OBDII pnpm --filter @mcp-realtime/car-telemetry-server dev              # paired Bluetooth, or USB
```

`OBD_BAUD` sets the serial speed (default 38400).

> **Let a passenger run it.** The driver should only listen and talk. Do only what is legal and safe. "Can't do that now" is always a fine answer.

- **Not tested on a real car or adapter yet.** The reader was tested against an emulated ELM327, over a TCP socket and a pseudo-terminal.
- Expect fewer readings. This reader asks for one value at a time, and cheap adapters answer slowly. The state says how many readings arrive each second. At a few a second, the rpm drops of a misfire can be missed.
- It only reads: services 01, 03 and 07. It cannot clear codes or change the car. It does not read the VIN or the location, and the server accepts connections from this computer only.

## Does This Need Realtime?

We ran the same scripted mechanic and driver through five ways of following the car. The driver is too gentle at first and has to be corrected in the middle of a test. The table shows **how long the driver did the test wrong before the agent told them** (median of 8 drives), at an 80 ms round trip:

| Way to follow the car | Agent's turn takes 1 s | 4 s | 20 s |
| --- | --- | --- | --- |
| Realtime observations | 3.7 s | 10.2 s | 31 s |
| Resource subscription | 4.3 s | 10.2 s | 32 s |
| Event with the whole state, twice a second | 4.2 s | 7.8 s | 32 s |
| Tool, read in every turn | 4.1 s | 8.2 s | 35 s |
| Events for warnings, finished and missed tests | 7.8 s | 13.9 s | 36 s |
| **Right diagnosis within 170 s** | **50 of 50 drives** | **50 of 50** | **14 of 50, 7 of them with Events** |

### What it shows (Pros)

- **The agent has to be awake during the drive.** With turns of 20 seconds, the test is over before the agent says anything about it, whichever way the data arrives. That is how long assistants woken by an Event took to start in our own trial (15 to 25 s). A live session that stays open avoids that wait.
- **Events for things that happened are not enough by themselves.** `P0171` fits two different faults. The Events worked only because this server also sends the readings of each test, and a "not reached" Event after a fixed wait. Its author had to foresee both. Someone who presses the pedal too gently is not an event until a server decides so.
- **The driver's side needs a connection.** Twenty readings a second to the view and ten pedal positions a second back do not fit tool calls or two updates a second. The host can pause it, and shows what the model received.

### What it does not show (Cons)

- **It does not prove that Events cannot do this.** With an agent that answers in 1 to 4 seconds, every way found every fault. The well-designed Events corrected the driver 4 to 6 seconds later than the rest. An Event with the whole state twice a second did as well as realtime, though it is then a stream under another name.
- **For the model, realtime was no better than a resource subscription**, as in the [earlier measurements](../../evidence/README.md#2b-live-state-with-no-app-and-no-media).
- **At 20 seconds, Events did better.** The others start a turn whenever the state changed, so they were often busy with a turn that had nothing to say when the test ended. The Events agent was idle and started at once.
- The mechanic is a script, the turn times are chosen, there are 2 drives for each fault, and one author wrote every option. A test counts as "not reached" 12 seconds after it could have been done. That wait is our choice too, and so is the 6-second hold of the full-load test. Together they set how late Events are.
- **No live voice model was tested**, here or in the comparison. One blind drive with a text model (Claude Opus 5.6, called from outside the playground, with the scripted driver) found the misfire on its first try.

Run it again (about 3 minutes, in real time), or see every drive in [`results/compare.json`](results/compare.json):

```bash
pnpm --filter @mcp-realtime/car-telemetry-server compare
pnpm --filter @mcp-realtime/car-telemetry-server compare --runs 1 --turns 1   # under 2 minutes
```

## How to Test

```bash
pnpm --filter @mcp-realtime/car-telemetry-server test
```

Checks the ELM327 replies, a link over TCP that drops and comes back, that only reading commands are sent, the two-way loop between driver and agent, the Events, and that neither the agent nor the view is told the fault, when the tones play, that nothing gives the fault away before the engine runs, and that a late correction does not restart a hold.

## Driver cameras

The simulated road has temporary 40 or 50 km/h limits followed by an 80 km/h sign. A deer crosses between the signs and keeps moving if the driver stops. The signs and deer appear in the road views, live video and JPEG snapshots. Engine readings and diagnostic events carry no road-object information.

**Chase** follows the car from behind. **Cockpit** brings the camera inside the windscreen. The local view uses the existing speed and distance interpolation, grade and brake inputs, a seven-metre road and the same bend profile as the simulated VP8 camera. The coolant lamp follows the video at 103 °C. The separate server warning still uses its existing 110 °C threshold. Selecting a view does not change the agent's video or JPEG snapshot source.

After a simulated diagnosis, **X-ray** highlights the component associated with the simulator's answer, including when the proposed diagnosis was wrong. A real OBD-II drive has no known answer. The engine is a schematic of the affected systems, not a repair diagram.

The App bundles [Three.js (MIT)](THREE-LICENSE.txt). The vehicle body, engine, road shaders and roadside geometry are original to this example. The forest uses the existing procedural spruce textures. Without WebGL 2 the App keeps its original canvas windscreen.
