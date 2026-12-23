# Headless CLI (`@mcp-realtime/headless-cli`)

An MCP realtime host **without a browser UI**. It discovers and connects to **any** server that speaks `io.modelcontextprotocol/realtime` (or plain stateless MCP without the extension) — with zero server-specific code.

![Headless CLI output](../../docs/screenshots/headless-cli.png)

## What It Demonstrates

- **Protocol-driven discovery:** Lists tools and realtime sources (`realtime/list`) on any MCP server.
- **Tool-to-source handoff with consent:** Calling a tool whose result carries `_meta["io.modelcontextprotocol/realtime"]` prompts before opening the live connection (or connects immediately with `--yes`).
- **Both transports headlessly:** Connects over **WebSocket** (`ws`) or **WebRTC** (`werift`), logging app messages, binary frames, live state updates, and VP8/Opus RTP packet & byte counters.
- **Live state comparison (`--compare`):** Follows a source's **subscribed resource** and **realtime observations** simultaneously under selectable simulated round-trip delays (`0`, `80`, or `200` ms) and prints matched arrival deltas, request counts, and wire bytes.
- **Interactive terminal profile:** Any source advertising the [`terminal`](../../proposals/realtime/profiles/terminal.md) interaction profile automatically takes over your local TTY (keystrokes go straight to the remote PTY; press `Ctrl-]` to leave and let the model type again).
- **Privacy boundary:** Never sends a microphone stream (even when a server offers a `host-to-server` audio source).

## How It Works

```mermaid
sequenceDiagram
  participant CLI as Headless CLI
  participant MCP as Any MCP Server (/mcp)
  participant Live as WebSocket / WebRTC (werift)

  CLI->>MCP: initialize + server/discover (MCP 2026-07-28)
  CLI->>MCP: tools/list & realtime/list
  alt Tool handoff (--call)
    CLI->>MCP: tools/call
    MCP-->>CLI: result + _meta["io.modelcontextprotocol/realtime"]
    Note over CLI: Prompts for consent unless --yes
  end
  CLI->>MCP: realtime/open (WS ticket or WebRTC SDP offer)
  MCP-->>CLI: connectionId + wsUrl/ticket or SDP answer
  CLI<-->Live: Full-duplex app messages, observations, RTP media, or PTY bytes
  CLI->>MCP: realtime/close (on Ctrl-C, quit, or --duration)
```

## Prerequisites & Build

From the repository root:

```bash
pnpm install
pnpm build:ext && pnpm build:cli
```

Start one or more demo servers first (either all at once with `pnpm start`, or a single server such as `pnpm --filter @mcp-realtime/security-cam-server start`).

## How to Run

### List a server's sources and tools

```bash
pnpm cli --url http://localhost:3101/mcp --list
```

### Open a realtime source directly

```bash
# WebRTC video + observations (logs VP8 RTP packets/bytes and live state)
pnpm cli --url http://localhost:3101/mcp --source security-cam-front-driveway --duration 5

# WebSocket data source + send an application message as a view would
pnpm cli --url http://localhost:3102/mcp --source collab-canvas \
  --send '{"type":"cursor:move","actor":"agent","x":420,"y":180}' --duration 3
```

### Call a tool and follow its realtime handoff

```bash
# Prompts before connecting if the tool result refers to a source; pass --yes to connect immediately
pnpm cli --url http://localhost:3109/mcp --call disco_get_state
pnpm cli --url http://localhost:3103/mcp --call pty_start --args '{"preset":"shell"}' --yes
```

### Follow live state without a realtime connection (`--state-only`)

```bash
# Subscribes to the source's stateResource only (no WebSocket or WebRTC connection)
pnpm cli --url http://localhost:3101/mcp --source security-cam-front-driveway --state-only --duration 4

# Or open the connection and take live state from observations instead of the resource
pnpm cli --url http://localhost:3101/mcp --source security-cam-front-driveway --state observations --duration 4
```

### Compare subscribed resources vs. observations (`--compare`)

```bash
pnpm cli --url http://localhost:3102/mcp --source collab-canvas --compare --delay 80 --duration 10
pnpm cli --url http://localhost:3107/mcp --source tldraw-live-canvas --compare --delay 80
```

### Attach to an unfamiliar remote terminal (`terminal` profile)

```bash
# Connects your local terminal directly to Live Ops's PTY; press Ctrl-] to detach and hand control back
pnpm cli --url http://localhost:3103/mcp --source ops-pty
```

## CLI Flags & Interactive Commands

| Flag | Description |
| --- | --- |
| `--url <mcp url>` | **Required.** Streamable HTTP MCP server endpoint (e.g. `http://localhost:3101/mcp`). |
| `--list` | Print all realtime sources and tools, then exit. |
| `--source <id>` | Open a specific realtime source by ID. |
| `--params <json>` | Optional JSON parameters passed to `realtime/open`. |
| `--call <tool>` | Invoke an MCP tool and follow any returned realtime reference. |
| `--args <json>` | JSON arguments for `--call`. |
| `--yes` | Automatically accept connecting to sources referenced by tool results. |
| `--profile <webrtc\|websocket>` | Force a specific transport profile when a source supports both. |
| `--state <resource\|observations>` | Choose where live state comes from (`resource` by default; falls back if only one is offered). |
| `--state-only` | With `--source`, follow the `stateResource` subscription without opening a realtime connection. |
| `--compare` | With `--source`, run subscribed resource and observations in parallel and print a comparison ledger. |
| `--delay <0\|80\|200>` | With `--compare`, simulate network round-trip latency in ms on both paths. |
| `--send <json>` | Send an initial application message once connected. |
| `--duration <seconds>` | Automatically close and exit after N seconds. |

While connected interactively, type any of these commands on stdin:
- `sources` / `tools` — list sources or tools
- `call <tool> [json]` — invoke a tool
- `open <source> [json]` / `reopen` / `close` — manage the active source
- `{...}` — send a raw JSON application message to the open source
- `terminal` — re-enter raw TTY mode for a `terminal`-profile source (`Ctrl-]` leaves)
- `type "<text>"` — send terminal input from a script (e.g. `type "ls -la\r"`)
- `wait <seconds>` — pause between scripted commands
- `quit` — cleanly close and exit

## How to Test

```bash
pnpm test:cli
# or directly:
pnpm --filter @mcp-realtime/headless-cli test
```

The test suite verifies generic discovery, consent gating, tool handoffs, state subscriptions vs. observations, terminal profile control, and guarantees **zero server-specific code** exists in the CLI by running against an ephemeral server defined only in the tests.
