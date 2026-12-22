/** Runs in the server container. One MCP server with every option's tools; one job at a time. */
import dgram from "node:dgram";
import { startBaselineServer } from "../lib/mcp.js";
import { watchEventLoop } from "../lib/util.js";
import { realtimeOnLibwebrtc } from "../realtime-libwebrtc.js";
import { clock, until } from "./clock.js";
import { replyEvents } from "./conversation.js";
import type { Job, ServerTask } from "./job.js";
import { applyNetwork, clearNetwork, disableOffloads } from "./shape.js";
import { TASKS } from "./tasks.js";

const JOB = "/job";
disableOffloads();
clearNetwork();
let task: ServerTask | undefined;
let realtime = realtimeOnLibwebrtc([]);
let result: Promise<unknown> = Promise.resolve(null);

async function run(job: Job): Promise<unknown> {
  task = job.task === "probe" ? undefined : TASKS[job.task]!.serve(job);
  realtime = realtimeOnLibwebrtc(task?.source ? [task.source] : []);
  await until(job.shapeAt);
  const network = applyNetwork(job.condition, job.startAt);
  const lag = watchEventLoop();
  await until(job.endAt);
  const measured = task?.finish();
  const link = network();
  realtime.closeAll();
  return { ...(measured as object), link, eventLoop: lag() };
}

const body = async (req: import("node:http").IncomingMessage) => { let text = ""; for await (const part of req) text += part; return text; };
await startBaselineServer({
  name: "netlab", host: "0.0.0.0", port: 8000,
  register: (server) => {
    for (const { register } of Object.values(TASKS)) register(server);
  },
  extensions: [replyEvents, { id: realtime.extension().id, setup: (ctx) => realtime.extension().setup(ctx) }],
  appSocket: (socket) => task?.onSocket?.(socket),
  other: (req, res) => {
    if (req.url === JOB && req.method === "POST") {
      void body(req).then((text) => { result = run(JSON.parse(text)).catch((error) => ({ error: String(error?.stack ?? error) })); res.end("{}"); });
      return true;
    }
    if (req.url === JOB) { void result.then((value) => res.end(JSON.stringify(value))); return true; }
    if (req.url === "/bulk") { // For the probe: as much as TCP can carry until the host stops reading.
      const block = Buffer.alloc(64 * 1024);
      const more = () => { while (!res.destroyed && res.write(block)); };
      res.on("drain", more);
      res.on("error", () => {});
      more();
      return true;
    }
    return false;
  },
});
const echo = dgram.createSocket("udp4");
echo.on("message", (message, from) => echo.send(message, from.port, from.address));
echo.bind(8001);
process.on("uncaughtException", (error) => console.error("server:", error));
process.on("unhandledRejection", (error) => console.error("server:", error));
console.log("ready", Math.round(clock()));
