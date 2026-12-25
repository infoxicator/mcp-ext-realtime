import { readFile } from "node:fs/promises";
import { act, done, opened, type Actor } from "@mcp-realtime/demo-state";
import { withRealtimeReference } from "@mcp-realtime/ext-realtime/protocol";
import { RealtimeRegistry } from "@mcp-realtime/ext-realtime/server";
import { TERMINAL } from "@mcp-realtime/terminal-profile";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import { z } from "zod";
import { getSystemInfo, OpsEngine } from "./src/ops-engine.js";
import {
  APP_URI, JOB_STATE_URI, JOB_STATE_URI_ALIAS, presetSchema, PROCESS_SOURCE, PROCESS_SOURCE_ALIAS, REACTOR_STATE_URI,
  reasonSchema, TELEMETRY_SOURCE, TEMPERATURE_THRESHOLD, THRESHOLD_EVENT, thresholdCrossingSchema,
} from "./src/ops-protocol.js";
import { PTY_SOURCE, PTY_STATE_URI, ptyInputSchema, ptyPresetSchema, ptySignalSchema } from "./src/pty-protocol.js";
import { PtySessionManager } from "./src/pty-session.js";

export const SERVER_NAME = "live-ops-server";

const terminalSource = {
  id: PTY_SOURCE,
  title: "Live Interactive Terminal (PTY)",
  description: "The caller's own terminal: its screen, the program in it and who used it.",
  stateResource: PTY_STATE_URI,
};
const reactorSource = {
  id: TELEMETRY_SOURCE,
  title: "Live Ops Telemetry",
  description: "A simulated reactor: its status, whether it is too hot and who changed it. The App also gets 20 Hz telemetry.",
  stateResource: REACTOR_STATE_URI,
};
const jobSource = {
  id: PROCESS_SOURCE,
  title: "Live Ops Processes",
  description: "The allowlisted job that everyone shares: whether it runs, its last output and who controlled it.",
  stateResource: JOB_STATE_URI,
};
const live = { profiles: ["websocket" as const], data: ["observations" as const, "app" as const] };

