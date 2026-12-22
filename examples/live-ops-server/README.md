# Live Ops

A terminal, a simulated reactor and a shared job on port 3103. The three differ in what a model needs, so they compare
subscriptions, Events and realtime better together than apart.

Run it with `pnpm build:ext && pnpm --filter @mcp-realtime/live-ops-server dev`, and its tests with
`pnpm --filter @mcp-realtime/live-ops-server test`. The terminal needs `python3` and `/bin/bash`. The tools run programs on your computer, so the server
listens on `localhost` only and refuses requests with another `Host` or `Origin`.

| Tool | What it does |
| --- | --- |
| `open_ops_console` | Opens the terminal, the reactor or the job (`view`) and returns its state |
| `pty_start`, `pty_get_screen`, `pty_send_input`, `pty_send_signal`, `pty_stop` | Use your terminal. Each result has the screen after the action. |
| `ops_get_telemetry`, `ops_inject_fault`, `ops_estop`, `ops_reset` | Read and control the reactor |
| `job_get_state`, `job_start`, `job_send_input`, `job_interrupt` | Read and control the job |
| `get_system_info` | Describes this computer |

A tool names the terminal run, job or reactor revision the model last saw, and is refused if it is over. An answer to a prompt can
also say which question it expects on the screen.

| Source | State resource | Who sees it |
| --- | --- | --- |
| `ops-pty` | `live-ops://terminal/state` | Only the caller whose terminal it is |
| `ops-telemetry` | `live-ops://reactor/state` | Everyone |
| `ops-process`, and `ops-processes` as another name | `live-ops://job/state`, `live-ops://jobs/state` | Everyone |

**The state** is the terminal's screen as a person sees it, without the bytes that draw it, or the reactor's status with the temperature in
steps of about ten degrees, or the job with its last output. Each has the changes of the last five minutes with who made them. The
resource and the observations carry the same text.

**Any host can use the terminal,** because it follows the [terminal profile](../../proposals/realtime/profiles/terminal.md). The App and the command-line host show the same one. When a person
types, the tools for it are refused until the person hands control back: **Let the model type again** in the App, or Ctrl-] in the command-line host.

A terminal started in a live view ends when its last live view closes. One started with a tool ends with `pty_stop` or after ten
minutes without use.

## Existing MCP features or realtime?

| Part | What it gives this demo |
| --- | --- |
| Only tools | A model can run a program, read the screen and answer a prompt. The result waits for the program's reply, so short commands need nothing else. |
| Resource subscription | The host hears that a long command finished or that a prompt appeared. No App needed. |
| Events | `ops.temperature_threshold_crossed` says that the reactor went above or below 88 °C, and when. A host can wake a model for it, and one that was offline can still receive it later. |
| App | The terminal, charts and buttons. Alone it could run a command and show the result, but not echo each key or draw a full-screen program smoothly. |
| Realtime connection | Carries keys, terminal output and 20 Hz telemetry for the App, and the state as observations. |

**For realtime here:** a terminal needs each key to go out and its echo to come back at once, and the charts draw 20 readings a second.
That does not fit two updates a second. Observations share that connection.

**Against, for the terminal:** a tool call for each key and an Event for the output [performed the same](../../evidence/README.md#10-an-unfamiliar-terminal) once both sides agreed on the details.

**Against:** the model needs none of that stream. "It went above 88 °C" fits an Event best: it happened once, and it matters
even if the host was away. "What is on the screen" is state, and a subscription gives it as well as an observation does. If two
crossings happen while a host is away, the state shows only the last one. Events keep both.

**Limits of Events today:** the SDK marks the extension as experimental. It works only with protocol 2026-07-28, so older clients never
see it. This server keeps past events in memory, so a restart loses them.

## Show the comparison

1. Slow: open the job and press **Start Deploy Job**. It prints a line every 700 ms. Or press **Inject Thermal Spike** in the reactor view, then **E-STOP**.
2. Fast: press **Start Runaway Job** (a line every 350 ms), or start **Runaway Loop** in the terminal (every 120 ms). Both ways send at most two updates a second.
3. In the terminal, start **Deploy Wizard** and ask the model to answer it. Answer it yourself first, and the model's input is refused.
4. Start **Shell**, then open the same terminal from a command line: `pnpm cli --url http://localhost:3103/mcp --source ops-pty`. Type in either.
