# Live Ops (`live-ops-server`)

> **Port:** `3103` · **Transport:** WebSocket (`/realtime/ws`) + **MCP Events** (`ops.temperature_threshold_crossed`) · **Sources:** `ops-pty` (`terminal` profile), `ops-telemetry`, `ops-process` · **MCP App:** `ui://live-ops/mcp-app.html`

A real interactive **PTY terminal**, a simulated **20 Hz reactor**, and a shared **allowlisted job** on one server. The three differ in what a model needs, so together they compare **tools**, **resource subscriptions**, **MCP Events**, and **realtime** better than any single example alone.

### Live Interactive Terminal (PTY)
![Live Ops interactive terminal running ANSI Monitor in the Host Playground](../../docs/screenshots/live-ops-server.png)

### Live Ops Reactor Telemetry (20 Hz + Threshold Events)
![Reactor at high temperature with the six-second telemetry history](../../docs/screenshots/live-ops-reactor.png)

The reactor view builds a pressure vessel locally with [Three.js (MIT)](THREE-LICENSE.txt). Its geometry and steam textures are original and bundled inline. Load controls the core brightness, the colour reaches red at the 88 °C threshold, and the relief vents open progressively above 65 °C. Turbine speed follows RPM at reduced visual speed. E-STOP closes the shield and extinguishes the core immediately, even before the next cooling sample arrives.

The readings and controls remain available without WebGL 2. Reduced motion freezes the turbine and vapour animation. The terminal and job views do not mount the reactor.

## How It Works

```mermaid
flowchart LR
  PTY["Local PTY (python3 + /bin/bash)\nDisposable scoped workspace"] <--> Server["live-ops-server (:3103)"]
  Sim["20 Hz Reactor & Job Engine"] <--> Server
  Server -->|"MCP Event: ops.temperature_threshold_crossed"| Host["Host / Headless CLI"]
  Server <-->|"WebSocket /realtime/ws (terminal profile / telemetry)"| Host
  Host <-->|"Sandboxed App OR Direct CLI TTY"| User["Person"]
  Model["Model / Agent"] -->|"pty_*, ops_*, job_* tools"| Server
```

### Sources & Visibility

| Source | State Resource | Interaction Profile | Who Sees It |
| --- | --- | --- | --- |
| `ops-pty` | `live-ops://terminal/state` | `terminal` | Only the caller whose terminal it is |
| `ops-telemetry` | `live-ops://reactor/state` | — | Everyone |
| `ops-process` *(alias `ops-processes`)* | `live-ops://job/state`, `live-ops://jobs/state` | — | Everyone |

### Tools

| Tool | What it does |
| --- | --- |
| `open_ops_console` | Opens the `terminal`, `reactor`, or `job` (`view`) in the MCP App and returns its state |
| `pty_start`, `pty_get_screen`, `pty_send_input`, `pty_send_signal`, `pty_stop` | Manage your terminal (`shell`, `deploy-wizard`, `runaway-worker`, `live-metrics` presets). Each result returns the rendered screen after the action. |
| `ops_get_telemetry`, `ops_inject_fault`, `ops_estop`, `ops_reset` | Read and control the simulated reactor |
| `job_get_state`, `job_start`, `job_send_input`, `job_interrupt` | Read and control the shared allowlisted job |
| `get_system_info` | Describes this computer (host, platform, CPU, memory) |

### Safety, Concurrency & Generic Terminal Profile

- Every mutating tool names the terminal `runId`, job, or reactor revision the model last saw, and is refused if it is over. `pty_send_input` can also specify `expect` (the prompt line it expects on screen).
- **The state** is the terminal's screen as a person sees it (stripped of ANSI drawing bytes), or the reactor's status with temperature in steps of ~10 °C, or the job with its last output — plus the changes of the last five minutes with who made them. The state resource and observations carry the exact same text.
- **Any host can use the terminal**, because `ops-pty` implements the [`terminal` profile](../../proposals/realtime/profiles/terminal.md). Both the browser App and the [`headless-cli`](../headless-cli/README.md) attach to the **same** running terminal. When a person types, model terminal tools are refused until the person hands control back (**Let the model type again** in the App, or `Ctrl-]` in the CLI).
- A terminal started in a live view ends when its last live view closes. One started with a tool ends with `pty_stop` or after 10 minutes of inactivity.
- Because the terminal runs local processes (inside a disposable workspace with its own `$HOME` and scoped environment), the server listens on **`localhost` only** and refuses requests with a non-loopback `Host` or `Origin`.

## How to Run

### Prerequisites

- `python3` and `/bin/bash` (macOS or Linux)

### Standalone

```bash
pnpm build:ext && pnpm --filter @mcp-realtime/live-ops-server dev
```

Or run everything with `pnpm start` and open **http://localhost:8080** → **Feeds** → **Live Interactive Terminal (PTY)** / **Live Ops Telemetry** / **Live Ops Processes**.

### Headless CLI (Shared Terminal)

```bash
# Start a shell via tool and attach your local TTY directly (Ctrl-] hands control back to the model)
pnpm cli --url http://localhost:3103/mcp --call pty_start --args '{"preset":"shell"}' --yes

# Or attach to an already-open terminal started from the Host Playground:
pnpm cli --url http://localhost:3103/mcp --source ops-pty
```

## Show the Comparison

1. **Slow:** Open the job and press **Start Deploy Job** (prints a line every 700 ms), or press **Inject Thermal Spike** in the reactor view and then **E-STOP**.
2. **Fast:** Press **Start Runaway Job** (a line every 350 ms), or start **Runaway Loop** in the terminal (every 120 ms). Both subscribed resources and observations coalesce to at most two updates a second.
3. **Human takeover:** In the terminal, start **Deploy Wizard** and ask the model to answer it. Answer it yourself first — the model's input is refused.
4. **Shared TTY:** Start **Shell** in the browser App, then open the exact same terminal from a command line with `pnpm cli --url http://localhost:3103/mcp --source ops-pty`. Type in either.

## How to Test

```bash
pnpm --filter @mcp-realtime/live-ops-server test
# Also verify the shared terminal profile package:
pnpm test:terminal
```

## Existing MCP Features or Realtime?

| Part | What it gives this demo |
| --- | --- |
| **Only tools** | A model can run a program, read the screen, and answer a prompt. The result waits for the program's reply, so short commands need nothing else. |
| **Resource subscription** | The host hears that a long command finished or that a prompt appeared. No App needed. |
| **Events** | `ops.temperature_threshold_crossed` says that the reactor went above or below 88 °C, and when. A host can wake a model for it, and one that was offline can still receive it later. |
| **App** | The terminal, charts, and buttons. Alone it could run a command and show the result, but not echo each key or draw a full-screen program smoothly. |
| **Realtime connection** | Carries keys, terminal output, and 20 Hz telemetry for the App, and the state as observations. |

### For realtime here (Pros)
- A terminal needs each key to go out and its echo to come back at once, and the charts draw 20 readings a second. That does not fit two updates a second. Observations share that connection.

### Against (Cons)
- **For the terminal:** A tool call for each key and an Event for the output [performed the same](../../evidence/README.md#10-an-unfamiliar-terminal) once both sides agreed on the details.
- **For the model:** The model needs none of that stream. *"It went above 88 °C"* fits an **Event** best: it happened once, and it matters even if the host was away. *"What is on the screen"* is state, and a subscription gives it as well as an observation does. If two crossings happen while a host is away, the state shows only the last one; Events keep both.
- **Limits of Events today:** The SDK marks the extension as experimental. It works only with protocol `2026-07-28`, so older clients never see it. This server keeps past events in memory, so a restart loses them.
