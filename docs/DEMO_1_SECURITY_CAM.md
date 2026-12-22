# Demo 1 Spec: `examples/security-cam-server` (Port `3101`)

Build the killer **WebRTC Remote Security Cam MCP Server + Sandboxed MCP App** for *"Connect to my security cam feed and tell me what you see"* (GPT-6.3 Astra / Gemini Live / Mock Astra).

## Read First
- `docs/DEMO_CONTRACT.md`
- `packages/ext-realtime/src/server.ts`, `packages/ext-realtime/src/protocol.ts`, `packages/ext-realtime/src/react.ts`
- `examples/realtime-host/src/model-bridge.ts` (match exact DataChannel events: `scene:state`, `ptz:move`, `camera:spotlight`)

## Isolation Rules
- **Only create/edit files inside `examples/security-cam-server/`**.
- All dependencies (`werift`, `@mcp-realtime/ext-realtime`, `@modelcontextprotocol/server`, `@modelcontextprotocol/ext-apps`, `react`, `lucide-react`, `vite`, `vite-plugin-singlefile`, `zod`) are already installed. Do NOT run `pnpm install` or modify root files, `packages/`, or `examples/realtime-host/`.

## Server Requirements (`server.ts`, `main.ts`, `src/webrtc-camera.ts`)
1. Use official `McpServer` (`@modelcontextprotocol/server`) with `{ extensions: [registry.createServerExtension()] }`, `registerAppTool` / `registerAppResource` (`@modelcontextprotocol/ext-apps/server`), and `startRealtimeMcpServer({ name: "security-cam-server", port: Number(process.env.PORT ?? 3101), ... })`.
2. Tools:
   - `list_cameras`: returns available camera feeds (`front-driveway`, `back-patio`).
   - `connect_camera_feed`: bound to `_meta.ui.resourceUri = "ui://security-cam/mcp-app.html"`, returns the camera's state and a realtime reference to its source.
   - `move_camera`, `set_camera_spotlight`, `flag_camera_event`: the model's actions. The result says whether each took effect.
   - `get_camera_snapshot`: one picture, for hosts without the extension.
3. One source for each camera, `security-cam-front-driveway` and `security-cam-back-patio`:
   - `profiles: ["webrtc"]`, `media: [{ kind: "video", direction: "server-to-host" }]`, `data: ["observations", "app"]`, and a `stateResource` with the same state as the observations.
   - Real WebRTC via `werift` (`RTCPeerConnection`) + `ffmpeg` streaming VP8 RTP packets over a local ephemeral UDP port into `werift`'s video track.
   - Default `SOURCE=sim`: crisp 640x360 @ 20-24fps dynamic synthetic security-cam video via `ffmpeg` (check filter availability or use `testsrc2` / `color` + moving overlay safely so it never crashes if `drawtext`/freetype is unavailable).
   - Optional `SOURCE=webcam` (macOS `avfoundation`), `SOURCE=screen`, and `SOURCE=rtsp://...`.
   - WebRTC DataChannel (`mcp-realtime`):
     - Periodically (~1s) and on state changes, broadcast `{ type: "scene:state", cameraId, cameraName, source, ptz: { pan, tilt, zoom }, spotlight, anomaly, objects, timestamp }`.
     - Handle the user's input. An `actor` in it is ignored:
       - `ptz:move` (`direction`: `left | right | up | down | zoom_in | zoom_out | reset`)
       - `camera:spotlight` (`enabled: boolean`)
       - `scene:inject_event` (`event`: `"person_at_door" | "delivery_van" | "package_left" | "motion_alert" | "clear"`)
   - Cleanly terminate `ffmpeg` child processes, UDP sockets, and `RTCPeerConnection` on `onClose` or process shutdown.

## Sandboxed MCP App Requirements (`mcp-app.html`, `src/mcp-app.tsx`, `src/styles.css`)
- Single-file Vite bundle (`dist/mcp-app.html`) served at `ui://security-cam/mcp-app.html`.
- Uses `useApp()` + `useRealtimeApp()` (zero direct `fetch`, `WebSocket`, or `RTCPeerConnection`!).
- Renders zero-copy `ImageBitmap` frames on `<canvas>` (calling `frame.frame.close()` after `drawImage`) with security-cam HUD overlay (REC indicator, live FPS/frame count, camera name, PTZ crosshair, spotlight indicator, anomaly banner, and Human vs Model action badges).
- Controls: PTZ pad, Spotlight toggle, Injectable Scene Events (`Person at Door`, `Delivery Van`, `Clear`), and **"Test CSP (`connect-src 'none'`) Exfil"** button (`runCspExfilTest()`).

## Verification
- `pnpm --filter @mcp-realtime/security-cam-server build` and `typecheck` pass with 0 errors.
- Start briefly on `PORT=13101`, verify `/health`, verify `pnpm cli --url http://localhost:13101/mcp --list`, and verify a real WebRTC `realtime/open` SDP offer/answer round-trip with `werift` succeeds and cleans up `ffmpeg`.
