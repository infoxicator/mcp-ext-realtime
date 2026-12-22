import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import os from "node:os";
import { createInterface } from "node:readline";
import { displayName, quote, RecentChanges, type Actor } from "@mcp-realtime/demo-state";
import type { RealtimeServerConnection, RealtimeSourceHandlers } from "@mcp-realtime/ext-realtime/server";
import systeminformation from "systeminformation";
import { jobScripts } from "./jobs.js";
import {
  opsCommandSchema,
  REACTOR_STATE_URI,
  TELEMETRY_SOURCE,
  TEMPERATURE_THRESHOLD,
  type OpsEvent,
  type OpsMessage,
  type OpsStatus,
  type ProcessPreset,
  type ProcessState,
  type TelemetryTick,
  type ThresholdCrossing,
} from "./ops-protocol.js";

const totalMemory = os.totalmem();

export function getSystemInfo() {
  const cpus = os.cpus();
  return {
    hostname: os.hostname(),
    platform: os.platform(),
    architecture: os.arch(),
    cpuModel: cpus[0]?.model.trim() ?? "Unknown",
    cpuCores: cpus.length,
    totalMemoryBytes: totalMemory,
  };
}

function readCpuTimes() {
  let total = 0;
  let idle = 0;
  for (const { times } of os.cpus()) {
    total += times.user + times.nice + times.sys + times.idle + times.irq;
    idle += times.idle;
  }
  return { total, idle };
}

interface RunningJob {
  child: ChildProcessWithoutNullStreams;
  id: number;
  /** The connection it ends with. A job started with a tool has none, and ends by itself or after a while. */
  owner?: string;
  preset: ProcessPreset;
  finished: Promise<void>;
  stopping: boolean;
  escalation?: ReturnType<typeof setTimeout>;
  deadline?: ReturnType<typeof setTimeout>;
}

/** What a change concerns, so that only its state is described again. */
export type OpsTopic = "reactor" | "job";

const MAX_TOOL_JOB_MS = 10 * 60_000;
const statusText: Record<OpsStatus, string> = {
  nominal: "nominal", fault: "thermal fault, heating up", estop: "emergency stop, cooling down",
};

export class OpsEngine {
  private readonly sessions = new Map<string, RealtimeServerConnection>();
  private status: OpsStatus = "nominal";
  private seq = 0;
  private tempC = 47;
  private cpuTimes = { total: 0, idle: 0 };
  private cpuPercent = 0;
  private memPercent = 100 * (1 - os.freemem() / totalMemory);
  private samplingMemory = false;
  private readonly startedAt = performance.now();
  private lastTickAt = this.startedAt;
  private job: RunningJob | null = null;
  private jobCount = 0;
  private processState: ProcessState | null = null;
  private readonly sampleTimer: ReturnType<typeof setInterval>;
  private readonly telemetryTimer: ReturnType<typeof setInterval>;

  /** Counts the status changes. */
  private revision = 0;
  /** What the description says. It follows the temperature in steps, so that normal drift does not change it. */
  private shownTempC = 50;
  private crossing: ThresholdCrossing | undefined;
  private latest: TelemetryTick | undefined;
  private jobOutput: string[] = [];
  private jobStarter: Actor | undefined;
  private readonly reactorChanges: RecentChanges;
  private readonly jobChanges: RecentChanges;

  constructor(
    /** Runs after each change to what `describeReactor` or `describeJob` says. */
    private readonly onChange: (topic: OpsTopic) => void = () => {},
    private readonly onCrossing: (crossing: ThresholdCrossing) => void = () => {},
  ) {
    this.reactorChanges = new RecentChanges(() => onChange("reactor"));
    this.jobChanges = new RecentChanges(() => onChange("job"));
    this.sampleHost();
    this.sampleTimer = setInterval(() => this.sampleHost(), 1_000).unref();
    this.telemetryTimer = setInterval(() => this.tick(), 50).unref();
  }

  readonly handlers: RealtimeSourceHandlers = {
    onConnect: (connection) => {
      this.sessions.set(connection.connectionId, connection);
      this.sync(connection);
    },
    onApp: (connection, payload) => this.handleCommand(connection, payload),
    onClose: async ({ connectionId }) => {
      this.sessions.delete(connectionId);
      if (this.job?.owner === connectionId) {
        const { finished } = this.job;
        this.stopJob("SIGTERM");
        await finished;
      }
    },
  };

