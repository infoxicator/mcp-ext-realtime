import type { McpServer } from "@modelcontextprotocol/server";
import type { WebSocket } from "ws";
import type { RealtimeSource } from "@mcp-realtime/ext-realtime/protocol";
import type { OnPeer } from "../realtime-libwebrtc.js";
import type { Condition } from "./shape.js";

export interface Job {
  task: string;
  /** One option. Only one runs on a link at a time, so options never compete for bandwidth. */
  arm: string;
  condition: Condition;
  seed: number;
  /** On the shared clock: when the network changes, when media starts and when it ends. */
  shapeAt: number;
  startAt: number;
  endAt: number;
}

/** The server's half of a task. A new one is made for each job. */
export interface ServerTask {
  source?: { source: RealtimeSource; onPeer: OnPeer };
  onSocket?: (socket: WebSocket) => void;
  /** Anything measured on the server. Called after the end. */
  finish: () => unknown;
}
/** The host's half. `Row` is what gets saved. */
export type HostTask = (job: Job, url: string) => Promise<Record<string, unknown>>;

/** A task's tools are registered once, and act on whichever job is running. */
export interface TaskDefinition {
  arms: string[];
  /** Options for checking the test itself. They run only when named with `--arm`. */
  extraArms?: string[];
  /** Media time, in seconds. */
  seconds: number;
  register: (server: McpServer) => void;
  serve: (job: Job) => ServerTask;
  host: HostTask;
}
