# Demo 3 Spec: `examples/live-ops-server` (Port `3103`)

Build the **Real-Time Ops Console, High-Frequency Telemetry Bus, and Interruptible Process Runner** over Host-Owned WebSocket Connections (upgrading `ext-apps/examples/system-monitor-server` from polling to true full-duplex streaming + instant Human/Agent `Ctrl-C` & `E-STOP`).

## Read First
- `docs/DEMO_CONTRACT.md`
- `packages/ext-realtime/src/server.ts`, `packages/ext-realtime/src/protocol.ts`, `packages/ext-realtime/src/react.ts`
- `examples/realtime-host/src/model-bridge.ts` (match exact payloads: `telemetry:tick`, `process:output`, `ops:estop`, `process:interrupt`)

## Isolation Rules
- **Only create/edit files inside `examples/live-ops-server/`**.
- All dependencies (`@mcp-realtime/ext-realtime`, `@modelcontextprotocol/server`, `@modelcontextprotocol/ext-apps`, `systeminformation`, `ws`, `react`, `lucide-react`, `vite`, `vite-plugin-singlefile`, `zod`) are already installed. Do NOT run `pnpm install` or modify root files, `packages/`, or `examples/realtime-host/`.

## Server Requirements (`server.ts`, `main.ts`, `src/ops-engine.ts`)
1. Use official `McpServer` (`@modelcontextprotocol/server`) with `{ extensions: [registry.createServerExtension()] }`, `registerAppTool` / `registerAppResource` (`@modelcontextprotocol/ext-apps/server`), and `startRealtimeMcpServer({ name: "live-ops-server", port: Number(process.env.PORT ?? 3103), ... })`.
2. Tools:
   - `open_ops_console`: bound to `_meta.ui.resourceUri = "ui://live-ops/mcp-app.html"`, returns host system summary + available sources (`ops-telemetry`, `ops-process`).
   - `get_system_info`: returns static host info (hostname, platform, CPU model/cores, total memory).
3. Two Host-Owned WebSocket Connections:
   - **`ops-telemetry`** (`transports: ["websocket"]`, `media: ["data"]`, `appUri: "ui://live-ops/mcp-app.html"`):
     - Streams 20Hz (`50ms`) `telemetry:tick` messages combining real host CPU/mem stats (sampled cleanly every 1s via `systeminformation`/`os`) + smooth high-frequency synthetic reactor/service telemetry (`tempC`, `rpm`, `loadPercent`, `cpuPercent`, `memPercent`, `status: "nominal" | "fault" | "estop"`, `fault: boolean`, `seq`, `timestamp`).
     - Inbound commands: `ops:inject_fault` (ramps `tempC` > 90°C, `fault: true`), `ops:estop` (`actor: "human" | "model"`, `reason?` — immediately halts spike and broadcasts `ops:event`), `ops:reset` (returns to nominal), PLUS also accepts `process:start`, `process:input`, `process:interrupt` so the unified MCP App can drive both telemetry and process console on one socket!
   - **`ops-process`** (`transports: ["websocket"]`, `media: ["data"]`, `appUri: "ui://live-ops/mcp-app.html"`):
     - Spawns real allowlisted child jobs (`node -e ...`: `deploy-pipeline`, `stress-test-runaway`, `system-diagnostics`), streaming live `process:output` (`stream: "stdout" | "stderr"`, `line`, `timestamp`) and `process:state` (`running | exited | interrupted`).
     - Inbound commands: `process:start` (`preset`), `process:input` (`text` written to child stdin), `process:interrupt` (`actor: "human" | "model"`, `reason?` — sends real `SIGINT`/`SIGTERM` to child process and broadcasts interrupt event).
     - Clean up child processes on disconnect or server shutdown.

## Sandboxed MCP App Requirements (`mcp-app.html`, `src/mcp-app.tsx`, `src/styles.css`)
- Single-file Vite bundle (`dist/mcp-app.html`) served at `ui://live-ops/mcp-app.html`.
- Uses `useApp()` + `useRealtimeApp()` (zero direct network calls!).
- Dark ops dashboard with:
  - High-frequency SVG sparkline charts for Temperature (`°C` with `88°C` threshold line), CPU/Load (`%`), and Memory (`%`) + live Hz badge.
  - Controls: **Inject Thermal Spike**, **E-STOP**, **Reset Nominal**, plus **Start Deploy Job**, **Start Runaway Job**, **Send Ctrl-C**.
  - Streaming terminal log view + stdin command box + audit log distinguishing **Human** vs **Model (Auto-Watcher)** interrupts & E-STOPs.
  - **"Test CSP (`connect-src 'none'`) Exfil"** button calling `runCspExfilTest()`.

## Verification
- `pnpm --filter @mcp-realtime/live-ops-server build` and `typecheck` pass with 0 errors.
- Start briefly on `PORT=13103`, verify `/health`, and run `pnpm cli --url http://localhost:13103/mcp --source ops-telemetry --duration 3` AND test `ops-process` via `headless-cli` to prove zero-UI headless parity.
