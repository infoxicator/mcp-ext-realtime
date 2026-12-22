> **Superseded.** The second document, December 2026. Text unchanged, except that one phrase about a vendor's private protocol is omitted. See [decisions.md](../decisions.md) for what changed and why.

# Problem Statement: MCP Realtime (`io.modelcontextprotocol/realtime`)

> **Working Group:** `modelcontextprotocol/transports-wg` (with cross-cutting input from Apps / `SEP-1865` and Events / `SEP-3415`)
> **Status:** Problem Statement & Evidence Collection (pre-SEP — intentionally avoids locking final wire schemas before WG alignment on the interaction model)
> **Related Work:** Tool Streaming ([transports-wg#43](https://github.com/modelcontextprotocol/transports-wg/pull/43)), Pluggable Transports (`SEP-2598`), Separating Data Model from Transport (`SEP-3498`), MCP Events (`SEP-3415`), MCP Apps (`SEP-1865`), MCP Tasks (`ext-tasks`), Stream Authorization Lifetimes (`transports-wg` PRs #67–#70)

---

## 1. Problem

MCP `2026-07-28` established a clean, cloud-native **stateless** core for request/response interactions over Streamable HTTP and `stdio`. Around that core, extensions cover discrete asynchronous triggers (`SEP-3415` Events), long-running job tracking (`ext-tasks`), sandboxed UIs (`SEP-1865` MCP Apps), and—under active investigation in [transports-wg#43](https://github.com/modelcontextprotocol/transports-wg/pull/43)—bounded partial results during tool execution (*Tool Streaming*).

However, a fast-growing class of real-world agentic workloads requires **unbounded, full-duplex, low-latency streams** of live media (audio/video), binary bytes, or high-frequency interactive state:

1. **Remote Live Audio & Video into Multimodal Models:** Live multimodal models (e.g., GPT-Live / Astra, Gemini Live) can now reason over continuous video and audio, yet today's demos almost exclusively bind the user's *local device* camera/microphone. Connecting a *remote* MCP server's camera, HDMI/KVM, 3D printer monitor, or live voice/video room into a model session has no standard MCP path—forcing servers into crude `take_screenshot` polling loops or bespoke out-of-band bridges.
2. **Computer Use & Live Remote Browsers:** Live browser and desktop sessions need continuous low-latency video frames *and* immediate bidirectional pointer/keyboard/control handoff between human and agent.
3. **Human–Agent Live Collaboration (Without `updateModelContext` Round-Trips):** Today's collaborative MCP Apps (e.g., `excalidraw-mcp`, `tldraw` MCP Apps) must debounce user edits (often ~2000ms), serialize entire scene blobs via `callServerTool`, and call `ui/update-model-context`—which per `SEP-1865` updates context silently without waking the model until the next human chat turn.
4. **Interactive Terminals, Debuggers & Supervisory Control:** Real PTYs (raw stdin/stdout/stderr, ANSI alternate screens, terminal resize, `Ctrl-C`) and high-frequency telemetry/hardware supervision (e.g., 20 Hz sensor streams with immediate human or model `E-STOP`) require sub-100ms bidirectional interruption, not one-way SSE logs.
5. **The MCP Apps (`SEP-1865`) Zero-Trust Sandbox Wall:** Sandboxed MCP Apps enforce `connect-src 'none'` by default. When an app tries to build real-time features by opening its own private WebSocket/WebRTC connection from inside the `<iframe>`, four things break at once:
   - **CSP & credential leakage:** The server must punch `connectDomains` holes and pass ad-hoc auth tokens into untrusted iframe JS.
   - **Blind Agent problem:** The Host and Model cannot see what is streaming inside the iframe's private socket, forcing hacky `update-model-context` polling.
   - **Permission friction:** Sandboxed iframes struggle with camera/microphone permissions and enterprise egress policies.
   - **UI lock-in:** Headless, CLI, and voice hosts (which render no iframe) cannot use the real-time capability at all.

Because MCP has no standard way to negotiate a Host-owned realtime transport, every server and host invents incompatible side-channels (OpenAI `oai-events` WebRTC, custom JSON/binary WebSockets, [vendor protocol detail omitted], RTSP URLs returned as opaque strings, or private iframe sockets).

---

## 2. Boundary With Existing MCP Workstreams (Complementary, Not Overlapping)

A primary design goal is keeping a **sharp, non-overlapping boundary** with existing and in-flight MCP specifications:

| Workstream | Core Pattern | Lifecycle | Transport Model | Primary Use Cases |
|---|---|---|---|---|
| **Core MCP (`2026-07-28`)** | Request → Response | Single stateless call | Streamable HTTP / `stdio` | Tools, resources, prompts |
| **Tool Streaming (`transports-wg#43`)** | Bounded server→client partial results *within* `tools/call` | Starts on call; ends at terminal `CallToolResult` (`SEP-3498` Exchange) | In-band on standard MCP transport (SSE / `stdio` notifications; HLS/blob refs) | Diffusion steps, TTS/video generation chunks, progressive OCR, streaming SQL/agent text |
| **MCP Events (`SEP-3415`)** | Unbounded *discrete* server→client occurrences | Cursor-resumable (`poll`, SSE `stream`, `webhook`) | Stateless HTTP + callbacks/SSE | CI failures, PR updates, emails, async alerts |
| **MCP Tasks (`ext-tasks`)** | Durable async job tracking | Poll/wait for terminal job state | Stateless MCP handles | Multi-minute batch jobs, background agents |
| **Pluggable Transports (`SEP-2598`)** | Full MCP carrier replacement | Replaces HTTP/`stdio` for *all* MCP exchanges | Custom carrier (gRPC, AMQP, SLIM, etc.) | Specialized enterprise/embedded MCP deployments |
| **MCP Realtime (This Brief)** | Unbounded **full-duplex live media & bidirectional data handover** | Stateless control-plane negotiation → live out-of-band transport → explicit close / lease expiry | Stateless MCP control plane (`SEP-2133` ext) → Host-owned **WebRTC** or **WebSocket** | Remote A/V into live models, computer use / KVM, human–agent co-editing, interactive PTYs, supervisory telemetry/robotics |

### Why Separate From Tool Streaming (`transports-wg#43`)?

Tool Streaming and MCP Realtime share two adjacent concerns—live multimodal content and User vs. Model supervision—and `streaming-brief.md` explicitly calls out *"conventions for handover and connectivity to live streaming models (realtime voice or video models for example)."*

Keeping Realtime as a **separate `SEP-2133` extension** rather than expanding Tool Streaming protects both efforts:
- **Exchange model mismatch:** Tool Streaming stays cleanly inside `SEP-3498`'s unary `Exchange` (`1 MCPRequest → N notifications → 1 terminal MCPResponse`). Unbounded bidirectional sessions (a live camera, a shared whiteboard, an interactive shell) have no terminal return value and stream continuously *client→server* as well as *server→client*. (Notably, PR #43's own #1 ranked empirical capture—`qwen3-omni-realtime-asr-demo` streaming binary float32 audio over WebSocket—already crosses this boundary.)
- **Media physics & statelessness:** Seconds-scale generation (FLUX steps at ~2.6s, Kokoro HLS segments at ~3.7s) works well over HTTP/SSE. Milliseconds-scale 12–30fps video, 48 kHz Opus audio, and 20–60Hz interactive ops require WebRTC SRTP/UDP or binary WebSockets *outside* stateless HTTP workers.
- **Clean composition:** A standard `tools/call` (or streaming tool) can hand off to a realtime endpoint—giving Tool Streaming a clean escape hatch to live models without forcing every MCP tool implementation to understand SDP, ICE/TURN, or WebSockets.

---

## 3. Empirical Evidence: Working Proof-of-Concept Corpus

To ground the interaction model in real implementation constraints rather than speculation, we built a working reference monorepo modeled on [`modelcontextprotocol/ext-apps`](https://github.com/modelcontextprotocol/ext-apps) using the official MCP TypeScript SDK v2 (`@modelcontextprotocol/server@2.6.0`, `@modelcontextprotocol/client@2.6.0`, `@modelcontextprotocol/ext-apps@2.2.0`) with a dual-origin Host Playground (`:8080` host + `:8081` sandbox enforcing HTTP `Content-Security-Policy: ... connect-src 'none'`), a zero-UI headless CLI, and a consumer-host browser polyfill (`extensions/chatgpt-channels-polyfill/`).

Repo: `infoxicator/mcp-realtime-channels-poc`

### Evidence Matrix (6 Implemented & Verified Live MCP Servers)

| # | Demo Server | Transport & Direction | Media / Payload | What It Empirically Proves |
|---|---|---|---|---|
| 1 | **`security-cam-server`** | **WebRTC** (VP8 RTP + `mcp-control` DataChannel), bidirectional | 640×360 VP8 video + JSON PTZ/spotlight/event alerts | Host patches remote camera `MediaStreamTrack` **directly** onto a live multimodal model PeerConnection (`addTrack` to GPT-Live / Astra) while transferring zero-copy `ImageBitmap` frames to the `connect-src 'none'` iframe. Neither server nor iframe ever sees model API keys; model never sees camera credentials. Verified headlessly via `werift` CLI (203 VP8 RTP packets + DataChannel PTZ). |
| 2 | **`browser-kvm-server`** | **WebRTC** (12fps VP8 RTP + DataChannel), bidirectional | Live Chromium/FFmpeg video + pointer/keyboard/tab input | Proves **Computer Use** over MCP Realtime: seamless Human / Shared / Agent control handoff (clicking viewport reclaims control), model watches live video continuously across handoffs, and server reaps Chromium + FFmpeg within ~10s on client crash/disconnect. |
| 3 | **`collab-canvas-server`** | **WebSocket** (JSON ops), bidirectional | `shape:*`, `edge:*`, `cursor:move` with `actor: human\|agent` | Directly contrasts with `excalidraw-mcp`'s 2000ms debounce + full-scene save + silent `updateModelContext`. Server stays a pure authoritative room (zero AI inside server); Host's Agent observes human ops in ~15ms and streams its own cursor & edits back (`0 updateModelContext turns`). |
| 4 | **`live-doc-server`** | **WebSocket** (Yjs CRDT deltas + presence), bidirectional | Yjs updates + live carets/selections + stateless `doc_*` tools | Proves **CRDT co-editing + hybrid stateless parity**: user highlights text and asks *"What am I highlighting?"* while Agent edits live with its own caret; identical room remains inspectable via stateless `doc_get_state` / `doc_apply_edit` tools. |
| 5 | **`live-ops-server`** | **WebSocket** (JSON + raw binary), bidirectional | Real PTY (stdin/stdout/stderr, alt-screen, resize, `SIGINT`) + 20 Hz telemetry | Proves **interactive PTY + supervisory control**: human and agent share a live shell (`Deploy Wizard`, `Runaway Loop`, `ANSI Monitor`) with instant `Ctrl-C` / `E-STOP` over WS, plus stateless fallback tools (`pty_get_screen`, `pty_send_input`, `pty_send_signal`) and full headless `--terminal` CLI parity. |
| 6 | **`disco-synth-server`** | **WebSocket** (server clock + patches), bidirectional | Beat/bar clock + harmonic/stem patch state (local Web Audio in iframe) | Proves **clock-synchronized low-bandwidth state channels**: server owns the musical clock while the `connect-src 'none'` MCP App renders audio locally, demonstrating that realtime != only raw A/V streams. |

### Concrete Engineering Lessons Learned From Building the Corpus

These were **not theoretical**—each surfaced while running real sessions:

1. **A bare URL/resource is not enough for real WebRTC/WS:**
   - Under remote TURN deployments, servers had to **sanitize private host ICE candidates** and exchange full SDP offers/answers + ICE configs—something a static URI like `camera://ws:9999` cannot express.
   - WebSockets require **short-lived, single-use authorization handoff** so a stateless HTTP OAuth grant can mint an ephemeral socket credential owned exclusively by the Host (never exposed to an iframe).
2. **Zombie resource cleanup requires explicit lifecycle semantics:**
   - Across `security-cam-server` (`ffmpeg`), `browser-kvm-server` (headless Chromium + `ffmpeg`), and `live-ops-server` (spawned PTYs), client crashes or tab closures immediately leaked OS processes until both **explicit stateless close** and **server-side disconnect/liveness reaping** were enforced.
3. **Agent-in-Host vs. Agent-in-Server discipline matters:**
   - An early build of `collab-canvas-server` accidentally placed collaborative agent reactions inside the MCP server. Moving the agent into the Host proved the true architectural boundary: **the MCP server only owns authoritative state/media; the Host's model/agent is just another participant on the channel**.
4. **Two distinct model consumption patterns emerged:**
   - **Native live A/V models** (GPT-Live / Astra) consume the Host's remote WebRTC `MediaStreamTrack` directly (`modelPc.addTrack(remoteTrack)`).
   - **Turn-based text/voice models** cannot drink a 20–60Hz firehose without exploding context; they needed a Host-side **channel inspection / threshold trigger bridge** (e.g., inspecting live canvas/selection state on demand or waking on thermal/error triggers) while still pushing raw actions back immediately.
5. **Channel message schemas are mandatory to avoid Host hardcoding:**
   - Without server-advertised schemas (`clientMessageSchema` / `serverMessageSchema`, analogous to `SEP-3415`'s `inputSchema`/`payloadSchema`), the Host had to hardcode demo message shapes. Advertising JSON Schemas on channel descriptors made both the Host inspector and headless CLI self-describing.
6. **Polyfill viability on existing hosts:**
   - Building `extensions/chatgpt-channels-polyfill/` demonstrated that keeping the extension decoupled over stateless MCP allows progressive adoption on hosts before native support lands (aligned with `AgentPolyfill`).

---

## 4. Interaction Model & Key Design Questions for `transports-wg`

Per working-group practice, we intentionally **do not lock a final wire schema here**. Instead, we lay out the core architectural questions that need consensus before drafting a formal SEP.

### Question 1: Why Not Just Expose a Resource Like `camera://ws:9999`?

A tempting minimal design—especially for A/V—is for a server to expose an ordinary MCP Resource (or tool output) containing a transport address such as `camera://ws:9999` or `rtsp://...`.

**Where a bare resource URI works:**
- Unauthenticated local loopback feeds with fixed codecs and one-way consumption (e.g., a local webcam daemon on `127.0.0.1`).

**Where a bare resource URI breaks down (observed across our 6 demos):**
1. **Authorization & zero-trust handover:** A remote MCP server already authenticates the Host via OAuth on Streamable HTTP. A static `ws://` URI either embeds long-lived secrets in a resource payload (leaking them into model context and logs) or forces an out-of-band auth scheme. A stateful upgrade needs a **stateless negotiation step** that mints a short-lived, single-use credential/ticket bound to the Host's existing OAuth grant—and respects **authorization deadlines and mid-stream revocation** (`transports-wg` PRs #67–#70).
2. **WebRTC requires two-way signaling:** WebRTC cannot start from a URL alone; it requires an **SDP offer/answer exchange** (codec negotiation, media direction, DataChannel labels) plus ICE/TURN configuration.
3. **Parameterized & per-session resources:** Opening a PTY, browser tab, document room, or specific camera requires validated input parameters (like `inputSchema` in `tools` and `events`), producing an explicit server-minted **session handle** for teardown and correlation.
4. **Teardown & resource reaping:** Servers spawning `ffmpeg`, Chromium, or PTY subprocesses need an idempotent close signal (`sessionId`) paired with transport disconnect detection.
5. **Typed bidirectional contracts & supervision:** Hosts need to know *before connecting* what transports (`webrtc`, `websocket`), media kinds (`video`, `audio`, `binary`, `json`), message schemas, and supervision semantics (`user`, `model`, `both`) an endpoint supports.

> **Open WG Question 1:** Can the negotiation step be cleanly expressed by extending `resources` (e.g., a parameterized resource-subscribe/negotiate flow), via a **tool-call handoff**, or as a lightweight **dedicated extension primitive** (`realtime/list`, `realtime/open`, `realtime/close`, optional `realtime/refresh`)?
> *Initial observation from the PoC:* **Discoverable endpoints + optional tool-initiated handoff** worked best—a model can either discover live endpoints directly *or* invoke a semantic tool (`connect_camera_feed`) whose result points the Host at the realtime endpoint (and optional `ui://` MCP App), bridging cleanly with PR #43's Tool Streaming brief.

---

### Question 2: Is Live A/V Separate From General Bidirectional Data?

There is a legitimate architectural tension here:
- **Case for splitting A/V from General Realtime:**
  - Live A/V is dominated by WebRTC (SDP, ICE/TURN, VP8/H.264/Opus, `MediaStreamTrack` routing directly into multimodal models) and may benefit from media-specific conventions (resolution, FPS, audio formats, mute/barge-in).
  - General bidirectional streams (whiteboards, CRDT docs, PTYs, telemetry, clocks) are dominated by WebSockets (JSON + raw binary frames) with no SDP/ICE machinery.
- **Case for one thin control-plane envelope with transport profiles:**
  - **Real A/V demos are hybrid:** Both `security-cam-server` and `browser-kvm-server` needed **WebRTC media tracks AND bidirectional DataChannel control messages** in the same session. Meanwhile, PR #43's #1 audio capture (`qwen3-omni-realtime-asr-demo`) streams **raw binary float32 audio over WebSocket**, not WebRTC.
  - Discovery, OAuth handover, auth deadlines, teardown, Model vs. User supervision, and MCP App dual fan-out are **identical** across WebRTC and WebSocket.
  - Separating the **control-plane envelope** (discovery, open/negotiate, close, auth expiry) from **pluggable transport profiles** (`websocket` profile vs. `webrtc` profile) lets a Host or Server implement only `websocket`, only `webrtc`, or both—without creating two competing realtime extensions.

> **Open WG Question 2:** Should `transports-wg` pursue one thin realtime control-plane extension with modular `websocket` and `webrtc` transport profiles, or spin out a dedicated A/V / Media Interest Group?

---

### Question 3: Consuming vs. Producing Across `sHTTP` and `STDIO`

Realtime interactions vary along **two axes**: who produces/consumes the stream, and how the MCP server is hosted.

| Direction Pattern | Concrete Example | Model / Host Role |
|---|---|---|
| **Server → Host (Server-producing)** | Security camera feed, 20 Hz telemetry | Host consumes remote track/stream; fans out to live model and/or UI. |
| **Host → Server (Host-producing)** | Live mic into remote ASR (`qwen3-omni-realtime-asr-demo`), device camera to remote vision analyzer | Host attaches local mic/cam or binary stream upstream; server processes continuously. |
| **Full-Duplex (Both)** | Computer use (`browser-kvm`), live voice call, interactive PTY (`live-ops`), collaborative canvas/CRDT (`collab-canvas`, `live-doc`) | Both sides continuously emit and react (including sub-100ms interrupts / control handoff). |

**How this behaves across core MCP transports:**
- **Over Stateless Streamable HTTP (`sHTTP`):**
  - Core MCP HTTP endpoints (`POST /mcp`) remain **100% stateless** behind standard round-robin load balancers or serverless edges (Cloudflare Workers, AWS Lambda).
  - Negotiation runs as a single stateless HTTP request that returns an explicit handle + short-lived transport endpoint/ticket (e.g., `wss://...` pinned to a stateful actor/pod, or a WebRTC SDP answer pointing at a direct P2P/TURN media peer).
  - Raw media and high-frequency frames **never** traverse stateless HTTP workers.
- **Over `STDIO` (Local Subprocesses):**
  - `STDIO` servers have no listening port by default (a key security property highlighted in `proposals/http-over-stdio/problem-statement.md`).
  - How should a local `stdio` server expose a realtime channel? Three candidates to evaluate:
    1. **Ephemeral loopback socket** (`ws://127.0.0.1:<ephemeral>` or local WebRTC ICE) protected by a single-use random ticket minted over `stdio` (simple, works today with zero `stdio` framing changes, though opens a loopback port).
    2. **Unix domain socket / named pipe** negotiated over `stdio` (no TCP port at all; preserves local OS permissions).
    3. **Multiplexed binary stream over `HTTP/2 over STDIO`** (aligning directly with `transports-wg` PR #79 once HTTP/2-over-STDIO lands!).

> **Open WG Question 3:** What is the preferred local transport binding for `stdio` servers—ephemeral authenticated loopback, Unix domain sockets, or multiplexing over HTTP/2-over-STDIO?

---

### Question 4: Clear Responsibility Split (Host vs. Server vs. Model vs. MCP App)

From our PoC, a clean separation of concerns prevents both security regressions and domain bloat:

| Component | Owns | Explicitly Does NOT Own |
|---|---|---|
| **MCP Server** | Authoritative live state/media source, schema & capability declaration, ephemeral ticket/SDP negotiation, OAuth enforcement & deadline revocation, OS resource cleanup (`ffmpeg`/Chrome/PTY). | Model API keys, LLM prompting/reasoning, UI rendering, or domain-specific agent loops. |
| **MCP Host** | OAuth credentials, single WebSocket/WebRTC transport lifecycle, enterprise egress policy, **dual fan-out** (routing stream to Model + optional MCP App), backpressure/windowing for text models, direct `MediaStreamTrack` patching for live A/V models. | Server-side media transcoding or domain-specific business rules. |
| **Model / Agent** | Reasoning over live media or windowed/triggered channel context; issuing structured channel actions or tool calls. | Raw sockets, SDP/ICE, OAuth tokens, or iframe DOM. |
| **MCP App (`SEP-1865`, optional)** | Interactive human viewport rendering streams relayed over `AppBridge` while keeping `connect-src 'none'` intact. | Direct network sockets, auth secrets, or exclusive ownership of the live stream (servers must still work headlessly). |

---

### Question 5: Extension (`SEP-2133`) vs. Core vs. Pluggable Transport (`SEP-2598`)

- **`SEP-2598` (Pluggable Transports)** defines how an alternative carrier (gRPC, AMQP, SLIM) replaces `stdio`/HTTP for *all* MCP exchanges, and explicitly puts transport discovery and in-band transport negotiation out of scope.
- **MCP Realtime** does *not* replace `stdio` or stateless `sHTTP` for normal MCP calls; it uses them as the **control plane** to negotiate an optional out-of-band realtime channel on demand.
- Therefore, structuring MCP Realtime as a **`SEP-2133` Protocol Extension (`io.modelcontextprotocol/realtime`)**—with **Core Realtime** completely decoupled from **`SEP-1865` MCP Apps** (and an optional companion profile for host-to-iframe `AppBridge` relay)—gives:
  - Zero breaking changes to stateless `2026-07-28` core or existing SDKs,
  - Clean interoperability with headless/CLI/voice hosts, and
  - Immediate real-world testing via host polyfills before native adoption.

---

## 5. Proposed Next Steps for `transports-wg`

1. **Review & refine this Problem Statement** alongside [transports-wg#43](https://github.com/modelcontextprotocol/transports-wg/pull/43) to confirm the exact boundary between *Tool Streaming* (bounded `tools/call` partial results) and *MCP Realtime* (unbounded bidirectional media/data handover).
2. **Decide the interaction model** (Question 1: dedicated extension primitive + tool-handoff convention vs. resource-based model) and **A/V vs. general scope** (Question 2).
3. **Evaluate authorization lifetime & revocation alignment** with `transports-wg` PRs #67–#70 (`expiresAt`, lease refresh, close reason codes) and **local `stdio` transport bindings** (Question 3).
4. **Keep `SEP-1865` MCP App bridging decoupled** as a companion profile once Core Realtime semantics settle.
5. **Use the 6-demo empirical corpus** (`security-cam`, `browser-kvm`, `collab-canvas`, `live-doc`, `live-ops`, `disco-synth` + `headless-cli`) as a living testbed to validate candidate SEP designs before finalizing schemas.
