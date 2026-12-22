# Watering hole (port 3106)

Wildlife cameras in southern Africa, with the current weather. One camera is live when its public stream is up. The others
show **recorded** clips on a loop, and every result says which it is.

```sh
pnpm build:ext && pnpm --filter @mcp-realtime/watering-hole-server build
pnpm --filter @mcp-realtime/watering-hole-server start
```

It needs FFmpeg with libvpx. yt-dlp finds the live stream, and `WATERING_HOLE_STREAM_URL` replaces it. `VIDEO_FEED_YOUTUBE=0` turns the lookup off. The shared code is in [packages/video-feed](../../packages/video-feed).

**To compare the subscribed resource with observations:** switch to another camera in the view, save a bookmark, then ask the model to save a note.
Each one changes the state. Switching also changes the video, so it shows whether the two stay in step.

## Why not a tool, an Event or an App?

**For a live connection**

- The person sees continuous video, and the model follows when they switch cameras.
- An animal can appear at any moment and leave again, and a server cannot easily recognise it for an Event. That is the best reason of the three public feeds,
  but only while the live camera is up.

**Against: this is a weak example**

- Two of the three cameras show recorded clips. An App with a video player would show them better.
- Waiting for an animal can also be done with a tool that returns recent pictures.
- The conditions change every few minutes at most. A tool or a subscribed resource is enough.
- A model that takes one picture a second sees no more in the video than in snapshots at the same rate
  ([measurements](../../evidence/README.md)).
