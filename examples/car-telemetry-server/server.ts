import { readFile } from "node:fs/promises";
import { act, done, opened } from "@mcp-realtime/demo-state";
import { RealtimeRegistry } from "@mcp-realtime/ext-realtime/server";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import { z } from "zod";
import { Drive, KEPT_SECONDS, type DriveOptions } from "./src/drive.js";
import { APP_URI, CAR_SOURCE, CAR_STATE_URI, causes, causeSchema, READINGS_EVENT, targetSchema, TEST_EVENT, WARNING_EVENT } from "./src/protocol.js";

export const SERVER_NAME = "car-telemetry-server";

const source = {
  id: CAR_SOURCE,
  title: "Live Car Diagnosis",
  description: "A car while someone drives it: engine speed, load, fuel trim and more, what the driver is asked to do, and when they feel the fault.",
  stateResource: CAR_STATE_URI,
};

export function createCarServer(options: Pick<DriveOptions, "link" | "fault" | "random"> = {}) {
  const registry = new RealtimeRegistry();
  const events = new EventsExtension({ defaultNextPollMs: 1_000 });
  const warning = events.registerEvent(WARNING_EVENT, {
    emitOnly: true,
    description: "The car stored a trouble code, or its engine is too hot.",
    payloadSchema: z.object({ kind: z.enum(["engine_light", "overheating"]), second: z.number(), detail: z.string() }),
  });
  const testFinished = events.registerEvent(TEST_EVENT, {
    emitOnly: true,
    description: "The driver held the target of an instruction, can't do it now, or did not reach it in time. Has the readings of the last ten seconds.",
    payloadSchema: z.object({ instruction: z.number(), outcome: z.enum(["done", "declined", "not_reached"]), second: z.number(), readings: z.string() }),
  });
  const readings = events.registerEvent(READINGS_EVENT, {
    emitOnly: true,
    description: "The whole state of the car and its driver, twice a second.",
    payloadSchema: z.object({ state: z.string() }),
  });
  const drive = new Drive({
    ...options,
    onState: (state) => {
      registry.stateChanged(CAR_SOURCE);
      void readings.emit({ data: { state } });
    },
    onWarning: (data) => void warning.emit({ data }),
    onTestFinished: (data) => void testFinished.emit({ data }),
  });
  registry.registerSource({ ...source, profiles: ["websocket"], data: ["observations", "app"] }, {
    ...drive.handlers, describeState: () => [{ type: "text", text: drive.describe() }],
  });

  function createServer(): McpServer {
    const server = new McpServer({ name: SERVER_NAME, version: "0.1.0" }, { extensions: [registry.createServerExtension(), events] });
    const readOnly = { annotations: { readOnlyHint: true } };
    const changes = { annotations: { destructiveHint: false } };

    registerAppTool(server, "car_open", {
      title: "Open the car",
      description: "Open the live view of the car that the user drives, and read its state. Do this first. Then find the fault by asking the "
        + "driver for one short test at a time, and watch the live readings while they do it.",
      inputSchema: z.object({}),
      ...readOnly,
      _meta: { ui: { resourceUri: APP_URI } },
    }, async () => opened(source, drive.describe()));

    server.registerTool("car_get_readings", {
      title: "Read the car",
      description: `Read the state of the car, with up to the last ${KEPT_SECONDS} seconds of readings.`,
      inputSchema: z.object({ seconds: z.number().min(1).max(KEPT_SECONDS).default(10) }),
      ...readOnly,
    }, async ({ seconds }) => {
      const state = drive.describe();
      return done(seconds <= 10 ? state : `${state}\n\nThe last ${seconds} seconds:\n${drive.readings(seconds)}`);
    });

    server.registerTool("car_coach_driver", {
      title: "Tell the driver what to do",
      description: "Show the driver one short instruction, at once. It replaces the last one, so also use it to correct them or to end a test. With a target, the "
        + "driver sees a gauge, and the state says how long they have held it. Returns at once: watch the live state for the result. "
        + "Refused if it repeats the target that the driver holds at this moment. "
        + "Give one short sentence that can be read at a glance. In a real car, ask only for what is legal and safe on the road, and never insist.",
      inputSchema: z.object({ text: z.string().min(1).max(140), target: targetSchema.optional() }),
      ...changes,
    }, async ({ text, target }) => act(() => {
      const { id, t } = drive.coach(text, target);
      return done(`The driver sees instruction ${id} since second ${t}.`, { instruction: id, second: t });
    }));

    server.registerTool("car_give_diagnosis", {
      title: "Give the diagnosis",
      description: "Say what is wrong with the car, once you have seen it in the readings. You get one try for each car. "
        + `Causes: ${Object.entries(causes).map(([id, text]) => `${id} (${text})`).join("; ")}.`,
      inputSchema: z.object({
        cause: causeSchema,
        evidence: z.string().min(1).max(500).describe("The readings that show it, and the seconds they are from. The driver reads this."),
      }),
      ...changes,
    }, async ({ cause, evidence }) => act(() => {
      const { answer } = drive.diagnose(cause, evidence);
      return done(!answer ? "The driver sees your diagnosis. This is a real car, so only a repair can confirm it."
        : answer === cause ? "The driver sees your diagnosis. It is right." : `The driver sees your diagnosis. It is wrong. It was ${answer}: ${causes[answer]}.`);
    }));

    const htmlUrl = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);
    registerAppResource(server, "Live Car Diagnosis", APP_URI, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
      contents: [{ uri: APP_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(htmlUrl, "utf8") }],
    }));
    return server;
  }

  return { registry, drive, createServer, close: () => drive.close() };
}
