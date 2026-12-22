# Tokyo traffic (port 3105)

Street cameras in Tokyo, with the current weather and air quality. One camera is live when its public stream is up. The others
show **recorded** clips on a loop, and every result says which it is.

```sh
pnpm build:ext && pnpm --filter @mcp-realtime/tokyo-traffic-server build
pnpm --filter @mcp-realtime/tokyo-traffic-server start
```

It needs FFmpeg with libvpx. yt-dlp finds the live stream, and `TOKYO_STREAM_URL` replaces it. `VIDEO_FEED_YOUTUBE=0` turns the lookup off. The shared code is in [packages/video-feed](../../packages/video-feed).

**To compare the subscribed resource with observations:** switch to another camera in the view, save a bookmark, then ask the model to save a note.
Each one changes the state. Switching also changes the video, so it shows whether the two stay in step.

## Why not a tool, an Event or an App?

**For a live connection**

- The person sees continuous video, and the model follows when they switch cameras.
- With the live camera, a live model could answer questions about traffic as it moves.

**Against: this is a weak example**

- Two of the three cameras show recorded clips. An App with a video player would show them better, and nothing in them happens now.
- For the live camera, `get_tokyo_snapshot` answers most questions.
- The conditions change every few minutes at most. A tool or a subscribed resource is enough.
- A model that takes one picture a second sees no more in the video than in snapshots at the same rate
  ([measurements](../../evidence/README.md)).
