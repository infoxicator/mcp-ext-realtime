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
│   └── ext-realtime/            # Experimental `io.modelcontextprotocol/realtime` SDK (server, client, app-bridge, react)
├── examples/
│   ├── run-all.ts               # One-command dev runner for realtime-host + all implemented demo servers
│   ├── realtime-host/           # Dual-origin Host Playground (:8080 host + :8081 connect-src 'none' sandbox)
│   ├── headless-cli/            # Zero-UI CLI proving UI-independent source usage
│   ├── security-cam-server/     # Demo 1 (:3101, WebRTC) — "Connect to my security cam feed and tell me what you see"
│   ├── collab-canvas-server/    # Demo 2 (:3102, WebSocket) — Live whiteboard for people and models
│   ├── live-ops-server/         # Demo 3 (:3103, WebSocket) — Live PTY, telemetry and allowlisted jobs
│   ├── browser-kvm-server/      # Live remote browser (:3108, WebRTC) — VP8 video with human/agent control
│   ├── disco-synth-server/      # Disco Studio (:3109, WebSocket) — Voice-driven synth jam on a server-owned musical clock
│   └── live-doc-server/         # Live document and code co-editor (:3110, WebSocket)
└── docs/
    └── DEMO_CONTRACT.md         # Shared contract for all 3 demo servers
```

The extension is described in [proposals/realtime/proposal.md](proposals/realtime/proposal.md), and what the code implements in [proposals/realtime/contract.md](proposals/realtime/contract.md). `pnpm test:ext` checks the package against it.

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
- Without any keys, **Mock Astra (Zero-Key Local)** runs all demos immediately.

### Live Document & Code Co-Editor

Open the **Live document & code editor** source in the playground. Pick the Realtime SEP draft, the TypeScript router, or create a named document. Open the same document in a second tab to see collaborator carets and selections. Highlight a paragraph and ask “What am I highlighting?” in Mock Astra or a live call. Try `Replace the selection with "your text"` to see the Agent cursor mark the edit.

The sandbox relays Yjs updates and cursor positions through the host WebSocket. The same room is available through the stateless `doc_get_state` and `doc_apply_edit` tools. Documents and presence live in memory for the lifetime of the server.

Run just the demo with `pnpm build:ext && pnpm live-doc`. After building the extension, run `pnpm test:live-doc` to check CRDT convergence, model and tool presence, and the headless CLI on port 13110.

### Headless CLI Check (WebSocket + WebRTC)
```bash
# Demo 1 (WebRTC VP8 video + DataChannel PTZ/flag commands, zero browser UI):
pnpm cli --url http://localhost:3101/mcp --send '{"type":"ptz:move","direction":"left","actor":"model"}' --duration 4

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

### Live Remote Browser

`pnpm start` includes the browser server on port 3108. In the host, select **Live Remote Browser** and open the `browser-kvm` source. The session starts on an offline room-booking page. With Chrome or Chromium installed, the URL bar also accepts public HTTP and HTTPS pages. FFmpeg with libvpx encodes video at 12 fps. If Chrome is absent, the offline renderer still supports the local booking form.

The feed shows one tab, so links and scripts that open a new tab continue in the same view. If the host tab closes or a client crashes, the server ends that session's Chrome and FFmpeg within about 10 seconds.

The toolbar sets Human, Shared, or Agent control. Clicking inside the viewport while the agent is in control hands input back to the human. The model can view the feed throughout the handoff and can request control over the data channel.

```bash
pnpm cli --url http://localhost:3108/mcp --source browser-kvm
pnpm --filter @mcp-realtime/browser-kvm-server test
pnpm --filter @mcp-realtime/browser-kvm-server test:smoke
```

The CLI accepts one JSON command per line, for example `{"type":"browser:type","target":"Name","text":"Ada","actor":"agent"}` or `{"type":"browser:click","x":0.16,"y":0.47}`. `target` is the visible name of a control. Typing fails with a list of fields when nothing is focused. The smoke test uses port 13108 and requires Chrome or Chromium, FFmpeg, and a Unix-like host. Set `BROWSER_KVM_CHROME` or `BROWSER_KVM_FFMPEG` to choose an executable explicitly. The MCP server binds to loopback by default. For a remote deployment, set `BROWSER_KVM_HOST=0.0.0.0` and use the shared server's `MCP_BEARER_TOKEN` to restrict access.
