/** A vibration sensor. It knows nothing about cameras or about maintenance. */
import { RealtimeRegistry, type RealtimeServerConnection } from "@mcp-realtime/ext-realtime/server";
import { McpServer } from "@modelcontextprotocol/server";
import { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import { z } from "zod";
import { random } from "../../../../evidence/src/lib/util.js";
import { buckets, iso, TIMED_DATA, TimedPingSchema, type TimedMessage } from "../timed.js";
import type { TelemetryConfig } from "../world.js";
import { SAMPLE_MS } from "./rates.js";
import { parseTime, play, runServer, ServerClock, SourceState, Tape, type Built } from "./kit.js";

const PER_BATCH = 10;
const UNIT = "mm/s";
const LIMIT = 3;
const time = z.string().optional().describe("ISO 8601 time on this server's clock");

async function build(config: TelemetryConfig): Promise<Built> {
  const clock = new ServerClock(config.clock);
  const registry = new RealtimeRegistry();
  const events = new EventsExtension({ emitBuffer: { maxEvents: 100, maxAgeMs: config.keepMs } });
  const strong = events.registerEvent("vibration_above_limit", {
    emitOnly: true, description: `The vibration went above ${LIMIT} ${UNIT}. \`capturedAt\` is the first sample above it.`,
    payloadSchema: z.object({ value: z.number(), capturedAt: z.string(), clockErrorMs: z.number().nullable() }),
  });
  const tape = new Tape<number[]>(clock, config.keepMs);
  const live = new Set<RealtimeServerConnection>();

  const state = new SourceState(clock, config.observations, () => registry.stateChanged("press-vibration"), () => {
    let batches = tape.read({ from: clock.now() - 600 - config.lateUpToMs });
    // Only the newest part without a hole, because the state says that it covers all the time from `from`.
    batches = batches.slice(Math.max(0, batches.findLastIndex((batch, i) => i > 0 && batch.from - batches[i - 1]!.to > 5))).filter((batch, i, all) => batch.to > all.at(-1)!.to - 600);
    const values = batches.flatMap(({ data }) => data);
    return { about: { unit: UNIT, ...(values.length && {
      from: iso(batches[0]!.from), capturedAt: iso(batches.at(-1)!.to), peak: Math.max(...values), now: values.at(-1),
    }) } };
  });
  registry.registerSource({
    id: "press-vibration", title: "Vibration of the press", description: `The strength of the vibration in ${UNIT}, 100 times a second.`,
    profiles: ["websocket"], data: config.observations ? ["observations", "app"] : ["app"], interactions: [TIMED_DATA], stateResource: "press-vibration://now",
  }, {
    describeState: () => state.read(),
    onConnect: (connection) => { live.add(connection); },
    onClose: (connection) => { live.delete(connection); },
    onApp(connection, payload) {
      const ping = TimedPingSchema.safeParse(payload).data;
      if (ping) connection.sendApp({ type: "timed/clock", id: ping.id, now: clock.now(), errorMs: clock.errorMs } satisfies TimedMessage);
    },
  });

  function createServer() {
    const server = new McpServer({ name: "press-vibration", version: "0.1.0" }, { extensions: [registry.createServerExtension(), events] });
    server.registerTool("vibration_history", {
      title: "Recorded vibration", annotations: { readOnlyHint: true },
      description: `Recorded vibration in ${UNIT}. The time you ask for is divided into equal parts, each with its start, its peak and its mean. Ask again for a shorter time for more detail. `
        + "There are 100 samples a second. Times are on this server's clock, and `asOf` is that clock now. Or pass `after` with the last `cursor` to get every new sample.",
      inputSchema: z.object({ from: time, to: time, after: z.number().int().optional(), parts: z.number().int().min(1).max(100).default(40) }),
    }, async ({ from, to, after, parts }) => {
      const base = { ...clock.stamp(), unit: UNIT, cursor: tape.cursor, oldest: tape.oldest && iso(tape.oldest) };
      const items = tape.read({ after, from: parseTime(from), to: parseTime(to) });
      if (after !== undefined) {
        return { content: [{ type: "text", text: JSON.stringify({ ...base, intervalMs: SAMPLE_MS, batches: items.map((item) => ({ start: iso(item.from), values: item.data })) }) }] };
      }
      const samples = items.flatMap((item) => item.data.map((value, i) => ({ at: item.from + i * SAMPLE_MS, value })));
      const [start, end] = [parseTime(from) ?? samples[0]?.at ?? 0, parseTime(to) ?? clock.now()];
      const { width, rows } = buckets(samples, start, end, parts, SAMPLE_MS);
      return { content: [{ type: "text", text: JSON.stringify({ ...base, partMs: Math.round(width), parts: rows.map((row) => [iso(row.from), row.peak, row.mean]) }) }] };
    });
    return server;
  }

  return {
    name: "press-vibration", registry, createServer,
    begin(startAt) {
      const noise = random(config.seed + 3);
      const late = random(config.seed + 4);
      let quietSince = -Infinity;
      play(startAt, PER_BATCH * SAMPLE_MS, config.lengthMs, (index) => {
        const from = index * PER_BATCH * SAMPLE_MS;
        const values = Array.from({ length: PER_BATCH }, (_, i) => {
          const at = (from + i * SAMPLE_MS) % (config.loopMs ?? Infinity);
          const strength = config.burst && at >= config.burst.from && at < config.burst.to ? config.burst.peak * (0.75 + 0.25 * noise()) : 0.6 + 0.5 * noise();
          return Math.round(strength * 100) / 100;
        });
        // A batch exists once its last sample was taken. A slow gateway can hold it for longer, and batches then overtake each other.
        setTimeout(() => {
          const capturedAt = clock.at(startAt + from);
          tape.add(capturedAt, capturedAt + PER_BATCH * SAMPLE_MS, values);
          const message: TimedMessage = { type: "timed/samples", unit: UNIT, start: capturedAt, intervalMs: SAMPLE_MS, values };
          for (const connection of live) connection.sendApp(message);
          state.measured();
          const above = values.findIndex((value) => value > LIMIT);
          if (above < 0) return;
          const at = from + above * SAMPLE_MS;
          if (at - quietSince > 2000) void strong.emit({ data: { value: values[above]!, capturedAt: iso(clock.at(startAt + at)), clockErrorMs: clock.errorMs } });
          quietSince = at;
        }, PER_BATCH * SAMPLE_MS + late() * config.lateUpToMs);
      });
    },
  };
}

runServer(build);