  close(): void {
    clearInterval(this.sampleTimer);
    clearInterval(this.telemetryTimer);
    this.reactorChanges.close();
    this.jobChanges.close();
    this.stopJob("SIGTERM");
  }

  /** The reactor in words. The exact numbers, which change 20 times a second, come from `telemetry`. */
  describeReactor(): string {
    const above = this.crossing?.direction === "above";
    return [
      `Reactor, revision ${this.revision}: ${statusText[this.status]}.`,
      `Temperature: about ${this.shownTempC} °C, ${above ? "ABOVE" : "below"} the ${TEMPERATURE_THRESHOLD} °C threshold.`,
      ...(this.crossing ? [`It last went ${this.crossing.direction} the threshold at ${this.crossing.at.slice(11, 19)} UTC.`] : []),
      "",
      this.reactorChanges.describe(),
    ].join("\n");
  }

  describeJob(): string {
    const { processState: state, jobStarter: starter } = this;
    if (!state || !starter) return `No job has run.\n\n${this.jobChanges.describe()}`;
    const how = state.state === "running" ? "running"
      : `${state.state === "interrupted" ? "interrupted" : "ended"}, ${state.signal ? `signal ${state.signal}` : `exit code ${state.exitCode}`}`;
    return [
      `Job ${state.jobId}, ${state.preset}: ${how}. Started by ${displayName(starter.caller)} (${starter.via}).`,
      "Its last output:", ...this.jobOutput.map((line) => `  | ${line}`),
      "",
      this.jobChanges.describe(),
    ].join("\n");
  }

  telemetry() {
    return { ...this.latest, revision: this.revision, thresholdC: TEMPERATURE_THRESHOLD };
  }

  get jobState(): ProcessState | null {
    return this.processState;
  }

  injectFault(actor: Actor): void {
    if (this.status === "estop") throw new Error("The reactor is stopped. Reset it before injecting a thermal spike.");
    if (this.status === "fault") throw new Error("The reactor already has a thermal fault.");
    this.setStatus("fault");
    this.audit("inject_fault", actor);
    this.reactorChanges.add(actor, "injected a thermal spike");
    this.onChange("reactor");
  }

  /** Also interrupts the running job. Returns whether there was one. */
  estop(actor: Actor, reason?: string): boolean {
    if (this.status === "estop") throw new Error("The reactor is already stopped.");
    this.setStatus("estop");
    this.audit("estop", actor, reason);
    this.reactorChanges.add(actor, `stopped the reactor${reason ? `: ${quote(reason, 200)}` : ""}`);
    const interrupted = this.stopJob("SIGINT");
    if (interrupted) {
      this.audit("interrupt", actor, reason);
      this.jobChanges.add(actor, "interrupted the job with an emergency stop");
    }
    this.onChange("reactor");
    return interrupted;
  }

  /** A tool passes the revision it saw, so that it cannot undo a stop it does not know about. */
  reset(actor: Actor, revision?: number): void {
    if (revision !== undefined && revision !== this.revision) {
      throw new Error(`You saw revision ${revision}, but the reactor is at revision ${this.revision}: ${statusText[this.status]}. Read its state and decide again.`);
    }
    if (this.status === "nominal") throw new Error("The reactor is already nominal.");
    this.setStatus("nominal");
    this.tempC = 47;
    this.audit("reset", actor);
    this.reactorChanges.add(actor, "reset the reactor to nominal");
    this.onChange("reactor");
  }

  startJob(actor: Actor, preset: ProcessPreset, owner?: string): Promise<void> {
    if (this.status === "estop") throw new Error("The reactor is stopped. Reset it before starting a job.");
    if (this.job) throw new Error(`Job ${this.job.id}, ${this.job.preset}, is already running.`);
    this.jobChanges.add(actor, `started ${preset}`);
    this.jobStarter = actor;
    return this.launch(preset, owner);
  }

