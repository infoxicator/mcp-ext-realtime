# MCP Realtime Channels PoC (WebSocket + WebRTC + MCP Apps)

Modeled on [`modelcontextprotocol/ext-apps`](https://github.com/modelcontextprotocol/ext-apps) and built on the official MCP TypeScript SDK v2 (`@modelcontextprotocol/server`, `@modelcontextprotocol/client`, `@modelcontextprotocol/express`, `@modelcontextprotocol/node`) + `@modelcontextprotocol/ext-apps`.

## Core Thesis

1. **Core MCP stays stateless HTTP** (`initialize` / `server/discover`, `tools/call`, `resources/read`).
2. **A minimal stateless control-plane extension (`io.modelcontextprotocol/channels`)** adds `channels/list`, `channels/open`, and `channels/close` to negotiate a **Host-Owned full-duplex WebSocket or WebRTC channel**.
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
│   └── ext-channels/            # Experimental `io.modelcontextprotocol/channels` SDK (server, client, app-bridge, react)
├── examples/
│   ├── run-all.ts               # One-command dev runner for realtime-host + all implemented demo servers
│   ├── realtime-host/           # Dual-origin Host Playground (:8080 host + :8081 connect-src 'none' sandbox)
│   ├── headless-cli/            # Zero-UI CLI proving UI-independent channel usage
│   ├── security-cam-server/     # Demo 1 (:3101, WebRTC) — "Connect to my security cam feed and tell me what you see"
│   ├── collab-canvas-server/    # Demo 2 (:3102, WebSocket) — Human-Agent live whiteboard (no updateModelContext round-trip)
│   ├── live-ops-server/         # Demo 3 (:3103, WebSocket) — Upgraded system-monitor + interactive process w/ Ctrl-C / E-STOP
│   └── live-doc-server/         # Live document and code co-editor (:3110, WebSocket)
└── docs/
    └── DEMO_CONTRACT.md         # Shared contract for all 3 demo servers
```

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

Open the **Live document & code editor** channel in the playground. Pick the Realtime Channels SEP draft, the TypeScript router, or create a named document. Open the same document in a second tab to see collaborator carets and selections. Highlight a paragraph and ask “What am I highlighting?” in Mock Astra or a live call. Try `Replace the selection with "your text"` to see the Agent cursor mark the edit.

The sandbox relays Yjs updates and cursor positions through the host WebSocket. The same room is available through the stateless `doc_get_state` and `doc_apply_edit` tools. Documents and presence live in memory for the lifetime of the server.

Run just the demo with `pnpm build:ext && pnpm live-doc`. After building the extension, run `pnpm test:live-doc` to check CRDT convergence, model and tool presence, and the headless CLI on port 13110.

### Headless CLI Check (WebSocket + WebRTC)
```bash
# Demo 1 (WebRTC VP8 video + DataChannel PTZ/flag commands, zero browser UI):
pnpm cli --url http://localhost:3101/mcp --send '{"type":"ptz:move","direction":"left","actor":"model"}' --duration 4

# Demo 2 (WebSocket shared whiteboard room — pure server, agent ops from client/host):
pnpm cli --url http://localhost:3102/mcp --channel collab-canvas --send '{"type":"cursor:move","actor":"agent","x":420,"y":180}' --duration 3

# Demo 3 (WebSocket 20Hz live telemetry + process interrupts):
pnpm cli --url http://localhost:3103/mcp --channel ops-telemetry --duration 3

# Live co-editor (WebSocket edit, Yjs delta, and live Agent caret):
pnpm cli --url http://localhost:3110/mcp --channel live-crdt-doc --send '{"type":"doc:insert","offset":0,"text":"Edited from the CLI\n"}' --duration 3
```
