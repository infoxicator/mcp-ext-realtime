# MCP Realtime Host Playground (`@mcp-realtime/realtime-host`)

A **dual-origin web host** modeled on `@modelcontextprotocol/ext-apps/examples/basic-host`. It discovers any number of stateless MCP servers, owns every realtime WebSocket and WebRTC connection on behalf of the user, renders sandboxed MCP Apps under tamper-proof HTTP `Content-Security-Policy: connect-src 'none'`, and bridges live video, audio, and state to multimodal models.

Just like [`headless-cli`](../headless-cli/README.md), `realtime-host` contains **zero code specific to any demo server** — a unit test fails if any demo name appears in its source.

## Screenshots

### Chat & Live Sandboxed Stage
![Host Playground Chat and Stage](../../docs/screenshots/host-playground-chat.png)

### Compare Panel — Subscribed Resource vs. Observations
![Host Playground Compare panel beside the chat](../../docs/screenshots/host-playground-compare.png)

### MCP Client Inspector & CSP Verification
![Host Playground MCP Client Inspector](../../docs/screenshots/host-playground-inspector.png)

## How It Works

```mermaid
flowchart LR
  subgraph Servers["Stateless MCP Servers (:3101–:3113)"]
    MCP["/mcp (Stateless HTTP 2026-07-28)"]
    RT["/realtime/ws & WebRTC (werift)"]
  end

  subgraph Host["Host Origin (:8080)"]
    UI["Chat + Compare / MCP Client UI"]
    Ctrl["SourceController (Auth, Consent, Pause, Mic)"]
    Relay["RealtimeAppRelay (postMessage + ImageBitmap)"]
    Bridge["LiveModelBridge (OpenAI / Claude / Gemini / Astra / Mock)"]
  end

  subgraph Sandbox["Sandbox Origin (:8081)"]
    Frame["Sandboxed MCP App iframe\nHTTP CSP: connect-src 'none'"]
  end

  Ctrl <-->|"initialize, tools/call, realtime/open"| MCP
  Ctrl <-->|"Single Host-Owned WS or WebRTC"| RT
  Ctrl --> Relay
  Relay <-->|"Zero-copy ImageBitmap + app msgs"| Frame
  Ctrl -->|"State + Video/Audio (when unpaused)"| Bridge
```

### Dual-Origin Security Model

1. **Host Server (`http://localhost:8080`)**: Serves the playground UI, `/api/servers`, `/api/providers`, and local API proxies for OpenAI, Anthropic, Gemini, and GPT-Live WebRTC sessions (so server-side environment API keys never leak to the browser).
2. **Sandbox Server (`http://localhost:8081`)**: Serves `sandbox.html` on a **separate origin** with an HTTP `Content-Security-Policy` enforcing `connect-src 'none'`. Sandboxed MCP App iframes have zero direct `fetch()`, `WebSocket`, or `RTCPeerConnection` access — all realtime traffic flows through the Host's `RealtimeAppRelay`.

### Two Views, and a Compare Panel