  sendJobInput(actor: Actor, text: string, jobId?: number): void {
    const stdin = this.requireJob(jobId).child.stdin;
    if (!stdin.writable) throw new Error("The job no longer accepts input.");
    if (stdin.writableLength >= 64 * 1024) throw new Error("Job input is busy. Try again shortly.");
    stdin.write(text.endsWith("\n") ? text : `${text}\n`);
    this.jobChanges.add(actor, `sent ${quote(text.trimEnd())} to the job`);
    this.onChange("job");
  }

  /** Resolves when the job has ended. */
  async interruptJob(actor: Actor, reason?: string, jobId?: number): Promise<void> {
    const job = this.requireJob(jobId);
    this.stopJob("SIGINT");
    this.audit("interrupt", actor, reason);
    this.jobChanges.add(actor, `interrupted the job${reason ? `: ${quote(reason, 200)}` : ""}`);
    this.onChange("job");
    await job.finished;
  }

  private requireJob(jobId?: number): RunningJob {
    const { job } = this;
    if (jobId !== undefined && job && job.id !== jobId) throw new Error(`Job ${jobId} is over. Job ${job.id}, ${job.preset}, is running now.`);
    if (!job || job.stopping) throw new Error("No job is running.");
    return job;
  }

  private setStatus(status: OpsStatus): void {
    this.status = status;
    this.revision += 1;
  }

  private sampleHost(): void {
    const cpu = readCpuTimes();
    const total = cpu.total - this.cpuTimes.total;
    if (total > 0) {
      const idle = cpu.idle - this.cpuTimes.idle;
      this.cpuPercent = Math.max(0, Math.min(100, 100 * (1 - idle / total)));
    }
    this.cpuTimes = cpu;
    if (this.samplingMemory) return;
    this.samplingMemory = true;
    void systeminformation.mem().then(({ active, total }) => {
      if (total > 0) this.memPercent = Math.max(0, Math.min(100, 100 * active / total));
    }, () => {
      this.memPercent = 100 * (1 - os.freemem() / totalMemory);
    }).finally(() => {
      this.samplingMemory = false;
    });
  }

  private tick(): void {
    const now = performance.now();
    const elapsedSeconds = (now - this.lastTickAt) / 1_000;
    const phase = (now - this.startedAt) / 1_000;
    this.lastTickAt = now;

    const fault = this.status === "fault";
    const stopped = this.status === "estop";
    const wave = Math.sin(phase * 1.2);
    const targetTemp = fault ? 105 : stopped ? 28 : 47 + 4 * wave;
    const response = fault ? 1.4 : stopped ? 2.3 : 0.9;
    this.tempC += (targetTemp - this.tempC) * (1 - Math.exp(-elapsedSeconds * response));

    const tick: TelemetryTick = {
      type: "telemetry:tick",
      seq: ++this.seq,
      timestamp: Date.now(),
      tempC: Math.round(this.tempC * 10) / 10,
      rpm: stopped ? 0 : Math.round((fault ? 5_200 : 2_400) + wave * 260),
      loadPercent: stopped ? 0 : Math.round((fault ? 91 : 47) + wave * 7),
      cpuPercent: Math.round(this.cpuPercent * 10) / 10,
      memPercent: Math.round(this.memPercent * 10) / 10,
      status: this.status,
      fault,
    };
    this.latest = tick;
    this.watchTemperature(tick);
    for (const connection of this.sessions.values()) {
      if (connection.sourceId === TELEMETRY_SOURCE && connection.bufferedAmount < 64 * 1024) {
        connection.sendApp(tick);
      }
    }
  }

  private watchTemperature({ tempC, status, timestamp }: TelemetryTick): void {
    const direction = tempC >= TEMPERATURE_THRESHOLD ? "above" : "below";
    const crossed = direction !== (this.crossing?.direction ?? "below");
    const moved = Math.abs(tempC - this.shownTempC) >= 8;
    if (!crossed && !moved) return;
    this.shownTempC = Math.round(tempC / 10) * 10;
    if (crossed) {
      this.crossing = {
        direction, tempC, thresholdC: TEMPERATURE_THRESHOLD, status, at: new Date(timestamp).toISOString(), stateResource: REACTOR_STATE_URI,
      };
      this.onCrossing(this.crossing);
    }
    this.onChange("reactor");
  }

  private broadcast(message: OpsMessage): void {
    for (const connection of this.sessions.values()) connection.sendApp(message);
  }

