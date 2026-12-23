# NASA Video & ISS Position (`nasa-video-server`)

> **Port:** `3104` · **Transport:** WebRTC (`VP8` video + `mcp-realtime` DataChannel) · **Source ID:** `nasa-video-feed` · **State Resource:** `nasa-video://state` · **MCP App:** `ui://nasa-video/mcp-app.html`

Footage from NASA's public video archive paired with the live orbital position of the International Space Station (ISS). The archive feeds (`iss-earth-orbit`, `nasa-artemis-moon`, `nasa-solar-dynamics`) are **recorded**, and every tool result and state update explicitly labels them as such. When NASA's public live stream is up, the live feed uses it (which may show different programming). Shared video-feed plumbing lives in [`packages/video-feed`](../../packages/video-feed).

![NASA video and ISS orbital telemetry running in the MCP Realtime Host Playground](../../docs/screenshots/nasa-video-server.png)

## How It Works

```mermaid
flowchart LR
  NASA["NASA Archive MP4s / Live Stream\n+ Live ISS Position API"] --> FF["FFmpeg VP8 RTP"]
  FF --> Server["nasa-video-server (:3104)\n@mcp-realtime/video-feed"]
  Server <-->|"WebRTC VP8 + DataChannel"| Host["MCP Realtime Host"]
  Host -->|"Zero-copy ImageBitmap + ISS HUD"| App["Sandboxed App\n(connect-src 'none')"]
  Model["Model / Agent"] -->|"connect_nasa_video, get_iss_telemetry, add_nasa_note..."| Server
```

### Tools

| Tool | What it does |
| --- | --- |
| `connect_nasa_video` | Opens the MCP App (`ui://nasa-video/mcp-app.html`) and returns a realtime reference to `nasa-video-feed` |
| `list_nasa_feeds` | Lists available feeds and whether each is live or recorded footage |
| `get_iss_telemetry` | Fetches the ISS's current latitude/longitude, daylight status, and crew |
| `get_nasa_snapshot` | Returns one still JPEG frame from a feed (labelled live or recorded) for hosts without realtime |
| `add_nasa_note` | Bookmarks or flags a moment with the station's current position, visible in the App |

## How to Run

### Prerequisites

- **FFmpeg** with `libvpx` (`VP8` encoding)

### Standalone

```bash
pnpm build:ext && pnpm --filter @mcp-realtime/nasa-video-server build
pnpm --filter @mcp-realtime/nasa-video-server start
```

Or run with all demos via `pnpm start` and open **http://localhost:8080** → **Feeds** → **NASA video and ISS position**.

| Environment Variable | Description |
| --- | --- |
| `PORT` | HTTP listen port (default `3104`) |
| `NASA_STREAM_URL` | Optional custom HLS/RTSP live stream URL |
| `VIDEO_FEED_YOUTUBE` | Set `0` to skip YouTube live lookup and use NASA archive footage immediately |

For remote deployment on Fly.io, Cloudflare Containers, or Docker with WebRTC TURN/STUN, see [`deploy/README.md`](../../deploy/README.md).

### Headless CLI

```bash
pnpm cli --url http://localhost:3104/mcp --list
pnpm cli --url http://localhost:3104/mcp --call get_iss_telemetry
pnpm cli --url http://localhost:3104/mcp --source nasa-video-feed --duration 5
```

## Show the Comparison

**To compare the subscribed resource with observations** (via **Compare** in the Host Playground or `--compare` in the CLI):
1. Switch to another camera feed in the App view.
2. Save a bookmark in the App, then ask the model to save a note with `add_nasa_note`.
3. Each action updates the state; switching cameras also changes the video, letting you check whether video and state stay in step.

## How to Test

```bash
pnpm --filter @mcp-realtime/nasa-video-server test
```

## Why Not a Tool, an Event, or an App?

### For a live connection (Pros)
- The person sees continuous video, and the model follows automatically when they switch cameras.
- The host gets footage and the station's position from one source.

### Against: this is a weak example (Cons)
- Most of the footage is **recorded**. An App with a standard video player would show it better.
- The ISS position is only text, and the recorded picture does not match the live orbital coordinates.
- Nothing in the video requires a quick reaction from the model.
- The conditions change every few minutes at most — a tool or a subscribed resource is enough.
- A model that takes one picture a second sees no more in continuous video than in snapshots at the same rate ([evidence measurements](../../evidence/README.md)).
