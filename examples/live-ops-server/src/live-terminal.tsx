import { useEffect, useRef, useState } from "react";
import { TerminalView, type TerminalLink, type TerminalState } from "@mcp-realtime/terminal-profile";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { CircleStop, RotateCcw, Terminal as TerminalIcon } from "lucide-react";
import { ptyMessageSchema, type PtyCommand, type PtyPreset, type PtyState } from "./pty-protocol.js";
import "@xterm/xterm/css/xterm.css";

const presets = [
  ["shell", "Shell"],
  ["deploy-wizard", "Deploy Wizard (y/N)"],
  ["runaway-worker", "Runaway Loop"],
  ["live-metrics", "ANSI Monitor"],
] as const satisfies readonly (readonly [PtyPreset, string])[];

export function LiveTerminal({ connected, link, error }: {
  connected: boolean;
  link: TerminalLink;
  error?: string;
}) {
  const view = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal>(null);
  const session = useRef<TerminalView>(null);
  const fitTerminal = useRef<() => void>(() => {});
  const [state, setState] = useState<PtyState | null>(null);
  const [shared, setShared] = useState<TerminalState | null>(null);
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
    tty.onData((data) => session.current?.type(data));
    tty.onBinary((data) => session.current?.type(Uint8Array.from(data, (char) => char.charCodeAt(0))));
    tty.onResize((size) => session.current?.resize(size));
    const refit = () => {
      const size = fit.proposeDimensions();
      if (size) tty.resize(Math.min(500, size.cols), Math.min(200, size.rows));
    };
    fitTerminal.current = refit;
    const observer = new ResizeObserver(refit);
    observer.observe(element);
    refit();

    return () => {
      observer.disconnect();
      tty.dispose();
      terminal.current = null;
    };
  }, []);

  // The bytes, size and control follow the terminal profile, as for any host. The rest is this server's own.
  const position = useRef<number>(undefined);
  useEffect(() => {
    const tty = terminal.current;
    if (!connected || !tty) return;
    const view = session.current = new TerminalView(link, {
      onOutput: (bytes) => tty.write(bytes),
      onMissing: () => tty.write("\x1bc"),
      onState(state) {
        tty.options.disableStdin = !state.running;
        setShared(state);
      },
    }, position.current);
    view.resize(tty);
    let runId = 0;
    const stop = link.onApp((payload) => {
      const message = ptyMessageSchema.safeParse(payload).data;
      if (message?.type === "pty:state") {
        if (runId !== message.runId) setNotice("");
        runId = message.runId;
        setState(message);
      } else if (message) setNotice(message.message);
    });
    return () => {
      position.current = view.position;
      session.current = null;
      view.stop();
      stop();
      tty.options.disableStdin = true;
    };
  }, [connected, link]);

  const send = (command: PtyCommand) => link.sendApp(command);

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
              send({ type: "pty:signal", signal: "SIGINT" });
              terminal.current?.focus();
            }}><CircleStop size={15} aria-hidden="true" /><kbd>Ctrl-C</kbd></button>
            <button type="button" disabled={!connected || !state?.runId} onClick={() => launch()}>
              <RotateCcw size={15} aria-hidden="true" />Restart
            </button>
          </div>
          <div className="pty-actions">
            <button type="button" disabled={!connected || !shared?.running} onClick={() => {
              session.current?.setControl(shared?.control === "person" ? "shared" : "person");
              terminal.current?.focus();
            }}>{shared?.control === "person" ? "Let the model type again" : "Keep the model out"}</button>
          </div>
          <div className="pty-actors" aria-label="Last terminal input">
            <span>Last input</span>
            {(["live view", "tool"] as const).map((via) => (
              <span key={via} className={`actor ${state?.lastActor?.via === via ? via.replace(" ", "-") : ""}`}
                aria-current={state?.lastActor?.via === via}>{via === "tool" ? "Tool" : "Live view"}</span>
            ))}
          </div>
          {(error || notice) && <p className="notice" role="status">{error || notice}</p>}
        </div>
      </aside>
    </div>
  );
}
