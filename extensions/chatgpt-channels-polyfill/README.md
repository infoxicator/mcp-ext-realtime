# MCP Channels Polyfill for ChatGPT Live (`io.modelcontextprotocol/realtime`)

A self-contained **Chrome Extension (Manifest V3)** that polyfills `io.modelcontextprotocol/realtime` directly on **`https://chatgpt.com/*`** so **real ChatGPT Live Voice+Video** can see a remote MCP server's live WebRTC video feed (such as Demo 1: `security-cam-server` on `http://localhost:3101/mcp`, or any configured stateless Streamable HTTP MCP server).

![MCP Channels Polyfill Chrome extension popup](../../docs/screenshots/chatgpt-polyfill-popup.png)

---

## How It Works

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Chrome Extension (Manifest V3)                                          │
│                                                                         │
│  background.js (Service Worker)                                         │
│    └─ Stateless Streamable HTTP MCP JSON-RPC (bypasses chatgpt.com CSP) │
│       • initialize -> notifications/initialized                         │
│       • realtime/list                                                   │
│       • realtime/open (WebRTC SDP offer -> answer)                      │
│       • realtime/close                                                  │
│                                                                         │
│  content-bridge.js (ISOLATED world, document_idle)                      │
│    ├─ Bridges popup.html & floating in-page HUD <-> page-hook.js        │
│    └─ Intercepts MCP App iframe signals (connect_camera_feed /          │
│       realtime/request-open / realtime/ready / realtime/app)               │
│                                                                         │
│  page-hook.js (MAIN world, document_start)                              │
│    ├─ Hooks RTCPeerConnection, RTCRtpSender.replaceTrack, getUserMedia  │
│    ├─ Negotiates MCP WebRTC PeerConnection + `mcp-realtime` DataChannel │
│    ├─ Hot-swaps ChatGPT's outgoing video RTCRtpSender via               │
│    │  sender.replaceTrack(remoteTrack) — same browsing context!         │
│    └─ Cleanly restores your real webcam on Disconnect                   │
└─────────────────────────────────────────────────────────────────────────┘
```

### Why the `background.js` + `MAIN`-world split?
1. **`chatgpt.com` enforces a strict Content-Security-Policy (`connect-src`)** that blocks direct page `fetch()` calls to `http://localhost:3101/mcp` or arbitrary HTTPS tunnels. Running stateless MCP HTTP calls inside `background.js` (with `host_permissions`) cleanly bypasses page CSP and Private Network Access blocks.
2. **WebRTC `MediaStreamTrack` objects cannot cross worlds**, so `RTCPeerConnection` negotiation runs inside `page-hook.js` (`world: "MAIN"`). When the remote VP8 track arrives, it lives in the exact same browsing context as ChatGPT's `RTCPeerConnection`, enabling native `sender.replaceTrack(remoteTrack)`.

---

## Step-by-Step Setup & Demo Walkthrough

### 1. Start the MCP Security Camera Server

From the repository root:

```bash
# Simulated security camera (default, works everywhere with ffmpeg installed)
pnpm --filter @mcp-realtime/security-cam-server dev
```

Or use a real source if desired:
- `SOURCE=webcam pnpm --filter @mcp-realtime/security-cam-server dev` (macOS AVFoundation webcam)
- `SOURCE=screen pnpm --filter @mcp-realtime/security-cam-server dev` (screen capture)
- `SOURCE=rtsp://... pnpm --filter @mcp-realtime/security-cam-server dev` (real IP/RTSP camera)

Verify the server is up at `http://localhost:3101/health`.

### 2. Load the Extension Unpacked in Chrome

1. Open Chrome and navigate to `chrome://extensions`.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select:
   ```text
   extensions/chatgpt-channels-polyfill
   ```
4. Pin **MCP Channels Polyfill** to your toolbar (optional — there is also an unobtrusive floating HUD pill on `chatgpt.com`).

