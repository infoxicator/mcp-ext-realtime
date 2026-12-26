# Security Camera (`security-cam-server`)

> **Port:** `3101` · **Transport:** WebRTC (`VP8` video + `mcp-realtime` DataChannel) · **Source IDs:** `security-cam-front-driveway`, `security-cam-back-patio` · **State Resources:** `security-cam://<cameraId>/state` · **MCP App:** `ui://security-cam/mcp-app.html`

Two simulated security cameras (`front-driveway` and `back-patio`) that a person and a model can both aim in real time. The model acts through stateless MCP tools (`move_camera`, `set_camera_spotlight`, `flag_camera_event`); the person aims the camera and injects visual anomalies from the sandboxed MCP App view. Everyone watches the same camera stream.

![Front driveway and back patio snapshots from the simulator](../../docs/screenshots/security-cam-server.png)

## How It Works

```mermaid
flowchart LR
  FF["FFmpeg VP8 RTP\n(sim / webcam / screen / RTSP)"] --> Server["security-cam-server (:3101)\nwerift RTCPeerConnection"]
  Server <-->|"WebRTC VP8 + DataChannel"| Host["MCP Realtime Host (:8080)"]
  Host -->|"Zero-copy ImageBitmap + PTZ"| App["Sandboxed App (:8081)\nconnect-src 'none'"]
  Host -->|"Live Video / Frames + State"| Model["Live Model (Astra / Gemini / Agent)"]
  Model -->|"move_camera / spotlight / flag"| Server
```

### Tools

| Tool | What it does |
| --- | --- |
| `list_cameras` | Lists available camera feeds (`front-driveway`, `back-patio`) |
| `connect_camera_feed` | Opens the MCP App (`ui://security-cam/mcp-app.html`) and returns a realtime reference to the camera's source |
| `get_camera_snapshot` | Returns one current JPEG snapshot and text state (for hosts without the realtime extension) |
| `move_camera` | Pans, tilts, zooms, or resets a camera by one step; returns whether it took effect |
| `set_camera_spotlight` | Turns the camera's spotlight on or off |
| `flag_camera_event` | Adds a model-authored note about something spotted to the camera log visible to the user |

### Visual-Only Events

Buttons in the App view inject a **Person at Door**, **Delivery Van**, or **Package Left** into the video frame. **The text state never mentions them** — the model has to actually see them in the video or snapshots.

## How to Run

### Prerequisites

- **FFmpeg** with `libvpx` (`VP8` encoding)

### Standalone

```bash
pnpm build:ext && pnpm --filter @mcp-realtime/security-cam-server build
pnpm --filter @mcp-realtime/security-cam-server start
```

Or use a real video input instead of the synthetic camera simulator:

```bash
SOURCE=webcam pnpm --filter @mcp-realtime/security-cam-server start     # macOS AVFoundation webcam
SOURCE=screen pnpm --filter @mcp-realtime/security-cam-server start     # Screen capture
SOURCE=rtsp://... pnpm --filter @mcp-realtime/security-cam-server start # Real IP / RTSP camera
```

*(Real camera sources cannot be moved; `move_camera` reports that cleanly.)*

### With the Host Playground or Headless CLI

```bash
# Run everything together, then open http://localhost:8080 -> Feeds -> Security camera
pnpm start

# Headless CLI (counts incoming VP8 RTP packets/bytes and prints live state)
pnpm cli --url http://localhost:3101/mcp --source security-cam-front-driveway --duration 5

# Follow state resource only (without WebRTC)
pnpm cli --url http://localhost:3101/mcp --source security-cam-front-driveway --state-only --duration 4
```

You can also attach this server directly to **real ChatGPT Live Voice+Video** using the [ChatGPT Channels Polyfill Chrome Extension](../../extensions/chatgpt-channels-polyfill/README.md).

## Show the Comparison

**To compare the subscribed resource with observations** (via **Compare** in the Host Playground or `--compare` in the CLI):
1. Pan the camera and turn the spotlight on.
2. Ask the model to pan back. Each step changes both the picture and the state.
3. Press **Delivery Van**: the picture changes, and **the text state must not** (verifying visual-only perception).

## How to Test

```bash
pnpm --filter @mcp-realtime/security-cam-server test
```

Verifies camera tools, snapshot capture, WebRTC SDP offer/answer negotiation with `werift`, live state equivalence between `stateResource` and `observations`, and clean `ffmpeg` shutdown.

## Why Not a Tool, an Event, or an App?

### For a live connection (Pros)
- The person needs smooth video to aim a camera.
- The host gets one stream and can show it, give it to a live model, or stop it.
- Something visible for half a second was missed **50%** of the time with one picture a second, and **never (0%)** when every frame arrived.

### Against (Cons)
- A model that takes one picture a second misses the same share with video as with a snapshot tool. Google's Live API takes at most one frame a second.
- A tool that returns recent pictures misses nothing, only later: about **2 seconds** with a call every 5 seconds.
- If the server can recognise what matters, an **Event** is faster and simpler.
- The position and the spotlight change rarely. A subscribed resource is enough for them, and so is a tool.

> So the case rests on the person's view and on models that can use continuous video, which is not yet shown.
>
> All numbers are from the [evidence measurements](../../evidence/README.md).

## Simulated night footage

The server crops 2112×1188 Cycles renders to 640×360 at 24 fps. Each location has a separate floodlit exposure. The moving layers share the camera projection, including the contact shadows, through all nine zoom steps. The clock reads UTC. Both VP8 and JPEG use the same compositor and FFmpeg filter. Assets are decoded on first use and cached in memory. The first switch can briefly pause the stream.

The original models, materials and poses are generated by [bake.py](tools/bake.py) under the repository licence. The server needs only the committed assets and FFmpeg. To regenerate from this directory with Blender 5.2 and ImageMagick 7, run the following.

```sh
export PLATES="$(mktemp -d)"
for scene in front back actors; do
  blender -b --factory-startup --python-exit-code 1 --python tools/bake.py -- "$scene"
done
python3 tools/pack.py
```
