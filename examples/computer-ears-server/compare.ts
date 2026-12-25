/**
 * The demo player starts to crackle, and a scripted listener has to pause it. How long does that take, live and with clips?
 *
 *   pnpm ears:compare [--runs 12] [--think 0,2] [--out results/compare.json]
 *
 * --think  How long the listener takes to answer after it heard something, in seconds. With clips, one agent turn follows the
 *          other, so what plays meanwhile comes with the next clip.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { connectSource, createRealtimeClientExtension, getRealtimeReference, listSources } from "@mcp-realtime/ext-realtime/client";
import { startRealtimeMcpServer } from "@mcp-realtime/ext-realtime/server";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { RTCPeerConnection, useOPUS, useVP8 } from "werift";
import { createEarsServer } from "./server.js";
import { OpusReceiver } from "./src/audio.js";
import { CrackleDetector } from "./src/crackle.js";
import { Player } from "./src/player.js";

const WAYS = { live: "Live", "clip 0.5": "0.5 s clips", "clip 1": "1 s clips", "clip 3": "3 s clips", "clip 8": "8 s clips" } as const;
type Way = keyof typeof WAYS;

const { values } = parseArgs({ options: { runs: { type: "string", default: "12" }, think: { type: "string", default: "0,2" }, out: { type: "string" } } });
const runs = Number(values.runs), thinks = values.think.split(",").map(Number);

async function once(way: Way, think: number, run: number) {
  // Spread evenly over the length of every kind of clip, so that none is lucky with when the crackle starts. The same for every way.
  const player = new Player(undefined, () => 5 + 8 * ((run + 0.5) * 0.618034 % 1));
  const ears = createEarsServer({ player });
  const server = await startRealtimeMcpServer({ name: "compare", port: 0, host: "127.0.0.1", registry: ears.registry, createMcpServer: ears.createServer });
  const { port } = server.httpServer.address() as { port: number };
  const client = new Client({ name: "compare", version: "1" }, { versionNegotiation: { mode: "auto" }, extensions: [createRealtimeClientExtension()] });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
  const detector = new CrackleDetector();
  let clips = 0;
  try {
    const { cracklesAt } = player;
    if (way === "live") {
      const reference = getRealtimeReference(await call("open_ears"))!;
      const source = (await listSources(client)).find(({ id }) => id === reference.sourceId)!;
      const opus = new OpusReceiver();
      let heard = () => {};
      const crackled = new Promise<void>((resolve) => { heard = resolve; });
      const connection = await connectSource(client, source, {
        params: reference.params,
        createPeer: () => {
          const peer = new RTCPeerConnection({ bundlePolicy: "max-bundle", codecs: { audio: [useOPUS()], video: [useVP8()] } });
          peer.onTrack.subscribe((track) => track.onReceiveRtp.subscribe((packet) => {
            const samples = opus.samples(packet);
            if (samples && detector.push(samples)) heard();
          }));
          return peer as never;
        },
      });
      await crackled;
      await delay(think * 1000);
      await call("control_player", { action: "pause" });
      const took = performance.now() - cracklesAt!;
      await connection.close();
      opus.close();
      return { took, clips };
    }
    const seconds = Number(way.split(" ")[1]);
    for (let after: number | undefined; ;) {
      const { content } = await call("record_app", { seconds, ...after !== undefined && { after } });
      clips++;
      const [words, clip] = content as unknown as [{ text: string }, { data: string }];
      after = Number(/after=([\d.]+)\.$/.exec(words.text)![1]);
      const bytes = Buffer.from(clip.data, "base64").subarray(44);
      const crackles = detector.push(Int16Array.from({ length: bytes.length / 2 }, (_, i) => bytes.readInt16LE(i * 2)), 16_000);
      await delay(think * 1000);
      if (!crackles) continue;
      await call("control_player", { action: "pause" });
      return { took: performance.now() - cracklesAt!, clips };
    }
  } finally {
    await client.close();
    await server.close();
    ears.close();
  }
}

const lag = monitorEventLoopDelay({ resolution: 5 });
lag.enable();
const results: Array<{ way: Way; think: number; run: number; took: number; clips: number }> = [];
process.setMaxListeners(0); // Every server adds its own.
// Runs share this process and mostly wait, six of each kind at a time. The last line says whether they slowed each other down.
for (let first = 0; first < runs; first += 6) {
  await Promise.all((Object.keys(WAYS) as Way[]).flatMap((way) => thinks.flatMap((think) =>
    Array.from({ length: Math.min(6, runs - first) }, async (_, i) => { results.push({ way, think, run: first + i, ...await once(way, think, first + i) }); }))));
}
const seconds = (ms: number) => (ms / 1000).toFixed(2);
for (const think of thinks) {
  console.log(`\nThe listener answers in ${think} s. From the first crackle to the pause, over ${runs} runs:\n`);
  console.log("| | Median | Slowest | Clips made |\n| --- | --- | --- | --- |");
  for (const way of Object.keys(WAYS) as Way[]) {
    const mine = results.filter((one) => one.way === way && one.think === think);
    const took = mine.map((one) => one.took).sort((a, b) => a - b);
    const median = (took[Math.floor((took.length - 1) / 2)] + took[Math.ceil((took.length - 1) / 2)]) / 2;
    console.log(`| ${WAYS[way]} | ${seconds(median)} s | ${seconds(took.at(-1)!)} s | ${Math.round(mine.reduce((sum, one) => sum + one.clips, 0) / mine.length) || "none"} |`);
  }
}
console.log(`\nThis process was late by at most ${Math.round(lag.max / 1e6)} ms, and ${Math.round(lag.percentile(99) / 1e6)} ms at the 99th percentile.`);
if (values.out) {
  await mkdir(dirname(values.out), { recursive: true });
  await writeFile(values.out, `${JSON.stringify({ runs, thinks, results }, null, 2)}\n`);
}
process.exit(0);
