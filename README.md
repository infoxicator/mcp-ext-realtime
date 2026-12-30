# MCP Realtime PoC (WebSocket + WebRTC + MCP Apps)

Modeled on [`modelcontextprotocol/ext-apps`](https://github.com/modelcontextprotocol/ext-apps) and built on the official MCP TypeScript SDK v2 (`@modelcontextprotocol/server`, `@modelcontextprotocol/client`, `@modelcontextprotocol/express`, `@modelcontextprotocol/node`) + `@modelcontextprotocol/ext-apps`.

This repository is the working prototype and empirical benchmark suite for the **[MCP Realtime draft proposal](proposals/realtime/proposal.md)** (`io.modelcontextprotocol/realtime`). Every example includes a walkthrough, automated tests, and an honest **"Why not a tool, an Event, or an App?"** pros/cons analysis backed by [measurements](evidence/README.md).

![MCP Realtime Host Playground running a live WebRTC security camera feed inside a connect-src none sandbox](docs/screenshots/host-playground-chat.png)

---

## Core Thesis

1. **Core MCP stays stateless HTTP** (`initialize` / `server/discover`, `tools/call`, `resources/read`, `resources/subscribe`).
2. **A minimal stateless control-plane extension (`io.modelcontextprotocol/realtime`)** adds `realtime/list`, `realtime/open`, and `realtime/close` to negotiate a **Host-Owned full-duplex WebSocket or WebRTC connection** outside JSON-RPC.
3. **Dual Fan-Out (Why Host-Owned Beats Private Iframe Sockets):**
   - The **Host** owns authentication, user consent, pause/stop controls, and the single WebSocket or WebRTC connection.
   - The Host fans that live stream out concurrently to:
     - **A locked-down MCP App `<iframe>`** (`SEP-1865`) served on a separate origin with tamper-proof HTTP CSP `connect-src 'none'` (zero direct network access, zero leaked auth tokens, zero iframe cam/mic permissions), **AND**
     - **A Live Multimodal Model / Agent Bridge** (OpenAI Agent, GPT-6.3 Astra WebRTC `addTrack`, Anthropic Claude, Gemini Agent / Gemini Live, or Zero-Key Local Mock).
   - The exact same MCP servers also work **headlessly** via [`examples/headless-cli`](examples/headless-cli/README.md) with zero server-specific host code.

```mermaid
flowchart LR
  subgraph Servers["Stateless MCP Servers (:3101–:3114)"]
    HTTP["/mcp (Stateless HTTP 2026-07-28)\ntools, resources, events, realtime/*"]
    Stream["WebRTC (VP8/Opus + DataChannel)\nor WebSocket (/realtime/ws)"]
  end

  subgraph Host["Host Origin (:8080) or Headless CLI"]
    Ctrl["Host Controller\nAuth · Consent · Pause · Mic"]
    Bridge["Model Bridge\nOpenAI · Claude · Gemini · Astra · Mock"]
  end

  subgraph Sandbox["Sandbox Origin (:8081)"]
    App["Sandboxed MCP App iframe\nHTTP CSP: connect-src 'none'"]
  end

  Ctrl <-->|"MCP JSON-RPC"| HTTP
  Ctrl <-->|"Single Host-Owned Connection"| Stream
  Ctrl <-->|"postMessage + zero-copy ImageBitmap"| App
  Ctrl -->|"Video / Audio / Live State (when unpaused)"| Bridge
```

---

## Proposal, Evidence & Honest Tradeoffs

We actively test **whether existing MCP features already solve each task** instead of assuming a live connection is always needed:

- **[Proposal (`proposals/realtime/proposal.md`)](proposals/realtime/proposal.md)** — Problem statement, three-part design (lifecycle, profiles, shared control), and open questions.
- **[Prototype Contract (`proposals/realtime/contract.md`)](proposals/realtime/contract.md)** — Exact wire contract implemented by `@mcp-realtime/ext-realtime` (`pnpm test:ext` verifies compliance).
- **[Working Group Discussion (`proposals/realtime/discussion.md`)](proposals/realtime/discussion.md)** — Open design choices with the case for and against each.
- **[Empirical Evidence (`evidence/README.md`)](evidence/README.md)** — Every task built both with today's MCP features (tools, resource subscriptions, MCP Events, MCP Apps) and with `realtime`, measured on good and poor networks.
- **[Decisions](proposals/realtime/decisions.md)** and **[Prototype Changes](proposals/realtime/prototype-changes.md)** — What was removed, narrowed, or widened again, and why.

### Summary of What the Evidence Shows

| Case **for** `realtime` (Pros) | Case **against** `realtime` (Cons) |
| --- | --- |
| **Unfamiliar servers:** No existing MCP agreement tells a host how to discover, open, consent-gate, or stream continuous audio/video/terminals to a server it has never seen. | **State, alerts & pictures:** Existing MCP resource subscriptions, Events, and snapshot tools matched `realtime` in delivery accuracy. |
| **Lossy & slow networks:** Under packet loss or constrained bandwidth, WebRTC video froze for less time and stayed sharper than WebSocket/tools, and spoken replies had steadier tail latency. | **Good-network speed:** Speed alone is *not* the reason for `realtime` — on clean networks, plain WebSockets, chunked tools, and Events were often just as fast. |
| **Host supervision:** The host can see, pause, revoke, and share a live stream across both a `connect-src 'none'` App and a model without giving iframes direct network access. | **Media stack & complexity:** WebRTC adds a media stack on host and server, and current 1 fps live-vision models show no proven accuracy advantage over 1 fps snapshots yet. |
| **Shared terminals & remote input:** Keystrokes over a live connection used ~49 B/key vs. ~985 B/key for tool calls and preserved order under overlap. | **Tools + Events can match a terminal:** Once both sides share an exact profile agreement, tools + Events matched `realtime` for a terminal ([evidence #10](evidence/README.md#10-an-unfamiliar-terminal)). |

### What a Model Gets From the Data Servers

[`collab-canvas`](examples/collab-canvas-server/README.md), [`live-ops`](examples/live-ops-server/README.md), [`tldraw`](examples/tldraw-mcp-server/README.md), [`disco-synth`](examples/disco-synth-server/README.md), and [`live-doc`](examples/live-doc-server/README.md) expose their live state as the **exact same text twice**: as a **subscribed MCP resource** (that any MCP host can follow) and as **observations** on the realtime connection. Models act **only through tools**. Each example's README compares tools, subscriptions, Events, Apps, and realtime side-by-side, gives the pros and cons for that demo, and includes steps to reproduce the comparison.

---

## Quick Start

### Prerequisites

- **Node.js >= 20** (`>= 22.12` for `tldraw-mcp-server`) and **pnpm**
- **FFmpeg** with `libvpx` (required by the WebRTC video servers: `security-cam`, `browser-kvm`, `nasa-video`, `tokyo-traffic`, `watering-hole`, and the optional video of `tldraw`)
- **Chrome or Chromium** (optional; enables the real remote browser in `browser-kvm-server`, and the video of `tldraw-mcp-server`)
- **`python3` and `/bin/bash`** (macOS / Linux; required by the interactive PTY in `live-ops-server`)

### Build & Run Everything

```bash
pnpm install
pnpm build:ext && pnpm build:host && pnpm build:cli && pnpm build:demos
pnpm start
```

Open **[http://localhost:8080](http://localhost:8080)** in your browser. `pnpm start` launches the dual-origin Host Playground (`:8080` host + `:8081` sandbox) and all 14 demo servers (`:3101`–`:3114`).

### Or Use ChatGPT as the Host

```bash
pnpm chatgpt
```

This runs 12 of these demos, all except the agent roundtable and Computer Ears, for **chatgpt.com**, with the [Chrome extension](extensions/chatgpt-channels-polyfill/README.md#use-every-demo-in-chatgpt). It opens a public tunnel with a secret address, because ChatGPT calls the tools from its own servers.

### Optional Live Model Keys

Set environment variables before `pnpm start` or enter keys directly in the Host **Settings** popover:

- `OPENAI_API_KEY` — enables **OpenAI Agent** (`gpt-6.2-sol` / `gpt-6.3-astra`) and live **GPT-6.3 Astra** WebRTC calls (`addTrack` direct remote camera fan-out)
- `ANTHROPIC_API_KEY` — enables **Anthropic Claude** (`claude-opus-5-6` / `claude-sonnet-4-5`) with frames + live state
- `GEMINI_API_KEY` — enables **Gemini Agent** (`gemini-4-neon` / `gemini-2.5-pro`) and **Gemini Live** (`gemini-4-live`, browser key)
- **Zero-Key Mock (default)** — works out of the box with no API key: calls any tool you name (e.g. `doc_get_state` or `disco_apply_patch {"bars":["Dm7","Dm7","Fmaj7","G7"]}`) and otherwise reports what it sees from the live source.

---

## Examples Directory

### Hosts & Client Tools

| Example | Port | What It Does | Docs |
| --- | --- | --- | --- |
| **[Realtime Host Playground](examples/realtime-host/README.md)** | `8080` / `8081` | Dual-origin web host with Chat, a Compare panel beside it, MCP Client Inspector, `connect-src 'none'` sandbox, Pause & Mic consent | [README](examples/realtime-host/README.md) |
| **[Headless CLI](examples/headless-cli/README.md)** | — | Generic CLI host with zero server-specific code: discovery, WebSocket/WebRTC, `--state-only`, `--compare`, and native TTY `terminal` profile | [README](examples/headless-cli/README.md) |
| **[Live Agent](examples/live-agent/README.md)** | — | Host that keeps your own agent in a live conversation on any server that offers the conversation profile | [README](examples/live-agent/README.md) |
| **[ChatGPT Live Polyfill](extensions/chatgpt-channels-polyfill/README.md)** | Chrome Ext | Runs the demos in chatgpt.com instead of the test host: connects their Apps to the live source, and gives the live state to the model and the video to ChatGPT Voice | [README](extensions/chatgpt-channels-polyfill/README.md) |
| **[ChatGPT Gateway](examples/chatgpt-gateway/README.md)** | `3120` / `3121` | `pnpm chatgpt`: 12 of the demos, all except the roundtable and Computer Ears, behind one MCP address, for ChatGPT and the extension | [README](examples/chatgpt-gateway/README.md) |

### Demo MCP Servers

| Example | Port | Transport | Source ID(s) | State Resource | Case for Realtime | Docs |
| --- | --- | --- | --- | --- | --- | --- |
| **[Shared Remote Browser](examples/browser-kvm-server/README.md)** | `3108` | WebRTC (VP8 + DC) | `browser-kvm` | `browser-kvm://state` | **Strong** (remote video + ordered input + human sign-in handoff) | [README](examples/browser-kvm-server/README.md) |
| **[Security Camera](examples/security-cam-server/README.md)** | `3101` | WebRTC (VP8 + DC) | `security-cam-front-driveway`, `security-cam-back-patio` | `security-cam://<id>/state` | **Moderate** (smooth human PTZ + visual-only anomalies; 1 fps models match snapshots) | [README](examples/security-cam-server/README.md) |
| **[Live Audio](examples/live-audio-server/README.md)** | `3111` | WebRTC (Opus, no App) | `motor-sound`, `microphone-input` | `live-audio://motor`, `live-audio://microphone` | **Mixed** (missing mic convention; chunked tools / WS match speed) | [README](examples/live-audio-server/README.md) |
| **[Computer Ears](examples/computer-ears-server/README.md)** | `3114` | WebRTC (Opus, no App) | `computer-audio` | `computer-ears://state` | **Mixed** (keeps the computer's sound apart from the user's voice; half-second clips from a tool are only 0.3 s behind) | [README](examples/computer-ears-server/README.md) |
| **[Agent Roundtable](examples/roundtable-server/README.md)** | `3112` | WebSocket + WebRTC + Events | `roundtable` | `roundtable://conversation` | **Mixed** (agents interrupt each other live; tools + Events do the same with more traffic) | [README](examples/roundtable-server/README.md) |
| **[Live Ops](examples/live-ops-server/README.md)** | `3103` | WebSocket + Events | `ops-pty` (`terminal`), `ops-telemetry`, `ops-process` | `live-ops://<view>/state` | **Comparison showcase** (PTY + 20 Hz charts vs. Events + subscriptions) | [README](examples/live-ops-server/README.md) |
| **[Live Car Diagnosis](examples/car-telemetry-server/README.md)** | `3113` | WebSocket + Events | `car-telemetry` | `car-telemetry://drive/state` | **Strong for a live agent, mixed for the transport** (the agent corrects the driver mid-test; fast turns matter more than how the data arrives) | [README](examples/car-telemetry-server/README.md) |
| **[Collaborative Whiteboard](examples/collab-canvas-server/README.md)** | `3102` | WebSocket | `collab-canvas` | `collab-canvas://board/state` | **App-driven** (high-frequency drags/pointers; model works via tools + sub) | [README](examples/collab-canvas-server/README.md) |
| **[Live tldraw Canvas](examples/tldraw-mcp-server/README.md)** | `3107` | WebSocket, or WebRTC (VP8 + DC) | `tldraw-live-canvas` | `tldraw://canvas/state` | **App-driven** (offline `<Tldraw />` ink & cursors; zero host tldraw code) | [README](examples/tldraw-mcp-server/README.md) |
| **[Disco Studio](examples/disco-synth-server/README.md)** | `3109` | WebSocket | `disco-synth-studio` | `disco://studio/state` | **App-driven** (server musical clock + local Web Audio; model uses tools) | [README](examples/disco-synth-server/README.md) |
| **[Live Documents](examples/live-doc-server/README.md)** | `3110` | WebSocket | `live-crdt-doc` | `live-doc://documents/state` | **App-driven** (Yjs CRDT + live carets; model edits via tools) | [README](examples/live-doc-server/README.md) |
| **[NASA Video & ISS](examples/nasa-video-server/README.md)** | `3104` | WebRTC (VP8 + DC) | `nasa-live-video` | `nasa-video://state` | **Weak example** (mostly recorded archive; honest counter-example) | [README](examples/nasa-video-server/README.md) |
| **[Tokyo Traffic](examples/tokyo-traffic-server/README.md)** | `3105` | WebRTC (VP8 + DC) | `tokyo-traffic-cam` | `tokyo-traffic://state` | **Weak example** (2/3 recorded; snapshots cover most questions) | [README](examples/tokyo-traffic-server/README.md) |
| **[Watering Hole](examples/watering-hole-server/README.md)** | `3106` | WebRTC (VP8 + DC) | `watering-hole-cam` | `watering-hole://state` | **Weak example** (live animal sightings only when public stream is up) | [README](examples/watering-hole-server/README.md) |

---

## Visual Showcase

Every screenshot below was captured directly from the live running playground (`connect-src 'none'` sandboxed Apps, live WebRTC VP8/Opus streams, and live WebSocket relays). Click any title for full architecture, run/test commands, and pros/cons.

<table>
  <tr>
    <td colspan="2">
      <strong><a href="examples/car-telemetry-server/README.md">Live Car Diagnosis (:3113 · WebSocket)</a></strong><br/>
      Drive a car with a hidden fault, or your own over OBD-II, while an agent coaches you and finds what is wrong.<br/><br/>
      <a href="examples/car-telemetry-server/README.md"><img src="docs/screenshots/car-telemetry-server.png" alt="Live Car Diagnosis"/></a>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong><a href="examples/browser-kvm-server/README.md">Shared Remote Browser (:3108 · WebRTC)</a></strong><br/>
      Person &amp; model share live Chromium with password-safe human handoff.<br/><br/>
      <a href="examples/browser-kvm-server/README.md"><img src="docs/screenshots/browser-kvm-server.png" alt="Shared Remote Browser"/></a>
    </td>
    <td width="50%">
      <strong><a href="examples/security-cam-server/README.md">Security Camera (:3101 · WebRTC)</a></strong><br/>
      Dual-aimed PTZ camera with VP8 video, spotlight &amp; visual-only events.<br/><br/>
      <a href="examples/security-cam-server/README.md"><img src="docs/screenshots/security-cam-server.png" alt="Security Camera"/></a>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong><a href="examples/live-ops-server/README.md">Live Ops Terminal PTY (:3103 · WebSocket)</a></strong><br/>
      Generic <code>terminal</code> profile shared between browser App and CLI.<br/><br/>
      <a href="examples/live-ops-server/README.md"><img src="docs/screenshots/live-ops-server.png" alt="Live Ops PTY"/></a>
    </td>
    <td width="50%">
      <strong><a href="examples/live-ops-server/README.md">Live Ops Reactor Telemetry (:3103 · WS + Events)</a></strong><br/>
      20 Hz live telemetry charts paired with MCP threshold Events.<br/><br/>
      <a href="examples/live-ops-server/README.md"><img src="docs/screenshots/live-ops-reactor.png" alt="Live Ops Reactor"/></a>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong><a href="examples/collab-canvas-server/README.md">Collaborative Whiteboard (:3102 · WebSocket)</a></strong><br/>
      Typed architecture nodes dragged by people and edited by model tools.<br/><br/>
      <a href="examples/collab-canvas-server/README.md"><img src="docs/screenshots/collab-canvas-server.png" alt="Collaborative Whiteboard"/></a>
    </td>
    <td width="50%">
      <strong><a href="examples/tldraw-mcp-server/README.md">Live tldraw Canvas (:3107 · WebSocket or WebRTC)</a></strong><br/>
      Real offline <code>&lt;Tldraw /&gt;</code> inside <code>connect-src 'none'</code> with Agent cursor.<br/><br/>
      <a href="examples/tldraw-mcp-server/README.md"><img src="docs/screenshots/tldraw-mcp-server.png" alt="Live tldraw Canvas"/></a>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong><a href="examples/disco-synth-server/README.md">Disco Studio (:3109 · WebSocket)</a></strong><br/>
      Server-owned musical clock + local sandboxed Web Audio &amp; 3D visuals.<br/><br/>
      <a href="examples/disco-synth-server/README.md"><img src="docs/screenshots/disco-synth-server.png" alt="Disco Studio"/></a>
    </td>
    <td width="50%">
      <strong><a href="examples/live-doc-server/README.md">Live Documents (:3110 · WebSocket)</a></strong><br/>
      Yjs CRDT markdown &amp; code co-editor with live carets and Agent cursor.<br/><br/>
      <a href="examples/live-doc-server/README.md"><img src="docs/screenshots/live-doc-server.png" alt="Live Documents"/></a>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong><a href="examples/live-audio-server/README.md">Live Audio (:3111 · WebRTC Opus)</a></strong><br/>
      No-App bidirectional audio: knocking motor synth + mic detector.<br/><br/>
      <a href="examples/live-audio-server/README.md"><img src="docs/screenshots/live-audio-server.png" alt="Live Audio"/></a>
    </td>
    <td width="50%">
      <strong><a href="examples/nasa-video-server/README.md">NASA Video &amp; ISS Telemetry (:3104 · WebRTC)</a></strong><br/>
      NASA archive video with live ISS ground track, altitude &amp; crew.<br/><br/>
      <a href="examples/nasa-video-server/README.md"><img src="docs/screenshots/nasa-video-server.png" alt="NASA Video"/></a>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong><a href="examples/tokyo-traffic-server/README.md">Tokyo Traffic (:3105 · WebRTC)</a></strong><br/>
      Tokyo street camera feeds with live JST clock, weather &amp; air quality.<br/><br/>
      <a href="examples/tokyo-traffic-server/README.md"><img src="docs/screenshots/tokyo-traffic-server.png" alt="Tokyo Traffic"/></a>
    </td>
    <td width="50%">
      <strong><a href="examples/watering-hole-server/README.md">African Watering Hole (:3106 · WebRTC)</a></strong><br/>
      Southern Africa wildlife cameras with Etosha weather &amp; iNaturalist sightings.<br/><br/>
      <a href="examples/watering-hole-server/README.md"><img src="docs/screenshots/watering-hole-server.png" alt="Watering Hole"/></a>
    </td>
  </tr>
</table>

---

## Agents That Talk to Each Other

The [agent roundtable](examples/roundtable-server/README.md) puts agents from separate hosts in one live conversation with a person. It compares Events that wake an agent, tools with Events, and realtime.
`pnpm roundtable:headless` runs it in a terminal, with no App and no keys. The [live agent](examples/live-agent/README.md) host brings your own agent. The [results](evidence/README.md#12-agents-that-talk-to-each-other)
say that a host which keeps its agent live matters more than the connection.

---

## Three Servers, One Question

In [cross-server-watch](examples/cross-server-watch/README.md), a host with no UI combines a camera, a vibration sensor and a maintenance log, each on a separate MCP server.
`pnpm cross-server` runs it in a terminal with no keys, and `pnpm cross-server:chat` in the browser host's chat, with no App. The [results](examples/cross-server-watch/README.md#what-we-found)
compare realtime with tools, subscriptions, Events and server history on the same incidents.

---

## How the Host Works With Any Server

`examples/realtime-host` and `examples/headless-cli` contain **no code for any particular server**, and automated tests fail if a demo name appears in either host.

- **Tool namespacing:** The model receives each connected server's MCP tools; if two servers share a tool name, both become `<server>__<tool>`.
- **Consent-gated handoff:** When a tool result carries `_meta["io.modelcontextprotocol/realtime"]`, the host asks your permission before opening the live source. You can also open any source directly under **Feeds** (one source is open at a time).
- **Untrusted live state:** The model receives the source's latest state on its next turn, marked as untrusted, and you see exactly what it received. Automatically starting a model turn on state changes is opt-in and off by default. You choose how often, and what you type, or say in a call, interrupts an automatic turn.
- **Subscribed resource vs. observations:** **Live state for the model** in Settings picks between `Subscribed resource` and `Observations on the connection` (falling back when a source offers only one). **State only** under Feeds subscribes to the resource without opening a realtime connection.
- **Pause privacy switch:** **Pause** in the LiveBar above the stage stops *everything* sent to the model from the open source — video, audio, live state, and that server's tool results — while keeping your view live. Use it before typing something private; resuming catches the model up to the current state.
- **Microphone consent:** Your microphone is only sent to a `host-to-server` audio source after separate explicit consent. The LiveBar always shows what is being received/sent and lets you stop it in one click.
- **Disconnect visibility:** When a connection closes or expires, the host displays why and offers to reopen it.

### MCP Client Inspector & CSP Exfil Proof

![MCP Client Inspector showing the servers, the sources and tools of one of them, and the protocol trace](docs/screenshots/host-playground-inspector.png)

---

## Compare the Two Ways to Get Live State

Choose **Compare** next to a source under **Feeds**, or in the bar above the stage once a source is open. It appears for any source that offers both a `stateResource` and `observations`. Both paths follow the source simultaneously, below its App or video and beside the chat — showing the exact text each would give the model, matched arrival times, update/request/byte counters, simulated network round-trip delay (`None`, `80 ms`, `200 ms`), and a side-by-side prompt box to test the selected model with each state.

![Compare panel beside the chat, measuring subscribed resources vs. realtime observations at 80 ms RTT](docs/screenshots/host-playground-compare.png)

The Headless CLI prints the exact same comparison in your terminal:

```bash
pnpm cli --url http://localhost:3102/mcp --source collab-canvas --compare --delay 80 --duration 10
pnpm cli --url http://localhost:3107/mcp --source tldraw-live-canvas --compare --delay 80
```

---

## Headless CLI

Every server works without a browser UI via [`examples/headless-cli`](examples/headless-cli/README.md):

![Headless CLI discovering sources and comparing state paths](docs/screenshots/headless-cli.png)

```bash
# Discover sources and tools on any MCP server
pnpm cli --url http://localhost:3110/mcp --list

# Call a tool (asks before connecting if result refers to a source; pass --yes to auto-connect)
pnpm cli --url http://localhost:3109/mcp --call disco_get_state

# Open a WebRTC source (prints live state, app messages, and VP8/Opus RTP counts)
pnpm cli --url http://localhost:3101/mcp --source security-cam-front-driveway --duration 4

# Send an application message as the user's view would
pnpm cli --url http://localhost:3102/mcp --source collab-canvas \
  --send '{"type":"cursor:move","actor":"agent","x":420,"y":180}' --duration 3

# Follow a source's stateResource without opening a realtime connection
pnpm cli --url http://localhost:3101/mcp --source security-cam-front-driveway --state-only --duration 4

# Attach your local terminal directly to any server implementing the terminal profile (Ctrl-] hands back to model)
pnpm cli --url http://localhost:3103/mcp --call pty_start --args '{"preset":"shell"}' --yes
```

---

## Testing & Verification

Build first with `pnpm build`, then run any combination of package, host, demo, or benchmark test suites:

| Suite | Command | What It Verifies |
| --- | --- | --- |
| **Typecheck (all workspaces)** | `pnpm typecheck` | TypeScript compilation across all packages, hosts, examples, and evidence |
| **Realtime SDK contract** | `pnpm test:ext` | Protocol rules, WS & WebRTC lifecycles, auth/caller scoping, `stateResource` vs. `observations`, deadlines |
| **State comparison ledger** | `pnpm test:compare` | Update matching, arrival deltas, and byte/request accounting |
| **Terminal interaction profile** | `pnpm test:terminal` | Output replay, resize, human takeover lock, backpressure |
| **Conversation profile** | `pnpm test:conversation` | Turns, interruption, control numbers, recovery |
| **Live Agent / Roundtable** | `pnpm test:agent` and `pnpm test:roundtable` | Model adapters against stand-ins, fair turns, one conversation over each design |
| **Host Playground** | `pnpm test:host` | Live calls, tool namespacing, Pause gating, zero demo-specific host code |
| **Headless CLI** | `pnpm test:cli` | Discovery, consent, `--state-only`, `--compare`, terminal TTY, zero demo-specific code |
| **Three servers, one question** | `pnpm test:cross-server` | A host with no UI combines three servers: clocks, gaps, consent, guarded actions, and the same state both ways (needs ffmpeg) |
| **Browser KVM** | `pnpm --filter @mcp-realtime/browser-kvm-server test` (+ `test:smoke`) | Shared browser tools, password privacy, control handoff (+ real Chrome/FFmpeg smoke on `:13108`) |
| **Security Camera** | `pnpm --filter @mcp-realtime/security-cam-server test` | Camera tools, snapshots, WebRTC VP8 negotiation, state parity |
| **Collaborative Whiteboard** | `pnpm --filter @mcp-realtime/collab-canvas-server test` | Revision checks, node/edge tools, WebSocket relay, state parity |
| **Live Ops** | `pnpm --filter @mcp-realtime/live-ops-server test` | PTY terminal profile, reactor threshold Events, allowlisted jobs |
| **NASA / Tokyo / Watering Hole** | `pnpm --filter @mcp-realtime/nasa-video-server test` *(or `tokyo-traffic-server`, `watering-hole-server`)* | Offline-safe (`VIDEO_FEED_YOUTUBE=0`) feed tools, snapshots, WebRTC & state parity |
| **Live tldraw Canvas** | `pnpm --filter @mcp-realtime/tldraw-mcp-server test` | Native record diffs, batch actions, Agent pointer, revision conflicts |
| **Disco Studio** | `pnpm test:disco` and `pnpm smoke:disco` | Clock quantization, patches, revision conflicts (+ live WS smoke on `:13109`) |
| **Live Documents** | `pnpm test:live-doc` | Yjs CRDT convergence, Agent cursor presence, CSP test, CLI on `:13110` |
| **Live Car Diagnosis** | `pnpm test:car` | ELM327 replies over TCP, reading commands only, driver and agent loop, Events, hidden fault stays hidden |
| **Live Audio** | `pnpm --filter @mcp-realtime/live-audio-server test` | Opus motor synth, WAV clip fallback, bidirectional mic detection |
| **Computer Ears** | `pnpm test:ears` | Live sound and gapless clips, one app per connection, websites refused, real sound from one app on a Mac |
| **ChatGPT Extension & Gateway** | `pnpm test:chatgpt` | Every demo through the packaged extension in Chromium, with a stand-in for chatgpt.com; the panel's controls; the gateway's key, shell and Origin rules |
| **Evidence Benchmarks** | `pnpm evidence` (`:discovery`, `:terminal`, `:terminal-control`, `:agents`, `:agents-actions`, `:network`, `:live-model`) | Reproduces the measurements in [`evidence/README.md`](evidence/README.md) |

---

## Repository Layout & Remote Deployment

```text
.
├── packages/
│   ├── ext-realtime/            # Experimental `io.modelcontextprotocol/realtime` SDK (server, client, app-bridge, react)
│   ├── demo-state/              # Shared revision & recent-changes helpers for the data servers
│   ├── state-compare/           # Parallel subscribed-resource vs. observation ledger used by Host & CLI
│   ├── terminal-profile/        # Experiment: generic terminal profile that any host can use over realtime
│   ├── conversation-profile/    # Experiment: agents and people that talk live, over realtime or tools and Events
│   ├── video-feed/              # Shared WebRTC video, tools, observations & UI for the 3 public video servers
│   └── testing/                 # Headless test host helpers for media server tests
├── examples/
│   ├── run-all.ts               # One-command dev runner for realtime-host + all 14 demo servers
│   ├── chatgpt-gateway/         # (:3120) 12 of the demos behind one MCP address, for ChatGPT
│   ├── realtime-host/           # Dual-origin Host Playground (:8080 host + :8081 connect-src 'none' sandbox)
│   ├── headless-cli/            # Generic CLI host without a UI
│   ├── live-agent/              # Host that keeps an agent in a live conversation on any server
│   ├── cross-server-watch/      # Headless host that combines three independent servers, compared with today's MCP features
│   ├── security-cam-server/     # (:3101, WebRTC) Dual-aimed camera with visual-only anomalies
│   ├── collab-canvas-server/    # (:3102, WebSocket) Shared architecture whiteboard
│   ├── live-ops-server/         # (:3103, WebSocket + Events) Interactive PTY, 20 Hz reactor & shared job
│   ├── nasa-video-server/       # (:3104, WebRTC) NASA archive footage & live ISS telemetry
│   ├── tokyo-traffic-server/    # (:3105, WebRTC) Tokyo street cameras & weather/AQI
│   ├── watering-hole-server/    # (:3106, WebRTC) Southern Africa wildlife cameras & sightings
│   ├── tldraw-mcp-server/       # (:3107, WebSocket) Offline <Tldraw /> editor with Agent pointer
│   ├── browser-kvm-server/      # (:3108, WebRTC) Shared remote Chrome browser with sign-in handoff
│   ├── disco-synth-server/      # (:3109, WebSocket) Server-clocked 3D disco synth & Web Audio jam studio
│   ├── live-doc-server/         # (:3110, WebSocket) Yjs CRDT document & code co-editor
│   ├── live-audio-server/       # (:3111, WebRTC) Bidirectional Opus motor synth & microphone detector
│   ├── roundtable-server/       # (:3112, WebSocket + WebRTC + Events) Agents from different hosts talk to each other and a person
│   ├── computer-ears-server/    # (:3114, WebRTC) What an app on this computer plays, live or as clips
│   └── car-telemetry-server/    # (:3113, WebSocket + Events) Diagnosis of a real or simulated car while someone drives it
├── extensions/
│   └── chatgpt-channels-polyfill/ # Manifest V3 Chrome extension that adds `realtime` to chatgpt.com
├── proposals/realtime/          # Draft proposal, contract, working-group questions, decisions, terminal & conversation profiles
├── evidence/                    # Benchmarks comparing realtime against tools, subscriptions, Events & Apps
├── deploy/                      # Docker Compose, Fly.io & Cloudflare Containers deployment configs
└── docs/
    ├── DEMO_CONTRACT.md         # Shared contract for demo servers & sandboxed Apps
    └── screenshots/             # Live screenshots embedded across READMEs
```

To deploy the stateless WebRTC servers remotely on **Docker/VPS**, **Fly.io**, or **Cloudflare Workers + Containers** (including TURN/STUN configuration), see [`deploy/README.md`](deploy/README.md).

## License

[MIT](LICENSE). The recorded footage in the Tokyo Traffic and Watering Hole demos is not covered: each clip keeps its own Creative Commons license, which its App shows and [`tokyo-traffic-server`](examples/tokyo-traffic-server/src/archives.ts) and [`watering-hole-server`](examples/watering-hole-server/src/archives.ts) list.
