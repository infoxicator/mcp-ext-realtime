# MCP Channels Polyfill for ChatGPT (`io.modelcontextprotocol/realtime`)

A **Chrome extension (Manifest V3)** that adds MCP `realtime` to **chatgpt.com**, so that the demos in this repository work there instead of in the test host. It connects their Apps in the chat to their live source, gives the model the live state, and shows the source to **ChatGPT Voice**.

![MCP Channels Polyfill Chrome extension popup](../../docs/screenshots/chatgpt-polyfill-popup.png)

## Does ChatGPT Voice really see it?

Yes, when tested on chatgpt.com with a Plus account on 2026-12-23. Voice on the web already negotiates a send-only H.264 video line and never puts a track on it. `replaceTrack` fills it, with no change to the session.

| Sent as video | What ChatGPT answered |
| --- | --- |
| A test card: "HERON 82" on green, with a moving orange square | "It says “HERON 82.” The background is green, and the moving square is orange." |
| Changed during the call: "OTTER 15" on blue, with a moving red circle | "It now says “OTTER 15,” and a red circle is moving across a blue background." |
| The live ISS camera, from `nasa-video-server` through `page-hook.js` | "I can see deep blue Earth below, scattered with white cloud bands. A large white spacecraft structure fills the upper right, with a grey ladder-like strip […] drifting steadily past" |

These runs loaded `page-hook.js` into the page directly. The packaged extension, and everything below about Apps and live state, was tested in Chromium against a stand-in for chatgpt.com, not yet on the real one. OpenAI does not document video on the web, so it can stop at any time. The panel reports what the connection really does, and pictures in messages still work without it.

**Which model sees it:** in Voice, OpenAI's live model does, and it passes harder questions to a larger one. To give frames to the model you picked in the chat, add pictures to a message.

---

## Use every demo in ChatGPT

1. From the repository root (needs FFmpeg, and `cloudflared` or `ngrok`):
   ```bash
   pnpm install && pnpm build:ext && pnpm build:demos
   pnpm chatgpt
   ```
