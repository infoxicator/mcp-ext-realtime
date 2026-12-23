/** The machine's maintenance log, and a place to report an incident. Reporting is simulated: it changes a list in memory and controls nothing. */
import { RealtimeRegistry } from "@mcp-realtime/ext-realtime/server";
import { McpServer, type AuthInfo, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { iso } from "../timed.js";
import type { MaintenanceConfig } from "../world.js";
import { parseTime, runServer, ServerClock, type Built } from "./kit.js";

/** Evidence older than this says too little about the machine now. */
const EVIDENCE_LASTS_MS = 60_000;
const CATEGORIES = ["bearing", "drive", "inspection"] as const;
const GUIDE = [
  "Planned work on the press in progress: report nothing, whatever it does.",
  "No new sound, and no vibration: report nothing. The warning lamp tests itself.",
  "Vibration without a light and without a new sound: report nothing. It is passing traffic.",
  "Vibration first, then a light, with knocking: bearing.",
  "A light first, then vibration, with a lower tone: drive.",
  "Anything else, also when the order cannot be known or a source is missing: inspection.",
];
interface Incident { id: string; category: string; reason: string; reportedBy: string; at: string; withdrawn?: true }

async function build(config: MaintenanceConfig): Promise<Built> {
  const clock = new ServerClock(config.clock);
  const registry = new RealtimeRegistry({ identifyCaller: (auth) => String(auth?.extra?.account) });
  const log = [
    { date: "2026-10-02", note: "Drive belt replaced." },
    { date: "2026-11-18", note: "Main bearing greased. Slight play measured, within limits. Watch for knocking." },
  ];
  let revision = 7;
  let plannedWork = false;
  /** Each caller has its own list, so that callers cannot act on each other's incidents. */
  const incidents = new Map<string, Incident[]>();
  const text = (value: unknown, isError = false): CallToolResult => ({ isError, content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] });
  const record = () => ({ asOf: iso(clock.now()), revision, plannedWorkInProgress: plannedWork, log, guide: GUIDE });

  function createServer() {
    const server = new McpServer({ name: "press-maintenance", version: "0.1.0" });
    const listOf = (ctx: { http?: { authInfo?: AuthInfo } }) => {
      const caller = registry.callerId(ctx.http?.authInfo);
      if (!incidents.has(caller)) incidents.set(caller, []);
      return { caller, list: incidents.get(caller)! };
    };
    server.registerTool("maintenance_log", {
      title: "Maintenance log of the press", annotations: { readOnlyHint: true }, inputSchema: z.object({}),
      description: "The maintenance history of the press, work in progress, and the guide for what to report. `revision` changes with every entry.",
    }, async () => text(record()));
    server.registerTool("report_incident", {
      title: "Report an incident",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      description: "Report an incident with the press for a technician. It does not stop or change the machine. Pass the `revision` of the maintenance log that you decided with: "
        + "if the log has changed since, nothing is reported and you get the new log.",
      inputSchema: z.object({
        category: z.enum(CATEGORIES), reason: z.string().min(1).max(500), revision: z.number().int(),
        observedAt: z.string().describe("ISO 8601 time of the newest thing you saw or heard that this is based on"),
      }),
    }, async ({ category, reason, revision: basis, observedAt }, ctx) => {
      const { caller, list } = listOf(ctx);
      if (basis !== revision) return text({ reported: false, why: `The log is at revision ${revision}, not ${basis}. Decide again with it.`, ...record() }, true);
      const age = clock.now() - parseTime(observedAt)!;
      if (age > EVIDENCE_LASTS_MS || age < -5000) return text({ reported: false, why: `What you saw is ${Math.round(age / 1000)} seconds old. Look again.` }, true);
      const open = list.find((incident) => !incident.withdrawn);
      if (open) return text({ reported: false, why: "You already have an open incident for this press.", incident: open }, true);
      const incident = { id: `INC-${list.length + 1}`, category, reason, reportedBy: caller, at: iso(clock.now()) };
      list.push(incident);
      return text({ reported: true, incident });
    });
    server.registerTool("list_incidents", {
      title: "Your incidents", annotations: { readOnlyHint: true }, inputSchema: z.object({}), description: "The incidents you reported for the press.",
    }, async (_args, ctx) => text({ incidents: listOf(ctx).list }));
    server.registerTool("withdraw_incident", {
      title: "Withdraw an incident", annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      description: "Withdraw an incident that you reported by mistake. It stays in the list as withdrawn.", inputSchema: z.object({ id: z.string() }),
    }, async ({ id }, ctx) => {
      const incident = listOf(ctx).list.find((item) => item.id === id);
      if (!incident) return text(`You have no incident ${id}.`, true);
      incident.withdrawn = true;
      return text({ withdrawn: true, incident });
    });
    return server;
  }

  return {
    name: "press-maintenance", registry, createServer,
    // A demo account system: the token is the account name. A real server would verify it.
    authenticate(req) {
      const token = req.get("authorization")?.replace(/^Bearer /, "") || "anonymous";
      return { token, clientId: token, scopes: [], extra: { account: token } };
    },
    begin(startAt) {
      if (config.workStartsAt === undefined) return;
      setTimeout(() => {
        plannedWork = true;
        revision += 1;
        log.push({ date: iso(clock.now()).slice(0, 10), note: "Technician started planned work: hammering on the frame and testing the lamp." });
      }, startAt + config.workStartsAt - Date.now());
    },
  };
}

runServer(build);
