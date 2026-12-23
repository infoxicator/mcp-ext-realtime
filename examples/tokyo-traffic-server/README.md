# Tokyo Traffic Cameras (`tokyo-traffic-server`)

> **Port:** `3105` · **Transport:** WebRTC (`VP8` video + `mcp-realtime` DataChannel) · **Source ID:** `tokyo-traffic-cam` · **State Resource:** `tokyo-traffic://state` · **MCP App:** `ui://tokyo-traffic/mcp-app.html`

Street cameras in Tokyo paired with live local time, weather, and air quality. One camera streams live when its public feed is up (resolved via `yt-dlp`); the other two loop **recorded** clips bundled in `archives/`, and every tool result and state update says which it is. Shared video-feed code lives in [`packages/video-feed`](../../packages/video-feed).

![Tokyo traffic camera WebRTC feed running in the MCP Realtime Host Playground](../../docs/screenshots/tokyo-traffic-server.png)

## How It Works

```mermaid
flowchart LR
  Src["Live YouTube Stream (yt-dlp)\nor Local Recorded Archives + Weather/AQI API"] --> FF["FFmpeg VP8 RTP"]
  FF --> Server["tokyo-traffic-server (:3105)\n@mcp-realtime/video-feed"]
  Server <-->|"WebRTC VP8 + DataChannel"| Host["MCP Realtime Host"]
  Host -->|"Zero-copy ImageBitmap + Weather HUD"| App["Sandboxed App\n(connect-src 'none')"]
  Model["Model / Agent"] -->|"connect_tokyo_traffic_cam, get_tokyo_snapshot, add_tokyo_note..."| Server
```

### Tools

| Tool | What it does |
| --- | --- |
| `connect_tokyo_traffic_cam` | Opens the MCP App (`ui://tokyo-traffic/mcp-app.html`) and returns a realtime reference to `tokyo-traffic-cam` |
| `list_tokyo_cameras` | Lists available Tokyo cameras and whether each is live or recorded |
| `get_tokyo_conditions` | Returns current Tokyo local time, weather, and air quality |
| `get_tokyo_snapshot` | Returns one still JPEG frame (labelled live or recorded) for hosts without realtime |
| `add_tokyo_note` | Saves an incident note or bookmark for a camera, visible to the user in the App |

## How to Run

### Prerequisites

- **FFmpeg** with `libvpx` (`VP8` encoding)
- Optional: **`yt-dlp`** for resolving the public live YouTube street stream

### Standalone

```bash
pnpm build:ext && pnpm --filter @mcp-realtime/tokyo-traffic-server build
pnpm --filter @mcp-realtime/tokyo-traffic-server start
```

Or run with all demos via `pnpm start` and open **http://localhost:8080** → **Feeds** → **Tokyo Traffic**.

| Environment Variable | Description |
| --- | --- |
| `PORT` | HTTP listen port (default `3105`) |
| `TOKYO_STREAM_URL` | Custom direct HLS/RTSP live stream override (replaces `yt-dlp` lookup) |
| `VIDEO_FEED_YOUTUBE` | Set `0` to turn off YouTube live lookup and use bundled recorded footage |

For remote deployment on Fly.io, Cloudflare Containers, or Docker, see [`deploy/README.md`](../../deploy/README.md).

### Headless CLI

```bash
pnpm cli --url http://localhost:3105/mcp --list
pnpm cli --url http://localhost:3105/mcp --call get_tokyo_conditions
pnpm cli --url http://localhost:3105/mcp --source tokyo-traffic-cam --duration 5
```

## Show the Comparison

**To compare the subscribed resource with observations** (via **Compare** in the Host Playground or `--compare` in the CLI):
1. Switch to another camera in the App view.
2. Save a bookmark, then ask the model to save a note with `add_tokyo_note`.
3. Each action changes the state; switching cameras also changes the video, showing whether video and text state stay in step.

## How to Test

```bash
pnpm --filter @mcp-realtime/tokyo-traffic-server test
```

*(Runs with `VIDEO_FEED_YOUTUBE=0` automatically so tests are deterministic and offline-safe.)*

## Why Not a Tool, an Event, or an App?

### For a live connection (Pros)
- The person sees continuous video, and the model follows automatically when they switch cameras.
- With the live camera, a live model can answer questions about traffic as it moves.

### Against: this is a weak example (Cons)
- Two of the three cameras show **recorded clips**. An App with a standard video player would show them better, and nothing in them happens now.
- For the live camera, `get_tokyo_snapshot` answers most questions.
- The conditions change every few minutes at most — a tool or a subscribed resource is enough.
- A model that takes one picture a second sees no more in continuous video than in snapshots at the same rate ([evidence measurements](../../evidence/README.md)).
