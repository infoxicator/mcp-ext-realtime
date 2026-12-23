# Shared Remote Browser (`browser-kvm-server`)

> **Port:** `3108` · **Transport:** WebRTC (`VP8` video + `mcp-realtime` DataChannel) · **Source ID:** `browser-kvm` · **State Resource:** `browser-kvm://state` · **MCP App:** `ui://browser-kvm/mcp-app.html`

A person and a model use **one remote browser** together. The model acts exclusively through stateless MCP tools; the person watches the page as live VP8 video inside a `connect-src 'none'` sandboxed MCP App, can take over at any moment (for example to sign in), and hands control back when done. The model then learns what changed without asking.

![Shared remote browser running in the MCP Realtime Host Playground](../../docs/screenshots/browser-kvm-server.png)

## How It Works

```mermaid
sequenceDiagram
  participant Model as Model / Agent
  participant Host as MCP Realtime Host
  participant App as Sandboxed App (connect-src 'none')
  participant Server as browser-kvm-server (:3108)
  participant Chrome as Headless Chrome + FFmpeg

  Model->>Server: tools/call open_browser_kvm / browser_click
  Server-->>Host: Result + _meta["io.modelcontextprotocol/realtime"] (browser-kvm)
  Host->>Server: realtime/open (WebRTC SDP offer)
  Server-->>Host: SDP answer + mcp-realtime DataChannel
  Chrome->>Server: CDP screencast -> FFmpeg VP8 RTP
  Server->>Host: Live VP8 video + observations (state)
  Host->>App: Zero-copy ImageBitmap frames + app messages
  App->>Host: Pointer / keyboard / Hand back (postMessage)
  Host->>Server: DataChannel input -> Chrome CDP
```

### Tools

| Tool | What it does |
| --- | --- |
| `open_browser_kvm` | Opens (or returns to) the caller's shared browser and returns a realtime reference to `browser-kvm` |
| `browser_get_state` | Reads the open page, who has control, and recent user actions (hiding anything typed by the user) |
| `browser_navigate` | Opens an HTTP or HTTPS URL |
| `browser_history` | Goes `back`, `forward`, or `reload` |
| `browser_click` | Clicks a control by visible name (`target`) or viewport coordinates (`x`, `y`) |
| `browser_type` | Replaces text in a field and verifies it took (refuses password fields — use `browser_ask_user`) |
| `browser_press_key` | Presses a navigation/editing key (`Enter`, `Tab`, `Escape`, arrows, etc.) |
| `browser_scroll` | Scrolls `up` or `down` by most of a screen |
| `browser_ask_user` | Hands control to the person with a visible prompt (e.g. sign in); blocks model actions until handed back |
| `browser_close` | Closes the browser and forgets its pages and sign-ins |

### Control Handoff & Privacy Boundaries

**Who acts when:**
- **Human:** The model's actions are refused, and the result says so.
- **Agent:** The model acts, and your click or key takes over immediately.
- **Shared:** Both act, but the model has to wait for two seconds after your last click or key.
- Selecting a **password field** automatically gives you control, so the model cannot move focus while you type.
- This keeps two actors from colliding. It is not access control: both act for the same account.

**What the model can read:**
- `browser_get_state`, the `browser-kvm://state` resource, and the observations **never contain what you typed**, even when the page repeats it. Addresses lose their query string. While you have control, they give only the page's name and address.
- A page can transform what you typed (for example by translating it); the server cannot recognise that.
- **The video still shows the page.** Password fields show dots, but an email address is readable. If the host sends the video to a model, the model can see it (use **Pause** in the Host's LiveBar before typing something private — the proposal currently has no way for a server to ask a host to pause video).
- There is no screenshot tool, because it would have the same problem for hosts without the extension.

## How to Run

### Prerequisites

- **FFmpeg** with `libvpx` (`VP8` encoding)
- **Chrome or Chromium** (without Chrome, the server falls back to drawing a simple booking form that has no sign-in page)

### Standalone

```bash
pnpm build:ext && pnpm --filter @mcp-realtime/browser-kvm-server build
pnpm --filter @mcp-realtime/browser-kvm-server start
```

Or run alongside the Host Playground and all demos from the repository root:

```bash
pnpm start
```

Open **http://localhost:8080** → **Feeds** → **Shared remote browser**.

### Headless CLI

```bash
pnpm cli --url http://localhost:3108/mcp --source browser-kvm
```

The CLI stands in for the user and accepts one JSON command per line, for example:
- `{"type":"browser:type","target":"Name","text":"Ada"}`
- `{"type":"browser:click","x":0.16,"y":0.47}` (`target` is the visible name of a control)

### Environment Variables & Lifecycle

Each caller has one browser. It closes after five minutes without viewers or tool calls (`BROWSER_KVM_IDLE_MS`), or with `browser_close`. Without authentication everyone is the same caller, so the server listens on loopback only.

| Variable | Description |
| --- | --- |
| `PORT` | HTTP listen port (default `3108`) |
| `BROWSER_KVM_HOST` | Bind address (default loopback; set `0.0.0.0` + `MCP_BEARER_TOKEN` for remote use) |
| `MCP_BEARER_TOKEN` | Bearer token for remote callers |
| `BROWSER_KVM_IDLE_MS` | Idle browser timeout in ms (default 5 minutes) |
| `BROWSER_KVM_CHROME` | Path to Chrome / Chromium binary |
| `BROWSER_KVM_FFMPEG` | Path to FFmpeg binary |

## Walkthrough: The Story to Try

The browser opens a local test site. Its sign-in is fake and accepts any email and a password of four characters or more. **Don't use a real password.**

1. Ask the model to cancel your **Fern Room** booking. It opens *"Your bookings"* and reaches a sign-in page.
2. It cannot type in a password field, so it calls `browser_ask_user`. The view shows its request.
3. Sign in, then press **Hand back**.
4. The model reads that you signed in and which page is open, and cancels the booking.

**To compare the subscribed resource with observations:**
Use steps 2 to 4 with **Compare** open in the Host Playground (or `--compare` in the CLI). The state changes when you get control, when the page changes, when you hand back, and when the booking is cancelled. Watch whether each change arrives together with the video. For quick changes, switch between **Human**, **Shared**, and **Agent**.

## How to Test

```bash
# Unit & integration tests
pnpm --filter @mcp-realtime/browser-kvm-server test

# Full smoke test (uses port 13108; requires Chrome/Chromium, FFmpeg, Unix-like host)
pnpm --filter @mcp-realtime/browser-kvm-server test:smoke
```

## Why Not a Tool, an Event, or an App?

### For a live connection (Pros)
- The person has to see and use a page that runs on another machine. That needs continuous pictures one way and quick input the other.
- Key presses took about **41 ms** both as tool calls and on a connection, but a tool call used **985 bytes/key** against **49 bytes/key**, and overlapping calls sometimes arrived out of order.
- An App could open its own connection to the server. Then every server builds its own streaming, the App needs network access, and the host can only close the whole App. It has no agreed way to see, pause or share the stream itself.

### Against (Cons)
- The model does not need it. Its actions are tools, and the text state is enough for this story.
- Following the state needs neither video nor a new message type. With an 80 ms round trip and one change a second, a subscribed resource took **124 ms** and an observation **41 ms**. A model that takes turns gains almost nothing from either over reading the state each turn.
- With an App, `ui/update-model-context` gave the model the same state as fast as an observation.

> **Open question:** Whether state and video on separate paths get out of step in a way that confuses a model. This demo is meant to show that.
>
> All numbers are from the [evidence measurements](../../evidence/README.md), made with a scripted page and no real model.