- **Chat**: Split view with the live sandboxed App / WebRTC video / live state on the left and a multi-provider model conversation on the right. Includes the **Feeds** picker (with a **State only** option that follows `stateResource` without opening a realtime connection), inline **Model** selector, and **LiveBar** above the stage showing active media/state, **Pause** (halts everything sent to the model — video, audio, state, and that server's tool results — while keeping your view live), audio mute, and microphone consent controls.
- **Follow**, under **Feeds**: follows several sources at once in the background, next to the one you have open, and keeps the last 30 seconds so that the model can look back. The model can also ask to follow one. Used by [`cross-server-watch`](../cross-server-watch/README.md).
- **Compare**, a panel in the Chat view: Opens from **Feeds** or from the bar above the stage, for any source that exposes both a `stateResource` and `observations`. Follows both at once, below its App or video, while the chat stays usable. Shows matched update timestamps, arrival delta, request counts, wire bytes, simulated network round-trip delay (`0`, `80`, or `200` ms), and lets you ask the selected model the same question with each state.
- **MCP Client**: Full protocol inspector listing all connected servers (plus an **Add** bar for any remote `https://<host>/mcp` URL), tools (clickable to invoke), realtime sources, live connection stats, **CSP (`connect-src 'none'`) exfil proof status**, and the raw JSON-RPC wire log.

## Supported Model Providers

| Provider | Vision / Media | Setup |
| --- | --- | --- |
| **Mock (no key, not a model)** *(default)* | Live state only; calls any tool you name (e.g. `doc_get_state`, `disco_apply_patch {"bpm":128}`) | Works out of the box, no API key needed |
| **OpenAI Agent** (`gpt-6.2-sol`, `gpt-6.3-astra`, `gpt-6.1-sol`) | Video frames + live state + tools | `OPENAI_API_KEY` env var or Settings UI |
| **GPT-6.3 Astra Live** (WebRTC) | Direct remote WebRTC video `addTrack` + bidirectional voice + tools | `OPENAI_API_KEY` env var or Settings UI |
| **Anthropic Claude** (`claude-opus-5-6`, `claude-sonnet-4-5`) | Video frames + live state + tools | `ANTHROPIC_API_KEY` env var or Settings UI |
| **Gemini Agent** (`gemini-4-neon`, `gemini-2.5-pro`, `gemini-2.5-flash`) | Video frames + live state + tools | `GEMINI_API_KEY` env var or Settings UI |
| **Gemini Live** (`gemini-4-live`, WebSocket) | Voice call or typed chat, 1 fps video + live state + tools. In a call with a microphone it does not get the source's sound, because it takes one sound only | Browser `GEMINI_API_KEY` in Settings UI |

## How to Run

### With all demo servers (recommended)

```bash
pnpm install
pnpm build:ext && pnpm build:host && pnpm build:cli
pnpm start
```

Open **http://localhost:8080**.

### Standalone (pointing at specific or remote servers)

```bash
# Default local servers (ports 3101–3113)
pnpm build:ext && pnpm build:host
pnpm host

# Or point at custom / remote HTTPS MCP servers:
SERVERS='["https://mcp-nasa-live.fly.dev/mcp","http://localhost:3108/mcp"]' \
  HOST_PORT=8090 SANDBOX_PORT=8091 \
  pnpm --filter @mcp-realtime/realtime-host start
```

### Let the agent follow live changes

By default, the model sees the live state when you send a message. In **Settings**, turn on **Let live changes start a turn** to have it act by itself, then choose **How often**:

- At most every 10 seconds (default), at most every 3 seconds, or one after another while the state changes. Each turn is a paid request. Gemini Live never goes below 10 seconds.
- What you type interrupts an automatic turn. Tool calls that already finished are kept.
- **In a GPT-Live call with one of the two faster settings**, the host runs these turns itself, with the **Delegation model** from Settings, or else `gpt-6.2-sol`. It passes a sentence to the voice only when there is something to say, and only after the tool that goes with it has worked. When you speak, it stops at once, and goes on 1.2 s after your last word.
- In the two faster settings, the model can answer that it has nothing to say, and the chat hides that answer.

### Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST_PORT` | `8080` | Port for the Host UI and proxy API |
| `SANDBOX_PORT` | `8081` | Separate origin port for `sandbox.html` (`connect-src 'none'`) |
| `SERVERS` | Local `:3101`–`:3113` | JSON array of MCP server `/mcp` URLs to discover on startup |
| `OPENAI_API_KEY` | — | Enables OpenAI Agent & GPT-6.3 Astra Live WebRTC calls |
| `ANTHROPIC_API_KEY` | — | Enables Anthropic Claude tool + vision loop |
| `GEMINI_API_KEY` | — | Enables Gemini Agent tool + vision loop |

## How to Test

```bash
pnpm test:host
# or directly:
pnpm --filter @mcp-realtime/realtime-host test
```

The tests verify live call session setup, tool namespacing (`<server>__<tool>` on collision), Pause privacy gating, consent handling, and assert that `realtime-host` contains no demo-server-specific code.
