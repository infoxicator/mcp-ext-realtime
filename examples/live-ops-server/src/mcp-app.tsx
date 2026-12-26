import { memo, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { useApp } from "@modelcontextprotocol/ext-apps/react";
import { useRealtimeApp } from "@mcp-realtime/ext-realtime/react";
import {
  Activity, ArrowRight, CircleStop, Cpu, FlaskConical, HardDrive, ListChecks,
  Play, Radio, RotateCcw, ShieldCheck, Terminal as TerminalIcon, Thermometer, Zap,
} from "lucide-react";
import {
  PROCESS_SOURCE, PROCESS_SOURCE_ALIAS, TELEMETRY_SOURCE, TEMPERATURE_THRESHOLD,
  type OpsCommand, type OpsEvent, type OpsMessage, type OpsStatus,
  type ProcessOutput, type ProcessState, type TelemetryTick,
} from "./ops-protocol.js";
import { Reactor } from "./reactor.js";
import { LiveTerminal } from "./live-terminal.js";
import type { TerminalLink } from "@mcp-realtime/terminal-profile";
import { PTY_SOURCE } from "./pty-protocol.js";
import "./styles.css";

const HISTORY_LENGTH = 121;
const statusLabels: Record<OpsStatus, string> = {
  nominal: "Nominal",
  fault: "Thermal fault",
  estop: "Emergency stop",
};
const auditLabels: Record<OpsEvent["event"], string> = {
  inject_fault: "Injected thermal spike",
  estop: "Activated E-STOP",
  reset: "Reset to nominal",
  interrupt: "Interrupted job",
};
const timestampFormat = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

type Metric = "tempC" | "cpuPercent" | "loadPercent" | "memPercent";

interface ChartSeries {
  metric: Metric;
  label: string;
  color: string;
}

function Sparkline({ id, title, history, series, max, threshold }: {
  id: string;
  title: string;
  history: TelemetryTick[];
  series: ChartSeries[];
  max: number;
  threshold?: number;
}) {
  const width = 300;
  const height = 80;
  const y = (value: number) => height - 4 - Math.min(1, Math.max(0, value / max)) * (height - 8);
  const points = (metric: Metric) => history.map((sample, index) => {
    const x = width - (history.length - 1 - index) * width / (HISTORY_LENGTH - 1);
    return `${x},${y(sample[metric])}`;
  }).join(" ");
  const primary = series[0];
  const firstX = width - (history.length - 1) * width / (HISTORY_LENGTH - 1);

  return (
    <svg className="sparkline" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={`${title}, last six seconds`}>
      <defs>
        <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox">
          <stop stopColor={primary.color} stopOpacity=".23" />
          <stop offset="1" stopColor={primary.color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {[8, 24, 40, 56, 72].map((row) => (
        <line className="chart-grid" key={row} x1="0" x2={width} y1={row} y2={row} />
      ))}
      {[50, 100, 150, 200, 250].map((column) => (
        <line className="chart-grid" key={column} x1={column} x2={column} y1="8" y2="72" />
      ))}
      {history.length > 1 && <polygon points={`${firstX},${height} ${points(primary.metric)} ${width},${height}`} fill={`url(#${id}-fill)`} />}
      {threshold !== undefined && <line className="threshold-line" x1="0" x2={width} y1={y(threshold)} y2={y(threshold)} />}
      {series.map(({ metric, color }) => (
        <polyline key={metric} points={points(metric)} stroke={color} strokeWidth="1.8" vectorEffect="non-scaling-stroke" fill="none" strokeLinejoin="round" strokeLinecap="round" />
      ))}
    </svg>
  );
}

const temperatureSeries = [{ metric: "tempC", label: "Temperature", color: "#f8ab73" }] satisfies ChartSeries[];
const cpuSeries = [
  { metric: "cpuPercent", label: "Host CPU", color: "#79e3b7" },
  { metric: "loadPercent", label: "Reactor load", color: "#85aaff" },
] satisfies ChartSeries[];
const memorySeries = [{ metric: "memPercent", label: "Host memory", color: "#b8a5fb" }] satisfies ChartSeries[];

function MetricCard({ title, id, icon: Icon, value, unit, history, series, max, threshold, detail }: {
  title: string;
  id: string;
  icon: typeof Activity;
  value: number | undefined;
  unit: string;
  history: TelemetryTick[];
  series: ChartSeries[];
  max: number;
  threshold?: number;
  detail?: string;
}) {
  return (
    <article className="panel metric" aria-labelledby={`${id}-heading`}>
      <h3 id={`${id}-heading`}><Icon size={16} aria-hidden="true" />{title}</h3>
      <div className="metric-reading">
        <span>{value?.toFixed(1) ?? "–"} <small>{unit}</small></span>
        {detail && <span className="metric-detail">{detail}</span>}
      </div>
      <Sparkline id={id} title={title} history={history} series={series} max={max} threshold={threshold} />
      <div className="chart-axis" aria-hidden="true"><span>−6s</span><span>Now</span></div>
      <div className="chart-legend">
        {series.map(({ label, color }) => <span key={label}><i style={{ backgroundColor: color }} />{label}</span>)}
        {threshold !== undefined && <span className="threshold-key"><i />{threshold}°C threshold</span>}
      </div>
    </article>
  );
}

const JobTerminal = memo(function JobTerminal({ lines, state, connected, send }: {
  lines: ProcessOutput[];
  state: ProcessState | null;
  connected: boolean;
  send: (command: OpsCommand) => void;
}) {
  const [input, setInput] = useState("");
  const output = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const canWrite = connected && state?.state === "running";

  useEffect(() => {
    if (pinned.current && output.current) output.current.scrollTop = output.current.scrollHeight;
  }, [lines]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite || !input.trim()) return;
    send({ type: "process:input", text: input });
    setInput("");
  }

  return (
    <section className="panel terminal" aria-labelledby="terminal-heading">
      <div className="panel-heading">
        <h2 id="terminal-heading"><TerminalIcon size={17} aria-hidden="true" />Process terminal</h2>
        <span className={`pill process-${state?.state ?? "idle"}`}>{state?.state ?? "idle"}</span>
      </div>
      {state && <p className="process-detail">{state.preset}{state.pid ? ` · PID ${state.pid}` : ""}{state.signal ? ` · ${state.signal}` : ""}{state.exitCode != null ? ` · Exit ${state.exitCode}` : ""}</p>}
      <div className="terminal-output" tabIndex={0} aria-label="Process output" ref={output} onScroll={(event) => {
        const viewport = event.currentTarget;
        pinned.current = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 24;
      }}>
        {lines.length === 0 && <p className="empty">Start a job to see its output here.</p>}
        {lines.map((line, index) => (
          <div className={`terminal-line ${line.stream}`} key={`${line.timestamp}-${index}`}>
            <time dateTime={new Date(line.timestamp).toISOString()}>{timestampFormat.format(line.timestamp)}</time>
            <span>{line.stream}</span>
            <span>{line.line}</span>
          </div>
        ))}
      </div>
      <form className="stdin" onSubmit={submit}>
        <label htmlFor="stdin">stdin</label>
        <input id="stdin" value={input} onChange={(event) => setInput(event.target.value)} placeholder="Type input and press Enter" disabled={!canWrite} maxLength={4_096} autoComplete="off" />
        <button type="submit" aria-label="Send input" disabled={!canWrite || !input.trim()}><ArrowRight size={17} aria-hidden="true" /></button>
      </form>
    </section>
  );
});

const AuditLog = memo(function AuditLog({ events }: { events: OpsEvent[] }) {
  return (
    <section className="panel audit" aria-labelledby="audit-heading">
      <div className="panel-heading"><h2 id="audit-heading"><ListChecks size={17} aria-hidden="true" />Audit log</h2></div>
      {events.length === 0 && <p className="empty">Reactor and interrupt events will appear here.</p>}
      <ol aria-live="polite">
        {events.map((event, index) => (
          <li key={`${event.timestamp}-${event.event}-${index}`}>
            <div className="audit-entry">
              <span className={`actor ${event.actor.via.replace(" ", "-")}`}>{event.actor.name} ({event.actor.via})</span>
              <span>{auditLabels[event.event]}</span>
            </div>
            {event.reason && <p>{event.reason}</p>}
            <time dateTime={new Date(event.timestamp).toISOString()}>{timestampFormat.format(event.timestamp)}</time>
          </li>
        ))}
      </ol>
    </section>
  );
});

function LiveOps() {
  useApp({ appInfo: { name: "Live Ops Console", version: "0.1.0" }, capabilities: {} });
  const [history, setHistory] = useState<TelemetryTick[]>([]);
  const [status, setStatus] = useState<OpsStatus | null>(null);
  const [processState, setProcessState] = useState<ProcessState | null>(null);
  const [lines, setLines] = useState<ProcessOutput[]>([]);
  const [events, setEvents] = useState<OpsEvent[]>([]);
  const [notice, setNotice] = useState("");
  const [testingCsp, setTestingCsp] = useState(false);
  const terminalApp = useRef(new Set<(payload: unknown) => void>());
  const terminalBytes = useRef(new Set<(bytes: Uint8Array) => void>());

  const { attached, state, ended, sendApp: send, sendBinary, runCspExfilTest, lastCspTest } = useRealtimeApp({
    onBinary: (bytes) => terminalBytes.current.forEach((listener) => listener(bytes)),
    onApp(payload) {
      terminalApp.current.forEach((listener) => listener(payload));
      if (!payload || typeof payload !== "object" || !("type" in payload)) return;
      const message = payload as OpsMessage;
      switch (message.type) {
        case "telemetry:tick":
          setHistory((previous) => [...previous.slice(1 - HISTORY_LENGTH), message]);
          setStatus(message.status);
          break;
        case "ops:snapshot":
          setStatus(message.status);
          setProcessState(message.process);
          break;
        case "process:state":
          setProcessState(message);
          break;
        case "process:output":
          setLines((previous) => [...previous.slice(-299), message]);
          break;
        case "ops:event":
          setEvents((previous) => [message, ...previous.slice(0, 49)]);
          if (message.event === "estop") setStatus("estop");
          if (message.event === "reset") setStatus("nominal");
          if (message.event === "inject_fault") setStatus("fault");
          break;
        case "ops:error":
          setNotice(message.message);
          break;
      }
    },
  });
  const terminalLink = useMemo<TerminalLink>(() => {
    const listen = <T,>(listeners: Set<T>) => (listener: T) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    };
    return { sendApp: send, sendBinary, onApp: listen(terminalApp.current), onBinary: listen(terminalBytes.current) };
  }, [send, sendBinary]);
  const error = ended && `Connection ended: ${ended}.`;

  const connected = state === "open";
  const terminalOnly = attached?.sourceId === PTY_SOURCE;
  const processOnly = attached?.sourceId === PROCESS_SOURCE || attached?.sourceId === PROCESS_SOURCE_ALIAS;
  useEffect(() => {
    if (connected && attached && !terminalOnly) send({ type: "ops:sync" } satisfies OpsCommand);
  }, [connected, attached, terminalOnly, send]);

  function command(payload: OpsCommand) {
    setNotice("");
    send(payload);
  }

  async function testCsp() {
    setTestingCsp(true);
    try {
      await runCspExfilTest();
    } finally {
      setTestingCsp(false);
    }
  }

  const latest = history.at(-1);
  const span = latest ? latest.timestamp - history[0].timestamp : 0;
  const hertz = connected && history.length > 10 && span > 0
    ? `${(1_000 * (history.length - 1) / span).toFixed(1)} Hz`
    : "– Hz";
  const canStart = connected && status !== "estop" && processState?.state !== "running";

  return (
    <main className="dashboard">
      <header className="masthead">
        <div className="brand"><div className="brand-icon"><Activity size={22} aria-hidden="true" /></div><div>
          <h1>Live Ops Console</h1>
          <p><Radio size={13} aria-hidden="true" />{attached?.sourceId ?? TELEMETRY_SOURCE} <span> / </span> Host WebSocket</p>
        </div></div>
        <div className="headline-status">
          <span className={`pill connection ${connected ? "online" : ""}`} role="status"><i />{connected ? "Connected" : state === "closed" ? "Disconnected" : "Waiting for Host"}</span>
          {!terminalOnly && <span className={`pill reactor ${connected ? status ?? "" : ""}`} role="status">{connected && status ? statusLabels[status] : "Status unavailable"}</span>}
        </div>
      </header>

      {terminalOnly ? <LiveTerminal connected={connected} link={terminalLink} error={error} /> : <>
      {!processOnly && <section className="telemetry" aria-labelledby="telemetry-heading">
        <div className="section-heading">
          <h2 id="telemetry-heading">Live telemetry</h2>
          <span className="pill rate"><Activity size={14} aria-hidden="true" />{hertz}</span>
        </div>
        <div className="metrics">
          {attached?.sourceId === TELEMETRY_SOURCE && <Reactor tick={latest} status={status} connected={connected} />}
          <MetricCard title="Reactor temperature" id="temperature" icon={Thermometer} value={latest?.tempC} unit="°C" history={history} series={temperatureSeries} max={110} threshold={TEMPERATURE_THRESHOLD} detail={latest ? `${latest.rpm.toLocaleString()} rpm` : undefined} />
          <MetricCard title="CPU / Load" id="cpu" icon={Cpu} value={latest?.cpuPercent} unit="%" history={history} series={cpuSeries} max={100} detail={latest ? `${latest.loadPercent}% load` : undefined} />
          <MetricCard title="Memory" id="memory" icon={HardDrive} value={latest?.memPercent} unit="%" history={history} series={memorySeries} max={100} />
        </div>
      </section>}

      <div className="workspace">
        <JobTerminal lines={lines} state={processState} connected={connected} send={send} />
        <section className="panel controls" aria-labelledby="controls-heading">
          <div className="panel-heading"><h2 id="controls-heading"><Zap size={17} aria-hidden="true" />Controls</h2></div>
          <div className="control-content">
            <fieldset>
              <legend>Reactor</legend>
              <button type="button" className="danger" disabled={!connected || status === "estop"} onClick={() => command({ type: "ops:estop", reason: "Console E-STOP" })}><CircleStop size={17} aria-hidden="true" />E-STOP</button>
              <div className="reactor-actions">
                {!processOnly && <button type="button" className="spike" disabled={!connected || status !== "nominal"} onClick={() => command({ type: "ops:inject_fault" })}><Thermometer size={16} aria-hidden="true" />Inject Thermal Spike</button>}
                <button type="button" disabled={!connected || status === "nominal"} onClick={() => command({ type: "ops:reset" })}><RotateCcw size={15} aria-hidden="true" />Reset Nominal</button>
              </div>
            </fieldset>
            <fieldset>
              <legend>Process</legend>
              <div className="process-actions">
                <button type="button" disabled={!canStart} onClick={() => command({ type: "process:start", preset: "deploy-pipeline" })}><Play size={15} aria-hidden="true" />Start Deploy Job</button>
                <button type="button" disabled={!canStart} onClick={() => command({ type: "process:start", preset: "stress-test-runaway" })}><Zap size={15} aria-hidden="true" />Start Runaway Job</button>
                <button type="button" disabled={!canStart} onClick={() => command({ type: "process:start", preset: "system-diagnostics" })}><FlaskConical size={15} aria-hidden="true" />Run Diagnostics</button>
                <button type="button" className="interrupt" disabled={!connected || processState?.state !== "running"} onClick={() => command({ type: "process:interrupt", reason: "Console Ctrl-C" })}><TerminalIcon size={16} aria-hidden="true" />Send Ctrl-C</button>
              </div>
            </fieldset>
            {(notice || error) && <p className="notice" role="status">{error || notice}</p>}
          </div>
        </section>
      </div>

      <AuditLog events={events} />
      </>}

      <footer className="sandbox">
        <button type="button" disabled={testingCsp} onClick={() => void testCsp()}><ShieldCheck size={17} aria-hidden="true" />Test the sandbox</button>
        <span role="status">{testingCsp ? "Testing sandbox…" : lastCspTest?.detail}</span>
      </footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<LiveOps />);