2. In `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select `extensions/chatgpt-channels-polyfill`. If you had it already, choose **Reload**. Refresh chatgpt.com.
3. In [ChatGPT's plugins](https://chatgpt.com/plugins), choose **+ > Add custom MCP server**, with no authentication, and the secret address that `pnpm chatgpt` printed. Custom servers may need developer mode, and your plan or workspace has to allow them.
4. In a chat, ask for a demo. When its App appears, choose **Connect** in the **MCP Channels** panel at the bottom right.

| Ask ChatGPT | Then try |
| --- | --- |
| "Open the car demo and coach me" | Drive in the App, with **Let live changes start a turn** on |
| "Connect the front driveway camera" | "Zoom in on the door. What do you see?" |
| "Open the whiteboard" | Move a box, then "What did I change?" |
| "Open the tldraw canvas" | "Draw our login flow" |
| "Open the ops console and start the deploy wizard" | Answer its question in the App, or let ChatGPT do it |
| "Open the shared browser" | "Go to example.com", and take over with your mouse |
| "Open the disco studio" | Press **Start Audio**, then **Share live music with Voice** in the panel during a Voice call. **The music does not work in ChatGPT yet**; [use the test host](../../examples/disco-synth-server/README.md#let-chatgpt-voice-hear-the-groove). |
| "Open the live document" | Write in it while ChatGPT edits |
| "Connect the NASA, Tokyo traffic or watering hole camera" | Ask what is in the picture |
| Live audio has no App: choose `motor-sound` in the panel | **Share sound with Voice**, and ask what is wrong with the motor |
| [The sound of an app on your Mac](#computer-sound) has no App either | Ask what the video is about |

[What the gateway does](../../examples/chatgpt-gateway/README.md), and why its address must stay secret.

### What ChatGPT gets

| | In a text chat | In Voice |
| --- | --- | --- |
| Live state | With your next message, through the App | As a picture of the text, beside the video if there is one |
| Video | A picture every 3 seconds, if ChatGPT's Apps accept pictures | The video itself |
| Sound | No | Live, from when you share it until you stop |
| The App | No | When you choose **Show the App to Voice**. Chrome asks to share the tab, and only the App's part on the screen is sent |

Live state is marked as untrusted, and any App can get it only after you chose **Connect** for it. One source is open at a time.

Voice takes sound and video, but no text, so the extension draws the state into the video. Short lines such as `Tyres: soft, 41% worn` work best, and a label in capitals stands out. If the source ends, the picture turns red and says that the data is old. Check that Voice reads the numbers correctly before you rely on them. The picture is sent at least 10 times a second, because Chrome's hardware encoder on a Mac stalled at 2.

### The panel

- **Pause** stops the state, pictures, video and sound for ChatGPT, and you still see the source. It does **not** stop ChatGPT's own tool calls, which can read the same state. The remote browser and terminal demos have their own controls to keep the model out.
- **Let live changes start a turn** sends a message for you when the state changes, at most every 3 or 10 seconds. It is off by default, and waits while you type or ChatGPT answers. Each one counts as a message on your plan.
- **With my microphone** is the only way your microphone reaches a source.
- **Share live music with Voice** ([not working in ChatGPT yet](../../examples/disco-synth-server/README.md#let-chatgpt-voice-hear-the-groove)) streams the Disco Studio mix for the current Voice call. **Stop sharing music** ends the stream. **Speaker volume** in the App controls your own playback independently.
- While sharing the studio, the panel shows whether it is waiting for samples, receiving a quiet mix, or sending music. A receiver report confirms audio reached the Voice connection. It measures packet delivery.
- **Share sound with Voice** does the same for a source with sound of its own. Muting your microphone in ChatGPT does not stop it.
- **Add live state**, **Add picture** and **Add last 9 s** put them in the message you are writing, as text or pictures. They work without an App.
- **Enlarge the App** asks ChatGPT for full screen.

### Computer sound

Voice can hear what one app on your Mac plays, live, with [Computer Ears](../../examples/computer-ears-server/README.md). It is off by default, and never on the public address:

```bash
pnpm chatgpt --computer-sound    # with the other demos
pnpm ears                        # or alone, at http://localhost:3114/mcp
```

1. Choose **Discover**, and **Computer sound** under **Live source**.
2. Choose the app, and **Attach to ChatGPT**. An app is only in the list while it has sound open, so play something first.
3. Start Voice, and say: "Listen, and wait until I ask."
4. Choose **Share … with Voice**. The same button stops it.

- **ChatGPT takes the sound as yours.** The extension mixes it into your microphone's line, because Voice has no other. Words in a video can count as your request. OpenAI says that you can [ask Voice to wait](https://help.openai.com/en/articles/20001274-chatgpt-voice), and that background speech may still make it answer.
- **A browser's sound has ChatGPT's own voice in it**, so Voice does not hear the browser while ChatGPT speaks and for 0.6 seconds after. We checked this with a real browser on a Mac: without it, its voice came back almost as loud as the music. Other apps are heard all the time.
- **It is all of the browser's sound**, not one tab.
- The server accepts this extension only. Chrome makes its ID from its folder, so load it from this repository, or set `CHATGPT_EXTENSION_ID`.
- Tested with a stand-in for chatgpt.com, not yet in a real Voice call.

### Without a connector

`pnpm chatgpt --local` opens no tunnel. ChatGPT then has no tools and shows no Apps, but you can attach any source from the panel and use it with Voice or in a message. `pnpm chatgpt:iss` does the same for the ISS camera only, on `http://localhost:3114/mcp`. Any other MCP server with `realtime` works too: change the URL.

### Sources that speak first

Voice only answers. A source can ask for a turn by sending `voice:say` on its data channel:

```json
{"kind": "app", "payload": {"type": "voice:say", "text": "RACE UPDATE: Safety car is out.", "ttlMs": 8000}}
```

If you tick **Let ChatGPT speak first**, the extension sends the text as a message in your chat while Voice is on, and Voice answers it out loud. You see each message in the chat.

