import { useEffect, useRef, useState, type RefObject } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { CircleStop, RotateCcw, Terminal as TerminalIcon } from "lucide-react";
import type { PtyCommand, PtyMessage, PtyPreset, PtyState } from "./pty-protocol.js";
import "@xterm/xterm/css/xterm.css";

const presets = [
  ["shell", "Shell"],
  ["deploy-wizard", "Deploy Wizard (y/N)"],
  ["runaway-worker", "Runaway Loop"],
  ["live-metrics", "ANSI Monitor"],
] as const satisfies readonly (readonly [PtyPreset, string])[];

export function LiveTerminal({ connected, receive, send, error }: {
  connected: boolean;
  receive: RefObject<((message: PtyMessage) => void) | null>;
  send: (command: PtyCommand) => void;
  error?: string;
}) {
  const view = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal>(null);
  const open = useRef(false);
  const fitTerminal = useRef<() => void>(() => {});
  const [state, setState] = useState<PtyState | null>(null);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const element = view.current!;
    const tty = new Terminal({
      cursorBlink: true, disableStdin: true, scrollback: 1000, fontSize: 13,
      fontFamily: 'ui-monospace, "SFMono-Regular", Consolas, monospace',
      theme: { background: "#0c131c", foreground: "#d8e6f4", cursor: "#88e8be", selectionBackground: "#334e68", red: "#ff7b7b" },
    });
    const fit = new FitAddon();
    tty.loadAddon(fit);
    tty.open(element);
    terminal.current = tty;
    const encoder = new TextEncoder();
    let runId = 0;
    let seq = 0;
    let running = false;

    const input = (data: string, encoding?: "base64") => {
      if (!open.current || !running) return;
      for (let offset = 0; offset < data.length;) {
        let end = offset + 16_384;
        const last = data.charCodeAt(end - 1);
        if (last >= 0xd800 && last <= 0xdbff) end--;
        send({ type: "pty:input", data: data.slice(offset, end), encoding, actor: "human" });
        offset = end;
      }
    };
    tty.onData((data) => input(data));
    tty.onBinary((data) => input(btoa(data), "base64"));
    tty.onResize(({ cols, rows }) => {
      if (open.current && running) send({ type: "pty:resize", cols, rows });
    });
    const refit = () => {
      const size = fit.proposeDimensions();
      if (size) tty.resize(Math.min(500, size.cols), Math.min(200, size.rows));
    };
    fitTerminal.current = refit;
    const observer = new ResizeObserver(refit);
    observer.observe(element);
    refit();

    receive.current = (message) => {
      if (message.type === "pty:state") {
        if (runId !== message.runId) {
          runId = message.runId;
          tty.write("\x1bc");
          setNotice("");
        }
        const justStarted = !running && message.running;
        running = message.running;
        tty.options.disableStdin = !open.current || !running;
        setState(message);
        if (justStarted && open.current && (tty.cols !== message.cols || tty.rows !== message.rows)) {
          send({ type: "pty:resize", cols: tty.cols, rows: tty.rows });
        }
      } else if (message.type === "pty:output" && message.seq > seq) {
        seq = message.seq;
        tty.write(message.bytes === undefined
          ? encoder.encode(message.data)
          : Uint8Array.from(atob(message.bytes), (char) => char.charCodeAt(0)));
      } else if (message.type === "pty:alert" || message.type === "pty:error") {
        setNotice(message.message);
      }
    };
    return () => {
      receive.current = null;
      observer.disconnect();
      tty.dispose();
      terminal.current = null;
    };
  }, [receive, send]);

  useEffect(() => {
    open.current = connected;
    if (connected) send({ type: "pty:sync" });
    else if (terminal.current) terminal.current.options.disableStdin = true;
  }, [connected, send]);

  function launch(preset?: PtyPreset) {
    const tty = terminal.current;
    if (!tty) return;
    fitTerminal.current();
    send(preset ? { type: "pty:start", preset, cols: tty.cols, rows: tty.rows } : { type: "pty:restart" });
    tty.focus();
  }

  return (
    <div className="pty-workspace">
      <section className="panel pty-panel" aria-labelledby="pty-heading">
        <header className="panel-heading">
          <h2 id="pty-heading"><TerminalIcon size={17} aria-hidden="true" />Live Interactive Terminal</h2>
          <span className={`pill ${connected && state?.running ? "online" : ""}`}>
            {connected && state?.running ? `PID ${state.pid} · ${state.cols} × ${state.rows}`
              : state?.exitCode != null ? `Exit ${state.exitCode}` : "Idle"}
          </span>
        </header>
        <div className="pty-viewport">
          <div className="pty-screen" ref={view} aria-label="Interactive terminal" />
          {(!state || state.runId === 0) && <p className="pty-empty">Choose a preset to start the terminal.</p>}
        </div>
      </section>
      <aside className="panel pty-controls" aria-labelledby="pty-controls-heading">
        <div className="panel-heading"><h2 id="pty-controls-heading">Terminal controls</h2></div>
        <div className="control-content">
          <fieldset>
            <legend>Quick launch</legend>
            <div className="pty-presets">
              {presets.map(([preset, label]) => (
                <button key={preset} type="button" disabled={!connected} onClick={() => launch(preset)}>
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
          <div className="pty-actions">
            <button type="button" className="interrupt" disabled={!connected || !state?.running} onClick={() => {
              send({ type: "pty:signal", signal: "SIGINT", actor: "human" });
              terminal.current?.focus();
            }}><CircleStop size={15} aria-hidden="true" /><kbd>Ctrl-C</kbd></button>
            <button type="button" disabled={!connected || !state?.runId} onClick={() => launch()}>
              <RotateCcw size={15} aria-hidden="true" />Restart
            </button>
          </div>
          <div className="pty-actors" aria-label="Last terminal input">
            <span>Last input</span>
            <span className={`actor ${state?.lastActor === "human" ? "human" : ""}`}
              aria-current={state?.lastActor === "human"}>Human</span>
            <span className={`actor ${state?.lastActor === "agent" ? "model" : ""}`}
              aria-current={state?.lastActor === "agent"}>Agent</span>
          </div>
          {(error || notice) && <p className="notice" role="status">{error || notice}</p>}
        </div>
      </aside>
    </div>
  );
}
