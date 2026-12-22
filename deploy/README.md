# Deploying MCP Realtime Servers Remotely

Every server in `examples/*-server/` speaks **stateless MCP `2026-07-28`** (`createMcpHandler` + `server/discover` + pure JSON responses by default, with stateless 2025 fallback unless `MCP_LEGACY_MODE=reject`).

Because the NASA, Tokyo Traffic, and Watering Hole servers stream live VP8 video over **WebRTC**, remote hosts need **either**:
- Direct UDP reachability (e.g., a VPS with Docker opening UDP ports `40000-40149`, or Fly.io with a dedicated IPv4 / TURN), **or**
- A **TURN relay** (`WEBRTC_ICE_SERVERS`) — which works everywhere (Fly.io, Railway, Render, Cloud Run, and behind corporate firewalls; set `WEBRTC_FORCE_TURN_TCP=1` if the host blocks outbound UDP).

## Environment Variables (All Servers)

| Variable | Description |
| :--- | :--- |
| `PORT` | HTTP listen port (default `3104` / `3105` / `3106`, or `8080` in Docker/Fly). |
| `PUBLIC_URL` | Public HTTPS base URL (e.g., `https://nasa-mcp.example.com`). Automatically upgrades WS URLs to `wss://`. |
| `WEBRTC_USE_STUN` | Set `1` to enable STUN (`stun:stun.l.google.com:19302`) automatically. |
| `WEBRTC_ICE_SERVERS` | JSON array of STUN/TURN servers (used by server `werift` AND advertised in `realtime/list` to browser/CLI clients). |
| `WEBRTC_ICE_PORT_RANGE` | UDP port range for `werift` ICE sockets (e.g., `40000-40049`). |
| `WEBRTC_PUBLIC_IP` | Public IPv4 address for 1:1 NAT containers (VPS/EC2/DO). |
| `WEBRTC_FORCE_TURN_TCP` | Set `1` on platforms that block outbound UDP (requires a TURN-over-TCP/TLS server in `WEBRTC_ICE_SERVERS`). |
| `MCP_LEGACY_MODE` | `stateless` (default) or `reject` (strict `2026-07-28` stateless only). |
| `MCP_BEARER_TOKEN` | Optional static Bearer token required on `/mcp`. |
| `VIDEO_FEED_YOUTUBE` | Set `0` to skip looking up live streams on YouTube and show recorded footage. |
| `NASA_STREAM_URL` / `TOKYO_STREAM_URL` / `WATERING_HOLE_STREAM_URL` | Optional direct HLS/RTSP live stream URL override (otherwise `yt-dlp` resolves YouTube Live automatically). |

Without authentication, everyone who connects is the same caller and shares the notes they save.

## Option 1: Any VPS / Docker Host (Fastest Direct WebRTC)

```bash
WEBRTC_PUBLIC_IP=<YOUR_VPS_IP> \
  docker compose -f deploy/docker-compose.yml up -d --build
```

Put Caddy or Nginx in front for HTTPS (`/mcp` → `3104`, `3105`, `3106`), and allow UDP `40000-40149` in the VPS firewall.

## Option 2: Fly.io (3 Remote Stateless MCP Servers)

```bash
# Deploy NASA, Tokyo Traffic, and Watering Hole servers
fly launch --copy-config --config deploy/fly.nasa.toml --no-deploy
fly secrets set --config deploy/fly.nasa.toml \
  WEBRTC_ICE_SERVERS='[{"urls":"stun:stun.l.google.com:19302"},{"urls":"turn:<turn-host>:443?transport=tcp","username":"<user>","credential":"<pass>"}]'
fly deploy --config deploy/fly.nasa.toml

# Repeat with deploy/fly.tokyo.toml and deploy/fly.watering-hole.toml
```

## Connecting the Local Host Playground to Remote MCP Servers

```bash
SERVERS='["https://mcp-nasa-live.fly.dev/mcp","https://mcp-tokyo-traffic-live.fly.dev/mcp","https://mcp-watering-hole-live.fly.dev/mcp"]' \
  HOST_PORT=8090 SANDBOX_PORT=8091 pnpm --filter @mcp-realtime/realtime-host start
```

Or add any remote `https://<host>/mcp` URL directly in the **MCP Client** tab of the Host Playground.
