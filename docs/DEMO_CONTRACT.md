# Demo Server Implementation Contract

All three demo servers live under `examples/` and share `@mcp-realtime/ext-channels`, `@modelcontextprotocol/server`, `@modelcontextprotocol/ext-apps`, and `examples/realtime-host`.

> **Important for parallel demo builds:** All workspace dependencies (including `werift`, `ws`, `systeminformation`, `lucide-react`, `react`, `vite`, `vite-plugin-singlefile`) are **already installed** in the workspace. Do **not** edit root `package.json`, `pnpm-lock.yaml`, `packages/ext-channels/`, or `examples/realtime-host/` unless strictly necessary—keep changes scoped to your own `examples/<demo>-server/` directory.

## Port & URI Registry

| Demo Package | Default Port | MCP HTTP URL | MCP App Resource URI | Transport |
| --- | --- | --- | --- | --- |
| `examples/security-cam-server` | `3101` | `http://localhost:3101/mcp` | `ui://security-cam/mcp-app.html` | `webrtc` (+ DataChannel) |
| `examples/collab-canvas-server` | `3102` | `http://localhost:3102/mcp` | `ui://collab-canvas/mcp-app.html` | `websocket` |
| `examples/live-ops-server` | `3103` | `http://localhost:3103/mcp` | `ui://live-ops/mcp-app.html` | `websocket` |

## Required Server Pattern (`server.ts` + `main.ts`)

1. Create a `ChannelRegistry` from `@mcp-realtime/ext-channels/server` and register your channel(s) with `registerWebSocketChannel(...)` or `registerWebRTCChannel(...)`.
2. In `createServer()`, create an official `McpServer` with `{ extensions: [registry.createServerExtension()] }`.
3. Register MCP App tools and HTML UI resources using `@modelcontextprotocol/ext-apps/server`:
   - `registerAppTool(server, name, { title, description, inputSchema, _meta: { ui: { resourceUri } } }, handler)`
   - `registerAppResource(server, title, resourceUri, { mimeType: RESOURCE_MIME_TYPE }, async () => ({ contents: [{ uri: resourceUri, mimeType: RESOURCE_MIME_TYPE, text: html }] }))`
4. Start the server in `main.ts` using `startRealtimeMcpServer({ name, port, registry, createMcpServer })`.

## Required Sandboxed MCP App Pattern (`mcp-app.html` + `src/mcp-app.tsx`)

1. Bundle into a single self-contained HTML file at `dist/mcp-app.html` (`INPUT=mcp-app.html vite build`).
2. The Host enforces tamper-proof HTTP **`Content-Security-Policy: connect-src 'none'`** on the sandboxed iframe.
   - **Never** open a direct `WebSocket`, `RTCPeerConnection`, or `fetch()` inside the MCP App UI!
   - Always use `useAppChannel()` from `@mcp-realtime/ext-channels/react` (plus `useApp()` from `@modelcontextprotocol/ext-apps/react`).
3. Include a visible **"Test CSP (`connect-src 'none'`) Exfil"** button calling `runCspExfilTest()` from `useAppChannel()` so users can verify in one click that direct `fetch()` and `WebSocket` are blocked by the sandbox while the Host-bridged stream keeps running.
4. For WebRTC video apps, render incoming `ImageBitmap` frames from `onVideoFrame` directly onto a `<canvas>` and call `frame.close()` after `ctx.drawImage(frame, ...)`.