export function createOpsServer() {
  const registry = new RealtimeRegistry();
  const events = new EventsExtension({ defaultNextPollMs: 1_000 });
  const crossed = events.registerEvent(THRESHOLD_EVENT, {
    emitOnly: true,
    description: `The reactor's temperature went above or below ${TEMPERATURE_THRESHOLD} °C.`,
    payloadSchema: thresholdCrossingSchema,
  });
  const terminals = new PtySessionManager(() => registry.stateChanged(PTY_SOURCE));
  const engine = new OpsEngine(
    (topic) => (topic === "reactor" ? [TELEMETRY_SOURCE] : [PROCESS_SOURCE, PROCESS_SOURCE_ALIAS]).forEach((id) => registry.stateChanged(id)),
    (crossing) => void crossed.emit({ data: crossing }),
  );

  registry.registerSource({ ...terminalSource, ...live, interactions: [TERMINAL] }, terminals.handlers);
  registry.registerSource({ ...reactorSource, ...live }, {
    ...engine.handlers, describeState: () => [{ type: "text", text: engine.describeReactor() }],
  });
  for (const alias of [{}, { id: PROCESS_SOURCE_ALIAS, title: "Live Ops Processes (old ID)", stateResource: JOB_STATE_URI_ALIAS }]) {
    registry.registerSource({ ...jobSource, ...alias, ...live }, {
      ...engine.handlers, describeState: () => [{ type: "text", text: engine.describeJob() }],
    });
  }

  const actorOf = (authInfo: AuthInfo | undefined): Actor => ({ caller: registry.callerId(authInfo), via: "tool" });

  function createServer(): McpServer {
    const server = new McpServer(
      { name: SERVER_NAME, version: "0.1.0" },
      { extensions: [registry.createServerExtension(), events] },
    );
    const readOnly = { annotations: { readOnlyHint: true } };
    const changes = { annotations: { destructiveHint: false } };
    const destroys = { annotations: { destructiveHint: true } };

    registerAppTool(server, "open_ops_console", {
      title: "Open Live Ops Console",
      description: "Open the terminal, the reactor or the job, and read its state.",
      inputSchema: z.object({ view: z.enum(["terminal", "reactor", "job"]).default("terminal") }),
      ...readOnly,
      _meta: { ui: { resourceUri: APP_URI } },
    }, async ({ view }, { http }) => {
      if (view === "reactor") return opened(reactorSource, engine.describeReactor());
      if (view === "job") return opened(jobSource, engine.describeJob());
      return opened(terminalSource, terminals.describe(registry.callerId(http?.authInfo)));
    });

    server.registerTool("get_system_info", {
      title: "Get System Info",
      description: "Read the host name, platform, CPU model, logical core count, and installed memory.",
      inputSchema: z.object({}),
      ...readOnly,
    }, async () => {
      const system = getSystemInfo();
      return done(JSON.stringify(system), system);
    });

    const terminalOf = (authInfo: AuthInfo | undefined) => {
      const actor = actorOf(authInfo);
      return { actor, terminal: terminals.of(actor.caller) };
    };
    const runId = z.number().int().positive().describe("The run you last saw. Refused if another program has been started since.");
    async function screen(terminal: ReturnType<typeof terminals.of>, first = "") {
      const now = await terminal.read();
      const status = now.running ? "running" : now.runId ? `ended with exit code ${now.exitCode}` : "not started";
      return done(`${first}Run ${now.runId}, ${now.preset}, ${status}. The screen now:\n${now.screen}`, now);
    }

    server.registerTool("pty_start", {
      title: "Start a program in the terminal",
      description: "Start a shell or a demo program in your terminal, and read its screen. Refused while one is running.",
      inputSchema: z.object({ preset: ptyPresetSchema }),
      ...changes,
    }, async ({ preset }, { http }) => act(async () => {
      const { actor, terminal } = terminalOf(http?.authInfo);
      await terminal.start(actor, preset);
      await terminal.settle(1_500);
      return withRealtimeReference({ _meta: {}, ...await screen(terminal, "Started. ") }, { sourceId: PTY_SOURCE });
    }));

    server.registerTool("pty_get_screen", {
      title: "Read Live Terminal",
      description: "Read what is on your terminal's screen as plain text, with recent scrollback and the program's state.",
      inputSchema: z.object({}),
      ...readOnly,
    }, async (_input, { http }) => act(() => screen(terminalOf(http?.authInfo).terminal)));

    server.registerTool("pty_send_input", {
      title: "Type in Live Terminal",
      description: "Type in your terminal and read the screen after it. Include a carriage return to press Enter.",
      inputSchema: z.object({
        runId, data: ptyInputSchema,
        expect: z.string().min(1).max(500).optional()
          .describe("Text you expect on the line with the cursor, such as the question you answer. Refused if it is not there."),
      }),
      ...destroys,
    }, async ({ runId, data, expect }, { http }) => act(async () => {
      const { actor, terminal } = terminalOf(http?.authInfo);
      await terminal.flush();
      terminal.requireRun(runId);
      if (expect) terminal.requireText(expect);
      terminal.input(actor, Buffer.from(data));
      await terminal.settle();
      return screen(terminal, "Typed. ");
    }));

    server.registerTool("pty_send_signal", {
      title: "Send Live Terminal Signal",
      description: "Send SIGINT (Ctrl-C), SIGTERM or end of input to the program in front in your terminal, and read the screen after it.",
      inputSchema: z.object({ runId, signal: ptySignalSchema }),
      ...destroys,
    }, async ({ runId, signal }, { http }) => act(async () => {
      const { actor, terminal } = terminalOf(http?.authInfo);
      terminal.requireRun(runId);
      terminal.signal(actor, signal);
      await terminal.settle();
      return screen(terminal, `Sent ${signal}. `);
    }));

    server.registerTool("pty_stop", {
      title: "End the terminal's program",
      description: "End the program in your terminal, everything it started, and its working folder.",
      inputSchema: z.object({ runId }),
      ...destroys,
    }, async ({ runId }, { http }) => act(async () => {
      const { actor, terminal } = terminalOf(http?.authInfo);
      terminal.requireRun(runId);
      await terminal.stop(actor);
      return screen(terminal);
    }));

    server.registerTool("ops_get_telemetry", {
      title: "Read the reactor",
      description: "Read the reactor's status, and its exact temperature, speed and load with this computer's CPU and memory.",
      inputSchema: z.object({}),
      ...readOnly,
    }, async () => {
      const telemetry = engine.telemetry();
      return done(`${engine.describeReactor()}\n\nExact values: ${JSON.stringify(telemetry)}`, telemetry);
    });

    const reactor = () => done(`Done. ${engine.describeReactor()}`, engine.telemetry());
    server.registerTool("ops_inject_fault", {
      title: "Inject a thermal spike",
      description: `Make the simulated reactor heat up past ${TEMPERATURE_THRESHOLD} °C.`,
      inputSchema: z.object({}),
      ...changes,
    }, async (_input, { http }) => act(() => {
      engine.injectFault(actorOf(http?.authInfo));
      return reactor();
    }));

    server.registerTool("ops_estop", {
      title: "Stop the reactor",
      description: "Stop the reactor at once and interrupt the running job.",
      inputSchema: z.object({ reason: reasonSchema }),
      ...destroys,
    }, async ({ reason }, { http }) => act(() => {
      const interrupted = engine.estop(actorOf(http?.authInfo), reason);
      return done(`Stopped${interrupted ? ", and interrupted the job" : ""}. ${engine.describeReactor()}`, engine.telemetry());
    }));

    server.registerTool("ops_reset", {
      title: "Reset the reactor",
      description: "Bring the reactor back to nominal after a fault or an emergency stop.",
      inputSchema: z.object({
        revision: z.number().int().nonnegative().describe("The reactor revision you last saw. Refused if its status changed after it."),
      }),
      ...changes,
    }, async ({ revision }, { http }) => act(() => {
      engine.reset(actorOf(http?.authInfo), revision);
      return reactor();
    }));

    const job = () => done(engine.describeJob(), { job: engine.jobState });
    const jobId = z.number().int().positive().describe("The job you last saw. Refused if another one is running.");
    server.registerTool("job_get_state", {
      title: "Read the job",
      description: "Read whether a job is running, its last output and who controlled it.",
      inputSchema: z.object({}),
      ...readOnly,
    }, async () => job());

    server.registerTool("job_start", {
      title: "Start a job",
      description: "Start an allowlisted job that everyone shares. One runs at a time. It ends by itself, or after ten minutes.",
      inputSchema: z.object({ preset: presetSchema }),
      ...changes,
    }, async ({ preset }, { http }) => act(async () => {
      await engine.startJob(actorOf(http?.authInfo), preset);
      return job();
    }));

    server.registerTool("job_send_input", {
      title: "Send input to the job",
      description: "Write a line to the running job.",
      inputSchema: z.object({ jobId, text: z.string().min(1).max(4_096) }),
      ...changes,
    }, async ({ jobId, text }, { http }) => act(() => {
      engine.sendJobInput(actorOf(http?.authInfo), text, jobId);
      return done(`Written to job ${jobId}. Its output shows what it did with it.`);
    }));

    server.registerTool("job_interrupt", {
      title: "Interrupt the job",
      description: "Interrupt the running job, and wait until it has ended.",
      inputSchema: z.object({ jobId, reason: reasonSchema.optional() }),
      ...destroys,
    }, async ({ jobId, reason }, { http }) => act(async () => {
      await engine.interruptJob(actorOf(http?.authInfo), reason, jobId);
      return job();
    }));

    const htmlUrl = new URL(import.meta.url.endsWith(".ts") ? "./dist/mcp-app.html" : "./mcp-app.html", import.meta.url);
    registerAppResource(server, "Live Ops Console", APP_URI, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
      contents: [{ uri: APP_URI, mimeType: RESOURCE_MIME_TYPE, text: await readFile(htmlUrl, "utf8") }],
    }));
    return server;
  }

  /** Ends the terminals and the job. */
  async function close() {
    engine.close();
    await terminals.close();
  }

  return { registry, engine, terminals, createServer, close };
}
