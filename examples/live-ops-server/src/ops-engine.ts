import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import os from "node:os";
import { createInterface } from "node:readline";
import type { RealtimeServerConnection, RealtimeSourceHandlers } from "@mcp-realtime/ext-realtime/server";
import systeminformation from "systeminformation";
import { jobScripts } from "./jobs.js";
import {
  opsCommandSchema,
  TELEMETRY_SOURCE,
  type OpsEvent,
  type OpsMessage,
  type OpsStatus,
  type ProcessPreset,
  type ProcessState,
  type TelemetryTick,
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
  owner: string;
  preset: ProcessPreset;
  finished: Promise<void>;
  stopping: boolean;
  escalation?: ReturnType<typeof setTimeout>;
}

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
  private processState: ProcessState | null = null;
  private readonly sampleTimer: ReturnType<typeof setInterval>;
  private readonly telemetryTimer: ReturnType<typeof setInterval>;

  constructor() {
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
    this.stopJob("SIGTERM");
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
    for (const connection of this.sessions.values()) {
      if (connection.sourceId === TELEMETRY_SOURCE && connection.bufferedAmount < 64 * 1024) {
        connection.sendApp(tick);
      }
    }
  }

  private broadcast(message: OpsMessage): void {
    for (const connection of this.sessions.values()) connection.sendApp(message);
  }

  private sync(connection: RealtimeServerConnection): void {
    connection.sendApp({ type: "ops:snapshot", status: this.status, process: this.processState } satisfies OpsMessage);
  }

  private audit(event: OpsEvent["event"], actor: OpsEvent["actor"], reason?: string): void {
    this.broadcast({ type: "ops:event", timestamp: Date.now(), event, actor, reason });
  }

  private reject(connection: RealtimeServerConnection, message: string): void {
    connection.sendApp({ type: "ops:error", message } satisfies OpsMessage);
  }

  private handleCommand(connection: RealtimeServerConnection, payload: unknown): void {
    if (!this.sessions.has(connection.connectionId)) return;
    const decoded = opsCommandSchema.safeParse(payload);
    if (!decoded.success) {
      this.reject(connection, "Unknown command or invalid fields.");
      return;
    }

    const command = decoded.data;
    switch (command.type) {
      case "ops:sync":
        this.sync(connection);
        break;
      case "ops:inject_fault":
        if (connection.sourceId !== TELEMETRY_SOURCE) {
          this.reject(connection, "Open ops-telemetry to inject a thermal spike.");
        } else if (this.status === "estop") {
          this.reject(connection, "Reset to nominal before injecting a thermal spike.");
        } else if (this.status !== "fault") {
          this.status = "fault";
          this.audit("inject_fault", command.actor);
        }
        break;
      case "ops:estop":
        if (this.status !== "estop") {
          this.status = "estop";
          this.audit("estop", command.actor, command.reason);
          if (this.stopJob("SIGINT")) this.audit("interrupt", command.actor, command.reason);
        }
        break;
      case "ops:reset":
        this.status = "nominal";
        this.tempC = 47;
        this.audit("reset", command.actor);
        break;
      case "process:start":
        if (this.status === "estop") {
          this.reject(connection, "Reset to nominal before starting a job.");
        } else if (this.job) {
          this.reject(connection, "A job is already running.");
        } else {
          this.startJob(connection, command.preset);
        }
        break;
      case "process:input": {
        const stdin = this.job?.child.stdin;
        if (!stdin?.writable || this.job?.stopping) {
          this.reject(connection, "No running job is accepting input.");
        } else if (stdin.writableLength >= 64 * 1024) {
          this.reject(connection, "Job input is busy. Try again shortly.");
        } else {
          stdin.write(command.text.endsWith("\n") ? command.text : `${command.text}\n`);
        }
        break;
      }
      case "process:interrupt":
        if (this.stopJob("SIGINT")) this.audit("interrupt", command.actor, command.reason);
        else this.reject(connection, "No running job to interrupt.");
        break;
    }
  }

  private startJob(connection: RealtimeServerConnection, preset: ProcessPreset): void {
    const child = spawn(process.execPath, ["-e", jobScripts[preset]], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const output = (stream: "stdout" | "stderr", line: string) => {
      this.broadcast({ type: "process:output", preset, stream, line, timestamp: Date.now() });
    };
    const job: RunningJob = {
      child,
      owner: connection.connectionId,
      preset,
      stopping: false,
      finished: new Promise<void>((resolve) => {
        child.once("close", (exitCode, signal) => {
          clearTimeout(job.escalation);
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
      if (!job.stopping) this.reject(connection, `Job input failed: ${error.message}`);
    });
    for (const stream of ["stdout", "stderr"] as const) {
      createInterface({ input: child[stream], crlfDelay: Infinity }).on("line", (line) => output(stream, line));
    }
  }

  private setProcessState(
    job: RunningJob,
    state: ProcessState["state"],
    result?: Pick<ProcessState, "exitCode" | "signal">,
  ): void {
    this.processState = {
      type: "process:state",
      state,
      preset: job.preset,
      pid: job.child.pid,
      timestamp: Date.now(),
      ...result,
    };
    this.broadcast(this.processState);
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
