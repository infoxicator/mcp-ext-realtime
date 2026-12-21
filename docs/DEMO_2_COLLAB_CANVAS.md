# Demo 2 Spec: `examples/collab-canvas-server` (Port `3102`)

Build the **Human↔Agent Live Collaborative Whiteboard MCP App** using Host-Owned WebSocket Connections with **zero `updateModelContext` round-trip** (contrasting directly with `excalidraw/excalidraw-mcp` and `tldraw` MCP apps).

## Read First
- `docs/DEMO_CONTRACT.md`
- `packages/ext-realtime/src/server.ts`, `packages/ext-realtime/src/protocol.ts`, `packages/ext-realtime/src/react.ts`
- `examples/realtime-host/src/model-bridge.ts`

## Isolation Rules
- **Only create/edit files inside `examples/collab-canvas-server/`**.
- All dependencies (`@mcp-realtime/ext-realtime`, `@modelcontextprotocol/server`, `@modelcontextprotocol/ext-apps`, `ws`, `react`, `lucide-react`, `vite`, `vite-plugin-singlefile`, `zod`) are already installed. Do NOT run `pnpm install` or modify root files, `packages/`, or `examples/realtime-host/`.

## Server Requirements (`server.ts`, `main.ts`, `src/board-state.ts`)
1. Use official `McpServer` (`@modelcontextprotocol/server`) with `{ extensions: [registry.createServerExtension()] }`, `registerAppTool` / `registerAppResource` (`@modelcontextprotocol/ext-apps/server`), and `startRealtimeMcpServer({ name: "collab-canvas-server", port: Number(process.env.PORT ?? 3102), ... })`.
2. Tools:
   - `open_collab_board`: bound to `_meta.ui.resourceUri = "ui://collab-canvas/mcp-app.html"`, returns board summary + sourceId `collab-canvas`.
   - `reset_board`: resets board to a clean starter architecture (`Client` → `API Gateway` → `App Service`).
3. WebSocket Source `collab-canvas`:
   - `transports: ["websocket"]`, `media: ["data"]`, `appUri: "ui://collab-canvas/mcp-app.html"`, `modelHints: { samplePrompt: "Add a Redis cache and Postgres database and connect them to the API." }`.
   - Authoritative board state: nodes (`id`, `kind: "service" | "db" | "cache" | "queue" | "note"`, `label`, `x`, `y`, `width`, `height`, `color`, `author: "human" | "agent"`), directed edges (`id`, `from`, `to`, `label?`), and live cursors (`human`, `agent`).
   - Real-time WS ops:
     - Server → Host: `board:snapshot`, `shape:upsert`, `shape:move`, `shape:delete`, `edge:upsert`, `cursor:move`, `collab:metrics`
     - Host → Server: `shape:upsert`, `shape:move`, `shape:delete`, `edge:upsert`, `cursor:move`, `board:reset`, `agent:request` (`{ prompt }`), `agent:toggle` (`{ enabled }`)
   - **Live Agent Co-Editor Engine**:
     - When a human adds/moves a node (with co-edit enabled), within ~150-300ms animate a visible **Agent Cursor** to the target area and perform a helpful live co-edit (e.g. connecting edges, adding a complementary node or sticky review note, avoiding loops).
     - When `agent:request` arrives, parse intent (cache/db/queue/auth/layout/review) and stream animated agent cursor + new nodes & edges live over WS.
     - Broadcast ops to all connected sessions.

## Sandboxed MCP App Requirements (`mcp-app.html`, `src/mcp-app.tsx`, `src/styles.css`)
- Single-file Vite bundle (`dist/mcp-app.html`) served at `ui://collab-canvas/mcp-app.html`.
- Uses `useApp()` + `useRealtimeApp()` (zero direct network calls!).
- Interactive SVG whiteboard: add nodes (`Service`, `Database`, `Cache`, `Queue`, `Note`), drag nodes smoothly (streaming `shape:move` + `cursor:move`), connect edges, delete selected node, toggle live Agent Co-Editor, quick agent prompts (`+ Cache & DB`, `Auto-Layout`, `Arch Review`), glowing animated AI Agent Cursor, Human vs Agent authorship badges.
- Compact **Live Comparison HUD** contrasting *Realtime Source (~15ms delta, 0 updateModelContext turns)* vs *Legacy Excalidraw/tldraw MCP App (2000ms debounce + checkpoint upload + blocked on next turn)*.
- **"Test CSP (`connect-src 'none'`) Exfil"** button calling `runCspExfilTest()`.

## Verification
- `pnpm --filter @mcp-realtime/collab-canvas-server build` and `typecheck` pass with 0 errors.
- Start briefly on `PORT=13102`, verify `/health`, and run `pnpm cli --url http://localhost:13102/mcp --source collab-canvas --send '{"type":"agent:request","prompt":"Add a Redis cache and Postgres DB"}' --duration 3` to verify headless WS op streaming.
