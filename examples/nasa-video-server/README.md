# NASA video (port 3104)

Footage from NASA's archive, with the current position of the International Space Station. The archive is **recorded**, and every result says so.
The ISS camera uses NASA's public live stream when one is up, which may show something else.

```sh
pnpm build:ext && pnpm --filter @mcp-realtime/nasa-video-server build
pnpm --filter @mcp-realtime/nasa-video-server start
```

It needs FFmpeg with libvpx. `NASA_STREAM_URL` adds your own feed. The shared code is in [packages/video-feed](../../packages/video-feed).

**To compare the subscribed resource with observations:** switch to another camera in the view, save a bookmark, then ask the model to save a note.
Each one changes the state. Switching also changes the video, so it shows whether the two stay in step.

## Why not a tool, an Event or an App?

**For a live connection**

- The person sees continuous video, and the model follows when they switch cameras.
- The host gets footage and the station's position from one source.

**Against: this is a weak example**

- Most of the footage is recorded. An App with a video player would show it better.
- The position is only text, and the picture does not match it.
- Nothing in the video asks the model for a quick reaction.
- The conditions change every few minutes at most. A tool or a subscribed resource is enough.
- A model that takes one picture a second sees no more in the video than in snapshots at the same rate
  ([measurements](../../evidence/README.md)).
