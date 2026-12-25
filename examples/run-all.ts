import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

interface DemoTarget {
  name: string;
  dir: string;
  port: number;
  url: string;
  filter: string;
}

const DEMO_TARGETS: DemoTarget[] = [
  {
    name: "security-cam-server",
    dir: path.join(__dirname, "security-cam-server"),
    port: 3101,
    url: "http://localhost:3101/mcp",
    filter: "@mcp-realtime/security-cam-server",
  },
  {
    name: "collab-canvas-server",
    dir: path.join(__dirname, "collab-canvas-server"),
    port: 3102,
    url: "http://localhost:3102/mcp",
    filter: "@mcp-realtime/collab-canvas-server",
  },
  {
    name: "live-ops-server",
    dir: path.join(__dirname, "live-ops-server"),
    port: 3103,
    url: "http://localhost:3103/mcp",
    filter: "@mcp-realtime/live-ops-server",
  },
  {
    name: "nasa-video-server",
    dir: path.join(__dirname, "nasa-video-server"),
    port: 3104,
    url: "http://localhost:3104/mcp",
    filter: "@mcp-realtime/nasa-video-server",
  },
  {
    name: "tokyo-traffic-server",
    dir: path.join(__dirname, "tokyo-traffic-server"),
    port: 3105,
    url: "http://localhost:3105/mcp",
    filter: "@mcp-realtime/tokyo-traffic-server",
  },
  {
    name: "watering-hole-server",
    dir: path.join(__dirname, "watering-hole-server"),
    port: 3106,
    url: "http://localhost:3106/mcp",
    filter: "@mcp-realtime/watering-hole-server",
  },
  {
    name: "tldraw-mcp-server",
    dir: path.join(__dirname, "tldraw-mcp-server"),
    port: 3107,
    url: "http://localhost:3107/mcp",
    filter: "@mcp-realtime/tldraw-mcp-server",
  },
  {
    name: "browser-kvm-server",
    dir: path.join(__dirname, "browser-kvm-server"),
    port: 3108,
    url: "http://localhost:3108/mcp",
    filter: "@mcp-realtime/browser-kvm-server",
  },
  {
    name: "disco-synth-server",
    dir: path.join(__dirname, "disco-synth-server"),
    port: 3109,
    url: "http://localhost:3109/mcp",
    filter: "@mcp-realtime/disco-synth-server",
  },
  {
    name: "live-doc-server",
    dir: path.join(__dirname, "live-doc-server"),
    port: 3110,
    url: "http://localhost:3110/mcp",
    filter: "@mcp-realtime/live-doc-server",
  },
  {
    name: "live-audio-server",
    dir: path.join(__dirname, "live-audio-server"),
    port: 3111,
    url: "http://localhost:3111/mcp",
    filter: "@mcp-realtime/live-audio-server",
  },
  {
    name: "roundtable-server",
    dir: path.join(__dirname, "roundtable-server"),
    port: 3112,
    url: "http://localhost:3112/mcp",
    filter: "@mcp-realtime/roundtable-server",
  },
  {
    name: "car-telemetry-server",
    dir: path.join(__dirname, "car-telemetry-server"),
    port: 3113,
    url: "http://localhost:3113/mcp",
    filter: "@mcp-realtime/car-telemetry-server",
  },
  {
    name: "computer-ears-server",
    dir: path.join(__dirname, "computer-ears-server"),
    port: 3114,
    url: "http://localhost:3114/mcp",
    filter: "@mcp-realtime/computer-ears-server",
  },
];

function isImplemented(target: DemoTarget): boolean {
  return fs.existsSync(path.join(target.dir, "main.ts"));
}

const children: ChildProcess[] = [];

function launch(label: string, args: string[], extraEnv: Record<string, string> = {}) {
  const child = spawn("pnpm", args, {
    cwd: ROOT_DIR,
    env: { ...process.env, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });

  child.stdout?.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString().split("\n")) {
      if (line.trim()) console.log(`[${label}] ${line}`);
    }
  });

  child.stderr?.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString().split("\n")) {
      if (line.trim()) console.error(`[${label}] ${line}`);
    }
  });

  child.on("exit", (code) => {
    if (code !== null && code !== 0) {
      console.error(`[${label}] exited with code ${code}`);
    }
  });

  children.push(child);
  return child;
}

const activeDemos = DEMO_TARGETS.filter(isImplemented);
const serverUrls = DEMO_TARGETS.map((d) => d.url);

console.log("=== MCP Realtime Playground ===");
console.log(
  `Active demo servers (${activeDemos.length}/${DEMO_TARGETS.length}):`,
  activeDemos.map((d) => `${d.name} (:${d.port})`).join(", ") || "none implemented yet",
);

for (const demo of activeDemos) {
  launch(demo.name, ["--filter", demo.filter, "dev"], {
    PORT: String(demo.port),
  });
}

launch("realtime-host", ["--filter", "@mcp-realtime/realtime-host", "dev"], {
  SERVERS: JSON.stringify(serverUrls),
  HOST_PORT: process.env.HOST_PORT || "8080",
  SANDBOX_PORT: process.env.SANDBOX_PORT || "8081",
});

function shutdown() {
  console.log("\nShutting down all processes...");
  for (const child of children) {
    child.kill("SIGTERM");
  }
  setTimeout(() => process.exit(0), 500);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
