# Security camera (port 3101)

Two simulated cameras that a person and a model can both aim. The model uses `move_camera`, `set_camera_spotlight` and
`flag_camera_event`, and each result says whether it had an effect. The person uses the view. Everyone sees the same camera.

```sh
pnpm build:ext && pnpm --filter @mcp-realtime/security-cam-server build
pnpm --filter @mcp-realtime/security-cam-server start
```

It needs FFmpeg with libvpx. `SOURCE=webcam`, `SOURCE=screen` or `SOURCE=rtsp://...` shows a real picture. Those cannot be moved,
and the tools say so. A host without the extension can call `get_camera_snapshot`.

Buttons in the view put a person, a van or a package in the picture. The text state never mentions them: the model has to see them.

**To compare the subscribed resource with observations:** pan the camera, turn the spotlight on, then ask the model to pan back. Each step changes the
picture and the state. Then press **Delivery Van**: the picture changes and the state must not.

## Why not a tool, an Event or an App?

**For a live connection**

- The person needs smooth video to aim a camera.
- The host gets one stream and can show it, give it to a live model, or stop it.
- Something visible for half a second was missed 50% of the time with one picture a second, and never when every frame arrived.

**Against**

- A model that takes one picture a second misses the same share with video as with a snapshot tool. Google's Live API takes at most one a second.
- A tool that returns recent pictures misses nothing, only later: about 2 seconds with a call every 5 seconds.
- If the server can recognise what matters, an Event is faster and simpler.
- The position and the spotlight change rarely. A subscribed resource is enough for them, and so is a tool.

So the case rests on the person's view and on models that can use continuous video, which is not yet shown.
The numbers are from the [measurements](../../evidence/README.md).
