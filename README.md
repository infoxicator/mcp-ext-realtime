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
│   └── browser-kvm-server/      # Live remote browser (:3108, WebRTC) — VP8 video with human/agent control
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

### Headless CLI Check (WebSocket + WebRTC)
```bash
# Demo 1 (WebRTC VP8 video + DataChannel PTZ/flag commands, zero browser UI):
pnpm cli --url http://localhost:3101/mcp --send '{"type":"ptz:move","direction":"left","actor":"model"}' --duration 4

# Demo 2 (WebSocket shared whiteboard room — pure server, agent ops from client/host):
pnpm cli --url http://localhost:3102/mcp --channel collab-canvas --send '{"type":"cursor:move","actor":"agent","x":420,"y":180}' --duration 3

# Demo 3 (WebSocket 20Hz live telemetry + process interrupts):
pnpm cli --url http://localhost:3103/mcp --channel ops-telemetry --duration 3
```

### Live Remote Browser

`pnpm start` includes the browser server on port 3108. In the host, select **Live Remote Browser** and open the `browser-kvm` channel. The session starts on an offline room-booking page. With Chrome or Chromium installed, the URL bar also accepts public HTTP and HTTPS pages. FFmpeg with libvpx encodes video at 12 fps. If Chrome is absent, the offline renderer still supports the local booking form.

The feed shows one tab, so links and scripts that open a new tab continue in the same view. If the host tab closes or a client crashes, the server ends that session's Chrome and FFmpeg within about 10 seconds.

The toolbar sets Human, Shared, or Agent control. Clicking inside the viewport while the agent is in control hands input back to the human. The model can view the feed throughout the handoff and can request control over `mcp-control`.

```bash
pnpm cli --url http://localhost:3108/mcp --channel browser-kvm
pnpm --filter @mcp-realtime/browser-kvm-server test
pnpm --filter @mcp-realtime/browser-kvm-server test:smoke
```

The CLI accepts one JSON command per line, for example `{"type":"browser:click","x":0.16,"y":0.47}`. The smoke test uses port 13108 and requires Chrome or Chromium, FFmpeg, and a Unix-like host. Set `BROWSER_KVM_CHROME` or `BROWSER_KVM_FFMPEG` to choose an executable explicitly. The MCP server binds to loopback by default. For a remote deployment, set `BROWSER_KVM_HOST=0.0.0.0` and use the shared server's `MCP_BEARER_TOKEN` to restrict access.
