> **Superseded.** The first brief, December 2026. Text unchanged. See [decisions.md](../decisions.md) for what changed and why.

# MCP Realtime Brief

## Goal

Enable MCP servers and hosts to negotiate **unbounded, full-duplex, low-latency realtime channels** (live audio/video, computer use, interactive terminals, and collaborative state) over stateless MCP, with clear supervision and handover conventions for both **live multimodal models** and **sandboxed MCP Apps**.

## Core Principle

Real-world agentic applications increasingly require continuous, bidirectional interaction that cannot be modeled as a bounded request/response tool call or as discrete asynchronous events. Concrete examples include:

- **Remote Live Audio & Video into Multimodal Models:** Connecting a remote security camera, homelab HDMI/KVM, 3D printer camera, or live voice/video room directly into a live multimodal model (e.g., GPT-Live / Astra, Gemini Live) alongside the user.
- **Computer Use & Live Remote Browsers:** Streaming a live browser or desktop viewport with instantaneous Human / Shared / Agent control handoff and click-to-reclaim input.
- **Human–Agent Real-Time Collaboration:** Shared whiteboards, document/code CRDT editors, and synchronized state rooms where human and agent edits and cursors converge in milliseconds without `updateModelContext` turn round-trips.
- **Interactive Terminals & Supervisory Hardware Control:** Full-duplex PTYs (stdin, stdout/stderr, ANSI alt-screen, resize, `Ctrl-C`) and high-frequency telemetry streams with immediate human or model `E-STOP` / interrupt capability.

MCP currently covers:
- **Stateless request/response** (Core MCP `2026-07-28`),
- **Discrete asynchronous notifications** (`SEP-3415` MCP Events),
- **Long-running job tracking** (`ext-tasks`),
- **Bounded partial results within a single `tools/call`** (Tool Streaming, `transports-wg#43`), and
- **Sandboxed interactive UIs** (`SEP-1865` MCP Apps, enforcing `connect-src 'none'` by default).

None of these provide a standard, zero-trust way for a **stateless MCP server** to hand over a **long-lived, bidirectional media or binary/JSON stream** to an MCP Host—leaving servers to either poll tools in loops, punch `connectDomains` CSP holes in MCP App iframes (blinding the model), or invent bespoke WebSocket/WebRTC side-channels.

## Relationship to Tool Streaming (`transports-wg#43`)

This work is **complementary** to Tool Streaming, not a replacement:
- **Tool Streaming (`transports-wg#43`)** solves *bounded* partial results inside a `tools/call` exchange (diffusion denoising steps, TTS/video generation chunks, progressive OCR, large database queries) over standard MCP transports.
- **MCP Realtime** solves *unbounded, full-duplex, low-latency* channels (WebRTC media + DataChannels, binary/JSON WebSockets) via an **out-of-band transport handover** negotiated over stateless MCP—directly addressing the *"handover and connectivity to live streaming models"* requirement noted in `streaming-brief.md` without loading WebRTC/socket complexity onto bounded tool calls.

## Key Requirements

A Realtime specification (proposed initially as a `SEP-2133` protocol extension, working ID `io.modelcontextprotocol/realtime`) should:

- Keep core MCP (`2026-07-28` Streamable HTTP and `stdio`) **stateless** and unchanged, respecting `SEP-2598` (Pluggable Transports).
- Standardize **discovery, authorization handover, negotiation, and teardown** for Host-owned live transports (e.g., WebRTC and WebSocket), including auth lifetimes and deterministic server-side resource cleanup.
- Distinguish **consuming, producing, and full-duplex** roles cleanly across both remote Streamable HTTP and local `stdio` servers.
- Support explicit **Model vs. User supervision** and **dual fan-out**—allowing a Host to route one live stream concurrently to a live model and an optional locked-down MCP App (`connect-src 'none'`), while remaining 100% usable by headless/CLI/voice hosts.
- Preserve clear boundaries with `tools/call`, `resources`, `ext-events`, `ext-tasks`, and `ext-apps`.

## Key Design Decisions to Resolve in `transports-wg`

1. **Interaction Model:** Should realtime connections be modeled as a dedicated extension primitive (`realtime/*`), a tool-call handover, a specialized resource, or a combination (discoverable endpoints + tool-initiated handoff)?
2. **Scope Split (A/V vs. General):** Should live audio/video (WebRTC) and general bidirectional data/binary streams (WebSocket) share one control-plane negotiation envelope with transport profiles, or be specified separately?
3. **Why Not Just a Resource URI (`camera://ws:9999`)?** What minimum negotiation infrastructure is required for auth/tickets, SDP/ICE/TURN, schema discovery, and lifecycle cleanup?
4. **Transport Mapping (`sHTTP` vs. `stdio`):** How should out-of-band realtime channels work for both remote stateless HTTP servers and local `stdio` subprocesses (including future HTTP-over-STDIO)?
5. **MCP Apps Integration:** Keep core Realtime decoupled from `SEP-1865`, with a separate optional companion profile for host-to-iframe bridging (`AppBridge` + transferable media frames).
