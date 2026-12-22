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
│   ├── video-feed/              # Shared by the three public video servers
│   └── testing/                 # A host without a UI, for the media servers' tests
├── examples/
│   ├── run-all.ts               # One-command dev runner for realtime-host + all implemented demo servers
│   ├── realtime-host/           # Dual-origin Host Playground (:8080 host + :8081 connect-src 'none' sandbox)
│   ├── headless-cli/            # Zero-UI CLI proving UI-independent source usage
│   ├── security-cam-server/     # Demo 1 (:3101, WebRTC) — a camera that a person and a model both aim
│   ├── collab-canvas-server/    # Demo 2 (:3102, WebSocket) — Human-Agent live whiteboard (no updateModelContext round-trip)
│   ├── live-ops-server/         # Demo 3 (:3103, WebSocket) — Live PTY, telemetry and allowlisted jobs
│   ├── nasa-video-server/       # NASA archive footage and the ISS position (:3104, WebRTC)
│   ├── tokyo-traffic-server/    # Tokyo street cameras, one live, two recorded (:3105, WebRTC)
│   ├── watering-hole-server/    # Wildlife cameras, one live, two recorded (:3106, WebRTC)
│   ├── browser-kvm-server/      # Main example (:3108, WebRTC) — a browser that a person and a model share
│   ├── live-audio-server/       # Live audio (:3111, WebRTC) — a motor to listen to, and the user's microphone
│   ├── disco-synth-server/      # Disco Studio (:3109, WebSocket) — Voice-driven synth jam on a server-owned musical clock
│   └── live-doc-server/         # Live document and code co-editor (:3110, WebSocket)
└── docs/
    └── DEMO_CONTRACT.md         # Shared contract for all 3 demo servers
```

Each media server has a README with how to try it, and the case for and against using a live connection:
[shared browser](examples/browser-kvm-server/README.md), [security camera](examples/security-cam-server/README.md),
[live audio](examples/live-audio-server/README.md), [Tokyo traffic](examples/tokyo-traffic-server/README.md),
[watering hole](examples/watering-hole-server/README.md) and [NASA video](examples/nasa-video-server/README.md).

The extension is described in [proposals/realtime/proposal.md](proposals/realtime/proposal.md), and what the code implements in [proposals/realtime/contract.md](proposals/realtime/contract.md). `pnpm test:ext` checks the package against it.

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
- Without any keys, **Mock Astra (Zero-Key Local)** runs all demos immediately.

### Live Document & Code Co-Editor

Open the **Live document & code editor** source in the playground. Pick the Realtime SEP draft, the TypeScript router, or create a named document. Open the same document in a second tab to see collaborator carets and selections. Highlight a paragraph and ask “What am I highlighting?” in Mock Astra or a live call. Try `Replace the selection with "your text"` to see the Agent cursor mark the edit.

The sandbox relays Yjs updates and cursor positions through the host WebSocket. The same room is available through the stateless `doc_get_state` and `doc_apply_edit` tools. Documents and presence live in memory for the lifetime of the server.

Run just the demo with `pnpm build:ext && pnpm live-doc`. After building the extension, run `pnpm test:live-doc` to check CRDT convergence, model and tool presence, and the headless CLI on port 13110.

### Headless CLI Check (WebSocket + WebRTC)
```bash
# Demo 1 (WebRTC VP8 video, and the user's input on the data channel, zero browser UI):
pnpm cli --url http://localhost:3101/mcp --source security-cam-front-driveway --send '{"type":"ptz:move","direction":"left"}' --duration 4

# Live audio (Opus from the server):
pnpm cli --url http://localhost:3111/mcp --source motor-sound --duration 4

# Demo 2 (WebSocket shared whiteboard room — pure server, agent ops from client/host):
pnpm cli --url http://localhost:3102/mcp --source collab-canvas --send '{"type":"cursor:move","actor":"agent","x":420,"y":180}' --duration 3

# Demo 3 (live PTY and 20 Hz telemetry):
pnpm cli --url http://localhost:3103/mcp --source ops-pty --terminal
pnpm cli --url http://localhost:3103/mcp --source ops-telemetry --duration 3

# Disco Studio (WebSocket shared groove; edits land on the next beat or bar):
pnpm cli --url http://localhost:3109/mcp --source disco-synth-studio --send '{"type":"synth:patch","actor":"agent","prompt":"Phaser organ over A minor","bars":["Am7","Am7","Fmaj7","E7"],"stems":{"chords":{"timbre":"phaser-organ"}}}' --duration 4

# Live co-editor (WebSocket edit, Yjs delta, and live Agent caret):
pnpm cli --url http://localhost:3110/mcp --source live-crdt-doc --send '{"type":"doc:insert","offset":0,"text":"Edited from the CLI\n"}' --duration 3
```

### Pair Debugging in Live Ops

Open **Live Interactive Terminal (PTY)** in the host and choose a preset. **Deploy Wizard** waits for a y/N response. **Runaway Loop** gives the model a fault to interrupt. **ANSI Monitor** uses the terminal's alternate screen and updates its layout when resized. With Mock Astra, try `run ls`, `answer y`, or `send Ctrl-C`.

The terminal uses `python3` and Bash on macOS and Linux. It starts in a disposable workspace with its own home directory and a scoped environment. It accepts MCP connections from loopback and runs commands with the Live Ops server user's permissions.

The CLI terminal forwards keystrokes directly. Use **Ctrl-C** to interrupt and **Ctrl-]** to disconnect. For scripted use, omit `--terminal` and send newline-delimited source commands. MCP clients can inspect and control an open terminal with `pty_get_screen`, `pty_send_input`, and `pty_send_signal`.

### Disco Studio
The server owns the transport, four-bar progression, stems, effects and transition queue. Each listener synthesizes audio locally with Web Audio inside the `connect-src 'none'` app, so the source only carries musical state and beat pulses.

- Run it alone with `pnpm disco`, or with every demo with `pnpm start`. Connect to `:3109` in the host, open **Disco Studio** and press **Start Audio**.
- Ask for several changes in one prompt: *"Switch to phaser organ, add tambourine, D minor 7 to F major 7 to G"*. Mock Astra handles this without a key.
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
