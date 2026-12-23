# MCP Channels Polyfill for ChatGPT (`io.modelcontextprotocol/realtime`)

A **Chrome extension (Manifest V3)** that shows a live MCP video source to **ChatGPT Voice on chatgpt.com**. ChatGPT only offers its camera button in the phone app. The extension opens the source over MCP `realtime` and puts its video where the camera would go. It also shows [sources that only have data](#sources-with-data-and-no-video).

![MCP Channels Polyfill Chrome extension popup](../../docs/screenshots/chatgpt-polyfill-popup.png)

## Does ChatGPT really see it?

Yes, when tested on chatgpt.com with a Plus account on 2026-12-23. Voice on the web already negotiates a send-only H.264 video line and never puts a track on it. `replaceTrack` fills it, with no change to the session.

| Sent as video | What ChatGPT answered |
| --- | --- |
| A test card: "HERON 82" on green, with a moving orange square | "It says “HERON 82.” The background is green, and the moving square is orange." |
| Changed during the call: "OTTER 15" on blue, with a moving red circle | "It now says “OTTER 15,” and a red circle is moving across a blue background." |
| The live ISS camera, from `nasa-video-server` through `page-hook.js` | "I can see deep blue Earth below, scattered with white cloud bands. A large white spacecraft structure fills the upper right, with a grey ladder-like strip […] drifting steadily past" |

These runs loaded `page-hook.js` into the page directly. The packaged extension was tested in Chromium against a stand-in for chatgpt.com. OpenAI does not document video on the web, so it can stop at any time. The panel reports what the connection really does, and pictures in messages still work without it.

**Which model sees it:** in Voice, OpenAI's live model does, and it passes harder questions to a larger one. To give frames to the model you picked in the chat, add pictures to a message.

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
│    └─ Intercepts MCP App iframe signals (a realtime reference /         │
│       realtime/request-open / realtime/ready / realtime/app)            │
│                                                                         │
│  page-hook.js (MAIN world, document_start)                              │
│    ├─ Hooks RTCPeerConnection, RTCRtpSender.replaceTrack, getUserMedia  │
│    ├─ Negotiates MCP WebRTC PeerConnection + `mcp-realtime` DataChannel │
│    ├─ Fills ChatGPT's empty video RTCRtpSender via                      │
│    │  sender.replaceTrack(remoteTrack) — same browsing context!         │
│    ├─ Adds pictures to the message you are writing                      │
│    └─ Stops sending on Disconnect. Never sends a webcam by itself       │
└─────────────────────────────────────────────────────────────────────────┘
```

### Why the `background.js` + `MAIN`-world split?
1. **`chatgpt.com` enforces a strict Content-Security-Policy (`connect-src`)** that blocks direct page `fetch()` calls to `http://localhost:3101/mcp` or arbitrary HTTPS tunnels. Running stateless MCP HTTP calls inside `background.js` (with `host_permissions`) cleanly bypasses page CSP and Private Network Access blocks.
2. **WebRTC `MediaStreamTrack` objects cannot cross worlds**, so `RTCPeerConnection` negotiation runs inside `page-hook.js` (`world: "MAIN"`). When the remote VP8 track arrives, it lives in the exact same browsing context as ChatGPT's `RTCPeerConnection`, enabling native `sender.replaceTrack(remoteTrack)`.

---

## Try it with the ISS

1. From the repository root (needs FFmpeg, and `yt-dlp` for the live stream):
   ```bash
   pnpm install && pnpm build:ext && pnpm --filter @mcp-realtime/nasa-video-server build
   pnpm chatgpt:iss
   ```
2. In `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select `extensions/chatgpt-channels-polyfill`. Refresh chatgpt.com.
3. Open **MCP Channels** at the bottom right and choose **Attach to ChatGPT**. The live picture appears in the panel.
4. Start **Voice** in a normal chat (Temporary Chat has none) and ask *"What do you see in my video?"* The panel shows the frames sent and whether ChatGPT receives them. You can also attach during a call.

Any MCP server with a `realtime` WebRTC video source works: change the URL. For the security camera, run `pnpm --filter @mcp-realtime/security-cam-server start` and use `http://localhost:3101/mcp`.

### Sources with data

ChatGPT Voice on the web takes sound and video, and no text. So for a WebRTC source that has `observations`, the extension draws the latest observation into the video that it sends. With a video, the text goes below and beside it, and the video is as large as the text allows. Without one, the text fills the picture. It works best with short lines such as `Tyres: soft, 41% worn`. A label in capitals stands out. If the source ends, the picture turns red and says that the data is old.

Tested in Chromium with a stand-in for chatgpt.com, through its H.264 encoder at 1280×720. Not yet tested with ChatGPT itself, so check that it reads the numbers correctly before you rely on them. The picture is sent at least 10 times a second, because Chrome's hardware encoder on a Mac stalled at 2.

An MCP App can ask for a connection to its own source by sending `realtime/request-open` to the page, with `serverUrl`, `channelId` and `params`. With `relay: false`, it gets no copy of the video. After you attach it once, the extension stays with that source: when the app opens something new, the connection moves there.

[MCP Grand Prix](https://github.com/infoxicator/mcp-events-grand-prix) uses all of this: you drive in ChatGPT, and Voice is your race engineer.

### Sources that speak first

Voice only answers. A source can ask for a turn by sending `voice:say` on its data channel:

```json
{"kind": "app", "payload": {"type": "voice:say", "text": "RACE UPDATE: Safety car is out.", "ttlMs": 8000}}
```

If you tick **Let ChatGPT speak first**, the extension sends the text as a message in your chat while Voice is on, and Voice answers it out loud. You see each message in the chat.

- **Permission:** it is off until you tick it, and it counts for that server only. The server writes these messages in your name, so tick it only for servers that you trust.
- **Timing:** a message waits until nobody has talked for 1.2 seconds, and only the newest one waits. After `ttlMs` it is dropped.
- **Introduction:** with `"brief": true`, a message waits for Voice to start and goes first. It is never dropped, and after 10 seconds of constant talking it goes anyway.
- **Your own typing:** the extension never sends while there is text in the message box, and keeps the keyboard in the app that you use.

OpenAI says that you can [type in the message bar during Voice](https://help.openai.com/en/articles/20001274-chatgpt-voice). This was tested with a stand-in for chatgpt.com, not yet with ChatGPT itself.

### Without Voice

- **Add picture** adds the current frame to your message, as if you pasted it.
- **Add last 9 s** adds one picture a second as a 3×3 grid with times, so that the model sees movement.
- **Add the last 9 s when I start a message** does that for every message. You still send it yourself.

## In the phone app

An extension cannot run there, but Voice in the app can share your screen (Plus and higher, app 1.2026.314 or later):

```bash
pnpm chatgpt:iss --phone
```

This opens a public tunnel with `cloudflared`, or else `ngrok`, and prints the steps: add the server to ChatGPT, open the ISS App in full screen, start Voice, and choose **+ > Share screen**. The App has a fallback for hosts without `realtime`, described in the [server's README](../../examples/nasa-video-server/README.md#in-chatgpt). It was tested in WebKit and Chromium with a stand-in host, not yet on a phone. The feed uses about 1 GB an hour, and ngrok's free plan limits traffic.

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
