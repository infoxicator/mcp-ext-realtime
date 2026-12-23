# MCP Realtime PoC (WebSocket + WebRTC + MCP Apps)

Modeled on [`modelcontextprotocol/ext-apps`](https://github.com/modelcontextprotocol/ext-apps) and built on the official MCP TypeScript SDK v2 (`@modelcontextprotocol/server`, `@modelcontextprotocol/client`, `@modelcontextprotocol/express`, `@modelcontextprotocol/node`) + `@modelcontextprotocol/ext-apps`.

## Core Thesis

1. **Core MCP stays stateless HTTP** (`initialize` / `server/discover`, `tools/call`, `resources/read`).
2. **A minimal stateless control-plane extension (`io.modelcontextprotocol/realtime`)** adds `realtime/list`, `realtime/open`, and `realtime/close` to negotiate a **Host-Owned full-duplex WebSocket or WebRTC connection**.
3. **Dual Fan-Out (Why Host-Owned Beats Private Iframe Sockets):**
   - The **Host** owns authentication/tickets and the single WS/WebRTC connection.
   - The Host fans that live stream out concurrently to:
     - **A locked-down MCP App `<iframe>`** (`SEP-1865`) with tamper-proof HTTP CSP `connect-src 'none'` (zero direct network access, zero leaked auth tokens, zero iframe cam/mic permissions), AND
     - **A Live Multimodal Model / Agent Bridge** (e.g., GPT-6.3 Astra WebRTC `addTrack`, Gemini Live Vision, or Zero-Key Mock Astra).
   - The exact same MCP servers also work **headlessly** via `examples/headless-cli`.

## Repository Layout

```text
.
├── packages/
│   ├── ext-realtime/            # Experimental `io.modelcontextprotocol/realtime` SDK (server, client, app-bridge, react)
│   ├── terminal-profile/        # Experiment: a terminal that any host can use, over realtime
│   ├── conversation-profile/    # Experiment: agents and people that talk to each other live, over realtime or tools and Events
│   ├── video-feed/              # Shared by the three public video servers
│   └── testing/                 # A host without a UI, for the media servers' tests
├── examples/
│   ├── run-all.ts               # One-command dev runner for realtime-host + all implemented demo servers
│   ├── realtime-host/           # Dual-origin Host Playground (:8080 host + :8081 connect-src 'none' sandbox)
│   ├── headless-cli/            # The same host without a UI, for any realtime server
│   ├── live-agent/              # A host that keeps an agent in a live conversation on any server
│   ├── security-cam-server/     # Demo 1 (:3101, WebRTC) — a camera that a person and a model both aim
│   ├── collab-canvas-server/    # Demo 2 (:3102, WebSocket) — Live whiteboard for people and models
│   ├── live-ops-server/         # Demo 3 (:3103, WebSocket) — Live PTY, telemetry and allowlisted jobs
│   ├── nasa-video-server/       # NASA archive footage and the ISS position (:3104, WebRTC)
│   ├── tokyo-traffic-server/    # Tokyo street cameras, one live, two recorded (:3105, WebRTC)
│   ├── watering-hole-server/    # Wildlife cameras, one live, two recorded (:3106, WebRTC)
│   ├── browser-kvm-server/      # Main example (:3108, WebRTC) — a browser that a person and a model share
│   ├── live-audio-server/       # Live audio (:3111, WebRTC) — a motor to listen to, and the user's microphone
│   ├── roundtable-server/       # Agent roundtable (:3112, WebSocket + WebRTC) — agents from different hosts talk to each other and a person
│   ├── disco-synth-server/      # Disco Studio (:3109, WebSocket) — Voice-driven synth jam on a server-owned musical clock
│   └── live-doc-server/         # Live document and code co-editor (:3110, WebSocket)
└── docs/
    └── DEMO_CONTRACT.md         # Shared contract for the demo servers
```

Each media server has a README with how to try it, and the case for and against using a live connection:
[shared browser](examples/browser-kvm-server/README.md), [security camera](examples/security-cam-server/README.md),
[live audio](examples/live-audio-server/README.md), [Tokyo traffic](examples/tokyo-traffic-server/README.md),
[watering hole](examples/watering-hole-server/README.md) and [NASA video](examples/nasa-video-server/README.md).

The extension is described in [proposals/realtime/proposal.md](proposals/realtime/proposal.md), and what the code implements in [proposals/realtime/contract.md](proposals/realtime/contract.md). `pnpm test:ext` checks the package against it.

- [Questions for the working group](proposals/realtime/discussion.md): the open choices, with the case for and against each.
- [Evidence](evidence/README.md): each task done with today's MCP features and with realtime, measured on good and poor networks.
- [Decisions](proposals/realtime/decisions.md) and [prototype changes](proposals/realtime/prototype-changes.md): what was removed or changed, and why.

### Agents that talk to each other

The [agent roundtable](examples/roundtable-server/README.md) puts several agents from separate hosts in one live conversation with a person. It compares Events that wake an agent, tools with Events, and realtime. `pnpm roundtable:headless` runs it in a terminal, with no App and no keys.
It needs no keys. The [live agent](examples/live-agent/README.md) host brings your own agent.

### What a model gets from the data servers

[collab-canvas](examples/collab-canvas-server/README.md), [live-ops](examples/live-ops-server/README.md), [tldraw](examples/tldraw-mcp-server/README.md), [disco-synth](examples/disco-synth-server/README.md) and [live-doc](examples/live-doc-server/README.md) describe their state in the same text twice: as a resource that any MCP host can subscribe to, and as observations on the realtime connection. Models act only with tools. Each README compares what works with tools, subscriptions, Events, an App and a realtime connection, gives the case for and against realtime in that demo, and has steps to show it.

## Quick Start

```bash
pnpm install
pnpm build:ext && pnpm build:host && pnpm build:cli
pnpm start
```

Open **http://localhost:8080** in your browser.

### Optional Live Model Keys
- `OPENAI_API_KEY` — enables live **GPT-6.3 Astra** WebRTC (`addTrack` direct remote camera fan-out)
- `GEMINI_API_KEY` — enables **Gemini Live / Vision** frame analysis
- Without any keys, **Mock Astra (Zero-Key Local)** calls the tool you name, such as `doc get state` or `disco_apply_patch {"bars":["Am7","E7"]}`, and otherwise repeats what it can see of the live source.

### How the host works with a server

`examples/realtime-host` and `examples/headless-cli` contain no code for a particular server, and a test fails if one appears.

- The model gets each server's own MCP tools. When two servers use the same name, both become `<server>__<tool>`.
- When a tool result refers to a realtime source, the host asks you and then opens it. You can also open a source yourself under Feeds. One source is open at a time.
- The model gets the source's latest state when it next runs, marked as untrusted, and you see what it received. Letting a new state start a turn is a setting, off by default.
- The state comes from a subscribed resource or from observations. **Live state for the model** in Settings chooses, and the host uses the other way when a source offers only one. **State only** under Feeds follows the resource without a realtime connection.
- **Pause** in the bar above the stage stops everything the model gets from the open source: video, audio, state and the results of its server's tools. You still see it all. Use it before you type something private. The model keeps what it received earlier, and gets the state as it then is when you resume.
- Your microphone goes to a source only after you agree to it separately. The bar above the stage always shows what is received and sent, and stops it.
- When a connection ends, the host shows why and offers to reopen it.

`pnpm test:host` and `pnpm test:cli` check this against a server that exists only in the tests.

### Compare the two ways to get live state

Choose **Compare** next to a source under Feeds, or in the bar above the stage once a source is open. Both ways follow it at the same time, below its App or video and beside the chat. You see the state each one would give the model, when each update arrived, and the updates, requests and bytes so far. You can simulate the same network delay on both, and ask the selected model one question with each state. The CLI prints the same comparison as text:

```bash
pnpm cli --url http://localhost:3102/mcp --source collab-canvas --compare --delay 80
```

`pnpm test:compare` checks how updates are matched and counted.

### Live Document & Code Co-Editor

Open the **Live document & code editor** source in the playground. Pick the Realtime SEP draft, the TypeScript router, or create a named document. Open the same document in a second tab to see collaborator carets and selections. The Agent cursor marks edits that a model makes with `doc_apply_edit`.

The sandbox relays Yjs updates and cursor positions through the host WebSocket. The same room is available through the stateless `doc_get_state` and `doc_apply_edit` tools. Documents and presence live in memory for the lifetime of the server.

Run just the demo with `pnpm build:ext && pnpm live-doc`. After building the extension, run `pnpm test:live-doc` to check CRDT convergence, model and tool presence, and the headless CLI on port 13110.

### Headless CLI

```bash
# What does a server offer?
pnpm cli --url http://localhost:3110/mcp --list

# Call a tool. If its result refers to a source, the CLI asks before it connects, or connects at once with --yes.
pnpm cli --url http://localhost:3109/mcp --call disco_get_state

# Open a source. It prints its live state and app messages, and counts the media it receives.
pnpm cli --url http://localhost:3101/mcp --source security-cam-front-driveway --duration 4

# Send an application message, as the user's view would.
pnpm cli --url http://localhost:3102/mcp --source collab-canvas --send '{"type":"cursor:move","actor":"agent","x":420,"y":180}' --duration 3

# Follow a source's state resource without a realtime connection.
# Without --state-only, --state observations takes the state from the connection instead.
pnpm cli --url http://localhost:3101/mcp --source security-cam-front-driveway --state-only --duration 4
```

A source with the [terminal profile](proposals/realtime/profiles/terminal.md) becomes your terminal, on a server the CLI knows nothing about. Every key goes to the program there,
until you press Ctrl-], which also lets the model type again. Type `terminal` to go back in.