- **Permission:** it is off until you tick it, and it counts for that server only. The server writes these messages in your name, so tick it only for servers that you trust.
- **Timing:** a message waits until nobody has talked for 1.2 seconds, and only the newest one waits. After `ttlMs` it is dropped.
- **Introduction:** with `"brief": true`, a message waits for Voice to start and goes first. It is never dropped, and after 10 seconds of constant talking it goes anyway.
- **Pause** also holds these messages back.
- **Your own typing:** the extension never sends while there is text in the message box, and keeps the keyboard in the app that you use.

OpenAI says that you can [type in the message bar during Voice](https://help.openai.com/en/articles/20001274-chatgpt-voice). This was tested with a stand-in for chatgpt.com, not yet with ChatGPT itself.

### Apps with their own server

An MCP App can ask for a source on its own server by sending `realtime/request-open` to the page, with `serverUrl`, `channelId` and `params`. The panel shows that address and asks you. With `relay: false`, the App gets nothing from the extension, because it shows the source by itself. After you choose **Connect** once, the connection follows the App when it opens something new on the same source.

[MCP Grand Prix](https://github.com/infoxicator/mcp-events-grand-prix) uses this: you drive in ChatGPT, and Voice is your race engineer.

---

## How It Works

```text
 chatgpt.com                                                        this computer
┌───────────────────────────────────────────────┐
│ page-hook.js (page)                           │  WebRTC          ┌──────────────┐
│   Voice's video line · state for the model    │◄────────────────►│              │
│        ▲ postMessage            ▲             │                  │  the demos,  │
│        ▼                        ▼             │                  │  through the │
│ app-frame-hook.js        content-bridge.js    │                  │  gateway     │
│   in ChatGPT's App         panel, consent     │                  │  (:3120)     │
│   frames                        ▲             │                  │              │
└─────────────────────────────────┼─────────────┘                  │              │
                           background.js  ◄────────────────────────►│              │
                             MCP over HTTP, WebSocket               └──────────────┘
```

- **`background.js`** (service worker) makes the MCP requests and holds the WebSocket. chatgpt.com's Content-Security-Policy blocks both in the page. The WebSocket's ticket never reaches the page.
- **`page-hook.js`** runs in the page, because a WebRTC track cannot leave the page it is in. It fills ChatGPT's empty video line with `sender.replaceTrack()`.
- **`app-frame-hook.js`** runs in the frames where ChatGPT shows Apps. ChatGPT has a frame of its own around each App, which does not pass on `realtime` messages, so this does. It gives the model the state as the App would, with the MCP Apps request `ui/update-model-context`.
- **`content-bridge.js`** draws the panel and asks you before an App gets a source.

## In the phone app

An extension cannot run there, but Voice in the app can share your screen (Plus and higher, app 1.2026.314 or later):

```bash
pnpm chatgpt:iss --phone
```

This opens a public tunnel with `cloudflared`, or else `ngrok`, and prints the steps: add the server to ChatGPT, open the ISS App in full screen, start Voice, and choose **+ > Share screen**. The App has a fallback for hosts without `realtime`, described in the [server's README](../../examples/nasa-video-server/README.md#in-chatgpt). It was tested in WebKit and Chromium with a stand-in host, not yet on a phone. The feed uses about 1 GB an hour, and ngrok's free plan limits traffic.

---

## Verification

```bash
pnpm test:chatgpt
```

It runs three checks, about a minute and a half in all:

1. The [gateway's](../../examples/chatgpt-gateway/README.md) tests.
2. `verify.mjs`: the manifest, the scripts' syntax, the MCP client, and one source opened and closed on the security camera.
3. `e2e.mjs`: the packaged extension in Chromium with every demo. For each App it connects the source, changes something with a tool, and checks that the change reaches the model and Voice. It also checks each control in the panel. It needs Playwright's Chromium: `pnpm exec playwright-core install chromium`.

**chatgpt.com is a stand-in in these tests.** They cannot show that OpenAI's site still works the same way.

## Limits

- Desktop Chrome only. If ChatGPT changes how it shows Apps or Voice, the extension can stop working.
- OpenAI does not say whether Voice can use custom MCP servers. If it cannot, Voice sees and hears the demos, and you use a text chat for the tools.
- ChatGPT keeps a copy of each App. After you change and rebuild one, refresh the server in ChatGPT's settings.
- Each App gets the source again only after you choose **Connect** once per chat.