  private sync(connection: RealtimeServerConnection): void {
    connection.sendApp({ type: "ops:snapshot", status: this.status, process: this.processState } satisfies OpsMessage);
  }

  private audit(event: OpsEvent["event"], { caller, via }: Actor, reason?: string): void {
    this.broadcast({ type: "ops:event", timestamp: Date.now(), event, actor: { name: displayName(caller), via }, reason });
  }

  private reject(connection: RealtimeServerConnection, message: string): void {
    connection.sendApp({ type: "ops:error", message } satisfies OpsMessage);
  }

  private async handleCommand(connection: RealtimeServerConnection, payload: unknown): Promise<void> {
    if (!this.sessions.has(connection.connectionId)) return;
    const decoded = opsCommandSchema.safeParse(payload);
    if (!decoded.success) {
      this.reject(connection, "Unknown command or invalid fields.");
      return;
    }
    const command = decoded.data;
    const actor: Actor = { caller: connection.caller, via: "live view" };
    try {
      switch (command.type) {
        case "ops:sync": this.sync(connection); break;
        case "ops:inject_fault": this.injectFault(actor); break;
        case "ops:estop": this.estop(actor, command.reason); break;
        case "ops:reset": this.reset(actor); break;
        case "process:start": await this.startJob(actor, command.preset, connection.connectionId); break;
        case "process:input": this.sendJobInput(actor, command.text); break;
        case "process:interrupt": await this.interruptJob(actor, command.reason); break;
      }
    } catch (error) {
      this.reject(connection, error instanceof Error ? error.message : String(error));
    }
  }

  private async launch(preset: ProcessPreset, owner?: string): Promise<void> {
    this.jobOutput = [];
    const child = spawn(process.execPath, ["-e", jobScripts[preset]], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const output = (stream: "stdout" | "stderr", line: string) => {
      this.broadcast({ type: "process:output", preset, stream, line, timestamp: Date.now() });
      this.jobOutput = [...this.jobOutput.slice(-11), `${stream === "stderr" ? "[stderr] " : ""}${line.slice(0, 300)}`];
      this.onChange("job");
    };
    const job: RunningJob = {
      id: ++this.jobCount,
      child,
      owner,
      preset,
      stopping: false,
      finished: new Promise<void>((resolve) => {
        child.once("close", (exitCode, signal) => {
          clearTimeout(job.escalation);
          clearTimeout(job.deadline);
          this.job = null;
          this.setProcessState(job, job.stopping ? "interrupted" : "exited", { exitCode, signal });
          resolve();
        });
      }),
    };
    this.job = job;
    if (child.pid !== undefined) this.setProcessState(job, "running");
    child.on("error", (error) => output("stderr", error.message));
    child.stdin.on("error", (error) => {
      if (!job.stopping) output("stderr", `Job input failed: ${error.message}`);
    });
    for (const stream of ["stdout", "stderr"] as const) {
      createInterface({ input: child[stream], crlfDelay: Infinity }).on("line", (line) => output(stream, line));
    }
    if (!owner) job.deadline = setTimeout(() => this.stopJob("SIGTERM"), MAX_TOOL_JOB_MS).unref();
    // A job that cannot start closes without ever spawning.
    await Promise.race([new Promise((resolve) => child.once("spawn", resolve)), job.finished]);
  }

  private setProcessState(
    job: RunningJob,
    state: ProcessState["state"],
    result?: Pick<ProcessState, "exitCode" | "signal">,
  ): void {
    this.processState = {
      type: "process:state",
      state,
      jobId: job.id,
      preset: job.preset,
      pid: job.child.pid,
      timestamp: Date.now(),
      ...result,
    };
    this.broadcast(this.processState);
    this.onChange("job");
  }

  private stopJob(signal: "SIGINT" | "SIGTERM"): boolean {
    const job = this.job;
    if (!job || job.stopping || job.child.exitCode !== null || job.child.signalCode !== null) return false;
    job.stopping = true;
    job.child.kill(signal);
    job.escalation = setTimeout(() => {
      job.child.kill("SIGTERM");
      job.escalation = setTimeout(() => job.child.kill("SIGKILL"), 400).unref();
    }, 400).unref();
    return true;
  }
}