```bash
pnpm cli --url http://localhost:3103/mcp --call pty_start --args '{"preset":"shell"}' --yes
```

While it runs, type `call <tool> {json}` to act, a JSON object to send an application message, `wait <seconds>` in a script, or `help` for the other commands. It never sends a microphone.

### Pair Debugging in Live Ops

Open **Live Interactive Terminal (PTY)** in the host and choose a preset. **Deploy Wizard** waits for a y/N response. **Runaway Loop** gives the model a fault to interrupt. **ANSI Monitor** uses the terminal's alternate screen and updates its layout when resized.

The terminal uses `python3` and Bash on macOS and Linux. It starts in a disposable workspace with its own home directory and a scoped environment. It accepts MCP connections from loopback and runs commands with the Live Ops server user's permissions.

MCP clients can inspect and control an open terminal with `pty_get_screen`, `pty_send_input`, and `pty_send_signal`. Once you type, they are refused until you press **Let the model type again**.

### Disco Studio
The server owns the transport, four-bar progression, stems, effects and transition queue. Each listener synthesizes audio locally with Web Audio inside the `connect-src 'none'` app, so the source only carries musical state and beat pulses.

- Run it alone with `pnpm disco`, or with every demo with `pnpm start`. Connect to `:3109` in the host, open **Disco Studio** and press **Start Audio**.
- Ask a model for several changes in one prompt: *"Switch to phaser organ, add tambourine, D minor 7 to F major 7 to G"*. It makes them with `disco_apply_patch`.
- `disco_get_state` and `disco_apply_patch` read and change the same groove without opening a source.
- `pnpm test:disco` runs the unit and integration tests. `pnpm smoke:disco` drives a real server process over WebSocket on port 13109 (run `pnpm build:demos` first).

### Shared Browser

A person and a model use one browser. The model acts through tools, the person can take over and hand back, and the model learns what changed.
The [README](examples/browser-kvm-server/README.md) has the sign-in story to try. The feed shows one tab, so links that open a new tab continue in
the same view.

```bash
pnpm cli --url http://localhost:3108/mcp --source browser-kvm
pnpm --filter @mcp-realtime/browser-kvm-server test
pnpm --filter @mcp-realtime/browser-kvm-server test:smoke
```

The CLI stands in for the user, and accepts one JSON command per line, for example `{"type":"browser:type","target":"Name","text":"Ada"}` or
`{"type":"browser:click","x":0.16,"y":0.47}`. `target` is the visible name of a control. The smoke test uses port 13108 and requires Chrome or
Chromium, FFmpeg, and a Unix-like host.