### 3. Attach the MCP Camera Feed to ChatGPT Live Voice+Video

1. Open **[https://chatgpt.com](https://chatgpt.com)** (if already open, refresh once so `page-hook.js` loads at `document_start`).
2. Click the **MCP Channels** floating pill in the bottom-right corner (or open the toolbar popup):
   - Leave the MCP Server URL as `http://localhost:3101/mcp` (or enter a remote HTTPS MCP server URL).
   - Click **Discover** to run stateless `initialize` → `realtime/list` and verify `security-cam-feed`.
   - Choose a camera (`Front Driveway` or `Back Patio`).
   - Click **Attach to ChatGPT Live Video**.
3. You'll see the mini live WebRTC video preview, live `scene:state` telemetry (PTZ, Spotlight, Anomaly), and the status badge:
   - **`Waiting for ChatGPT Voice+Video session`** before you turn on video in ChatGPT.
4. Start **ChatGPT Live Voice+Video** and enable the camera button in ChatGPT.
   - The hook automatically intercepts ChatGPT's outgoing video `RTCRtpSender` / `getUserMedia` call and swaps in the live MCP WebRTC camera feed!
   - The badge flips to **`Hooked into ChatGPT RTCRtpSender (active)`**.
5. Ask ChatGPT out loud:
   > *"What do you see on my security camera?"*
6. While talking to ChatGPT, click **Person at Door**, **Delivery Van**, **Package Left**, **Spotlight**, or **Pan/Zoom** in the floating HUD or popup — the server updates the live VP8 stream over the `mcp-realtime` DataChannel and ChatGPT sees the change in real time!
7. Click **Disconnect & Restore Webcam** at any time to cleanly close the MCP channel (`realtime/close`) and swap your real webcam track back into ChatGPT.

> **Order doesn't matter:** You can start ChatGPT Voice+Video *first* and click **Attach** afterward (immediate `sender.replaceTrack` hot-swap), *or* click **Attach** first and then turn on ChatGPT Video (`getUserMedia` + `addTransceiver` interception).

---

## Optional: Wiring into ChatGPT's Native MCP Connector (`cloudflared`)

If you also want ChatGPT to invoke `list_cameras` / `connect_camera_feed` as a remote MCP tool connector:

1. Expose your local `security-cam-server` over HTTPS using Cloudflare Tunnel:
   ```bash
   cloudflared tunnel --url http://localhost:3101
   ```
2. Copy the generated `https://<random>.trycloudflare.com` URL and register `https://<random>.trycloudflare.com/mcp` in ChatGPT's MCP Connector settings.
3. In the extension popup, you can point the **MCP Server URL** either at `http://localhost:3101/mcp` (fastest local WebRTC) or at `https://<random>.trycloudflare.com/mcp` (the popup will prompt for optional host permission).
4. When ChatGPT renders the `ui://security-cam/mcp-app.html` MCP App iframe or posts a `connect_camera_feed` / `realtime/request-open` signal, the extension detects it, surfaces a one-click **Attach** banner (or auto-attaches if toggled on), and relays live `scene:state` + `ImageBitmap` video frames into the sandboxed iframe.

---

## Verification

Run the included Node verification suite from the repository root (or inside this directory):

```bash
node extensions/chatgpt-channels-polyfill/verify.mjs
```

It verifies:
1. `manifest.json` Manifest V3 schema, permissions, `world: "MAIN"` + `world: "ISOLATED"` content scripts, and presence of all referenced assets/icons.
2. JavaScript syntax checks (`node --check`) across all extension scripts.
3. Unit tests for Streamable HTTP SSE/JSON-RPC parsing (`mcp-http.js`).
4. A real end-to-end stateless Streamable HTTP `initialize` → `notifications/initialized` → `realtime/list` → `realtime/open` → `realtime/close` round-trip against `examples/security-cam-server` running on temporary port `13111`.
