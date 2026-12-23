# African Watering Hole Cameras (`watering-hole-server`)

> **Port:** `3106` · **Transport:** WebRTC (`VP8` video + `mcp-realtime` DataChannel) · **Source ID:** `watering-hole-cam` · **State Resource:** `watering-hole://state` · **MCP App:** `ui://watering-hole/mcp-app.html`

Wildlife cameras in southern Africa paired with live local weather, daylight conditions, and nearby iNaturalist sightings. One camera streams live when its public feed is up (via `yt-dlp`); the other two loop **recorded** clips bundled in `archives/`, and every tool result and state update explicitly indicates which it is. Shared video-feed code lives in [`packages/video-feed`](../../packages/video-feed).

![African watering hole camera WebRTC feed running in the MCP Realtime Host Playground](../../docs/screenshots/watering-hole-server.png)

## How It Works

```mermaid
flowchart LR
  Src["Live YouTube Stream (yt-dlp)\nor Local Recorded Archives + Reserve Weather / iNaturalist"] --> FF["FFmpeg VP8 RTP"]
  FF --> Server["watering-hole-server (:3106)\n@mcp-realtime/video-feed"]
  Server <-->|"WebRTC VP8 + DataChannel"| Host["MCP Realtime Host"]
  Host -->|"Zero-copy ImageBitmap + Reserve HUD"| App["Sandboxed App\n(connect-src 'none')"]
  Model["Model / Agent"] -->|"connect_watering_hole_cam, get_wildlife_snapshot, add_wildlife_note..."| Server
```

### Tools

| Tool | What it does |
| --- | --- |
| `connect_watering_hole_cam` | Opens the MCP App (`ui://watering-hole/mcp-app.html`) and returns a realtime reference to `watering-hole-cam` |
| `list_wildlife_cameras` | Lists available wildlife cameras and whether each is live or recorded |
| `get_reserve_conditions` | Returns local time, weather, light in Etosha, and recent nearby iNaturalist sightings |
| `get_wildlife_snapshot` | Returns one still JPEG frame (labelled live or recorded) for hosts without realtime |
| `add_wildlife_note` | Saves a wildlife sighting or bookmark for a camera, visible to the user in the App |

## How to Run

### Prerequisites

- **FFmpeg** with `libvpx` (`VP8` encoding)
- Optional: **`yt-dlp`** for resolving the public live YouTube wildlife stream

### Standalone

```bash
pnpm build:ext && pnpm --filter @mcp-realtime/watering-hole-server build
pnpm --filter @mcp-realtime/watering-hole-server start
```

Or run with all demos via `pnpm start` and open **http://localhost:8080** → **Feeds** → **Watering Hole**.

| Environment Variable | Description |
| --- | --- |
| `PORT` | HTTP listen port (default `3106`) |
| `WATERING_HOLE_STREAM_URL` | Custom direct HLS/RTSP live stream override (replaces `yt-dlp` lookup) |
| `VIDEO_FEED_YOUTUBE` | Set `0` to turn off YouTube live lookup and use bundled recorded footage |

For remote deployment on Fly.io, Cloudflare Containers, or Docker, see [`deploy/README.md`](../../deploy/README.md).

### Headless CLI

```bash
pnpm cli --url http://localhost:3106/mcp --list
pnpm cli --url http://localhost:3106/mcp --call get_reserve_conditions
pnpm cli --url http://localhost:3106/mcp --source watering-hole-cam --duration 5
```

## Show the Comparison

**To compare the subscribed resource with observations** (via **Compare** in the Host Playground or `--compare` in the CLI):
1. Switch to another camera in the App view.
2. Save a bookmark, then ask the model to save a note with `add_wildlife_note`.
3. Each action updates the state; switching cameras also changes the video, showing whether video and text state stay in step.

## How to Test

```bash
pnpm --filter @mcp-realtime/watering-hole-server test
```

*(Runs with `VIDEO_FEED_YOUTUBE=0` automatically so tests are deterministic and offline-safe.)*

## Why Not a Tool, an Event, or an App?

### For a live connection (Pros)
- The person sees continuous video, and the model follows automatically when they switch cameras.
- An animal can appear at any moment and leave again, and a server cannot easily recognise every species for an Event. That is the best reason among the three public feeds — **but only while the live camera is up**.

### Against: this is a weak example (Cons)
- Two of the three cameras show **recorded clips**. An App with a standard video player would show them better.
- Waiting for an animal can also be done with a tool that returns recent pictures.
- The conditions change every few minutes at most — a tool or a subscribed resource is enough.
- A model that takes one picture a second sees no more in continuous video than in snapshots at the same rate ([evidence measurements](../../evidence/README.md)).
