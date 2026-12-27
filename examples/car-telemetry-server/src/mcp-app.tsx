import { useApp } from "@modelcontextprotocol/ext-apps/react";
import { useRealtimeApp } from "@mcp-realtime/ext-realtime/react";
import {
  Ban, Bell, BellOff, CircleAlert, CircleCheck, CircleX, Hand, MessageCircle, MousePointerClick, RotateCw, ShieldCheck, Thermometer, Volume2, VolumeX,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  causes, simulatedFaults,
  type CarMessage, type Cockpit, type DriverCommand, type Sample, type SimulatedFault, type Target,
} from "./protocol.js";
import { Cues, Tones } from "./cues.js";
import { Dial, number, TargetGauge } from "./instruments.js";
import { driverView, fallback, type CameraMode } from "./driver-view.js";
import { component } from "./engine-view.js";
import { Travel } from "./road.js";
import { Strips } from "./strips.js";
import "./styles.css";

type Status = Extract<CarMessage, { type: "car:status" }>;

const KEPT = 700;
const SEND_MS = 100;
const REQUEST = "Something is wrong with my car. Find out what, while I drive it. Tell me what to do, one short step at a time.";
/** How long to wait for the model's first instruction before saying what may be missing. */
const PATIENCE_MS = 15_000;

/** What the codes that this car can store mean. */
const CODES: Record<string, string> = { P0171: "mixture too lean", P0300: "misfires", P0217: "engine too hot" };

/** Which keys do what the agent asks for. */
function keysFor({ signal, max }: Target) {
  if (signal === "speed" && max <= 5) return <><kbd>↓</kbd> brakes</>;
  if (signal === "load" || signal === "throttle") return <><kbd>Q</kbd> <kbd>E</kbd> change gear, <kbd>↑</kbd> is full throttle</>;
  return <><kbd>↑</kbd> accelerates, <kbd>↓</kbd> brakes, <kbd>1</kbd> to <kbd>9</kbd> hold the pedal</>;
}

function speak(text: string) {
  if (!("speechSynthesis" in window)) return;
  speechSynthesis.cancel();
  speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}

/** Pedals from keys or a finger. The keys press gradually, as a foot does, and 1 to 9 hold a pedal still. */
class Feet {
  private readonly keys = new Set<string>();
  private pointer: { throttle?: number; brake?: number } = {};
  throttle = 0;
  brake = 0;

  key(code: string, down: boolean) { if (down) this.keys.add(code); else this.keys.delete(code); }
  release() { this.keys.clear(); this.pointer = {}; }
  touch(pedal: "throttle" | "brake", depth: number | undefined) { this.pointer = { ...this.pointer, [pedal]: depth }; }

  move(seconds: number) {
    const has = (...codes: string[]) => codes.some((code) => this.keys.has(code));
    const digit = [...this.keys].find((code) => /^Digit\d$/.test(code));
    const held = digit && (Number(digit.at(-1)) || 10) / 10;
    const step = (value: number, target: number) => target > value ? Math.min(target, value + 1.5 * seconds) : Math.max(target, value - 4 * seconds);
    this.throttle = this.pointer.throttle ?? step(this.throttle, has("ArrowUp", "KeyW") ? 1 : held || 0);
    this.brake = this.pointer.brake ?? step(this.brake, has("ArrowDown", "KeyS") ? 0.7 : 0);
  }
}

function Pedal({ name, depth, onTouch }: { name: string; depth: number; onTouch: (depth: number | undefined) => void }) {
  const touch = (event: PointerEvent<HTMLButtonElement>) => {
    const { top, height } = event.currentTarget.getBoundingClientRect();
    onTouch(Math.min(1, Math.max(0.05, (event.clientY - top) / height)));
  };
  return (
    <button type="button" className="pedal" aria-label={`${name}, ${Math.round(depth * 100)}% pressed. Press lower for more.`}
      onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); touch(event); }}
      onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) touch(event); }}
      onPointerUp={() => onTouch(undefined)} onPointerCancel={() => onTouch(undefined)}>
      <i style={{ height: `${depth * 100}%` }} />
      <span>{name}</span><small>{Math.round(depth * 100)}%</small>
    </button>
  );
}

function CarDiagnosis() {
  const { app } = useApp({ appInfo: { name: "Live Car Diagnosis", version: "0.1.0" }, capabilities: {} });
  const samples = useRef<Sample[]>([]);
  const instructions = useRef<number[]>([]);
  const cockpit = useRef<Cockpit | undefined>(undefined);
  const travel = useRef(new Travel());
  const feet = useRef(new Feet());
  const tones = useRef(new Tones());
  const cues = useRef(new Cues(tones.current.play));
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const view = useRef<ReturnType<typeof driverView>>(null);
  const [webgl, setWebgl] = useState(false);
  const [mode, setMode] = useState<CameraMode>("Chase");
  const answer = status?.car.kind === "simulated" ? status.finding?.answer : undefined;
  useEffect(() => {
    const stage = driverView(canvas.current!);
    view.current = stage;
    setWebgl(Boolean(stage));
    return () => stage?.close();
  }, []);
  useEffect(() => {
    if (!answer && mode === "X-ray") setMode("Chase");
  }, [answer, mode]);
  const [aloud, setAloud] = useState(false);
  const [beeps, setBeeps] = useState(true);
  const [notice, setNotice] = useState("");
  /** When the person asked the host's model, or 0. */
  const [askedAt, setAskedAt] = useState(0);
  const [, redraw] = useState(0);
  const spoken = useRef("");

  const { attached, state, ended, sendApp, runCspExfilTest, lastCspTest } = useRealtimeApp({
    onApp(payload) {
      const message = payload as CarMessage;
      switch (message.type) {
        case "car:history":
          samples.current = message.samples;
          break;
        case "car:tick": {
          // Time runs backwards when another car starts.
          const last = samples.current.at(-1);
          if (last && message.sample.t < last.t) {
            samples.current = [];
            instructions.current = [];
            travel.current = new Travel();
          }
          samples.current.push(message.sample);
          if (samples.current.length > KEPT) samples.current.shift();
          cues.current.tick(message.sample);
          cockpit.current = message.cockpit;
          travel.current.update(message.sample.speed, message.sample.t, message.cockpit);
          break;
        }
        case "car:status":
          setStatus(message);
          cues.current.status(message.instruction);
          if (!message.instruction) instructions.current = [];
          else if (instructions.current.at(-1) !== message.instruction.t) instructions.current = [...instructions.current.slice(-11), message.instruction.t];
          break;
        case "car:error":
          setNotice(message.message);
          break;
      }
    },
  });
  const connected = state === "open";
  const send = useCallback((command: DriverCommand) => sendApp(command), [sendApp]);
  useEffect(() => { if (connected && attached) send({ type: "car:sync" }); }, [connected, attached, send]);
  useEffect(() => {
    const unlock = () => tones.current.unlock();
    window.addEventListener("keydown", unlock);
    window.addEventListener("pointerdown", unlock);
    return () => {
      window.removeEventListener("keydown", unlock);
      window.removeEventListener("pointerdown", unlock);
    };
  }, []);
  const simulated = status?.car.kind === "simulated";
  const canDrive = connected && simulated && !status?.finding;

  // Keys. Buttons keep Space and Enter, so that they still work from the keyboard.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const down = event.type === "keydown";
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if ((event.target as HTMLElement).closest?.("select, input")) return;
      if (/^(Arrow(Up|Down)|Key[WS]|Digit\d)$/.test(event.code)) {
        if (!canDrive) return;
        event.preventDefault();
        feet.current.key(event.code, down);
        return;
      }
      if (!down || event.repeat || !connected) return;
      const gear = cockpit.current?.gear ?? 1;
      if (event.code === "KeyF" || (event.code === "Space" && !(event.target as HTMLElement).closest?.("button"))) {
        event.preventDefault();
        send({ type: "car:felt" });
      } else if (event.code === "KeyX") send({ type: "car:decline" });
      else if (!canDrive) return;
      else if (event.code === "KeyE") send({ type: "car:gear", gear: Math.min(5, gear + 1) });
      else if (event.code === "KeyQ") send({ type: "car:gear", gear: Math.max(0, gear - 1) });
      else if (event.code === "KeyA") send({ type: "car:gear", gear: "auto" });
    };
    const release = () => feet.current.release();
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", release);
    };
  }, [canDrive, connected, send]);
  useEffect(() => { if (!canDrive) feet.current.release(); }, [canDrive]);

  // The road, the pedals, and ten updates a second of the instruments.
  useEffect(() => {
    let frame = 0;
    let before = performance.now();
    let sentAt = 0;
    // Nothing to send until somebody touches a pedal.
    let quiet = 30;
    let drawnAt = 0;
    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      const seconds = (now - before) / 1_000;
      before = now;
      feet.current.move(seconds);
      const { throttle, brake } = feet.current;
      quiet = throttle || brake ? 0 : quiet + 1;
      // Also a few times after letting go, but not for ever: another view may be driving.
      if (connected && simulated && quiet < 30 && now - sentAt > SEND_MS) {
        sentAt = now;
        send({ type: "car:pedals", throttle, brake });
      }
      const target = canvas.current;
      const road = travel.current.advance(connected && !status?.finding ? seconds : 0);
      if (view.current) view.current.draw(road, mode, answer);
      else if (target) fallback(target, road);
      if (now - drawnAt > 100) {
        drawnAt = now;
        redraw((count) => count + 1);
      }
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [connected, simulated, send, mode, answer, status?.finding]);

  const instruction = status?.instruction?.status === "active" ? status.instruction : null;
  const finding = status?.finding;
  useEffect(() => {
    const text = finding ? `Diagnosis: ${causes[finding.cause]}.` : instruction?.text ?? "";
    if (text === spoken.current) return;
    spoken.current = text;
    if (aloud && text) speak(text);
  }, [aloud, finding, instruction?.id, instruction?.text]);

  const now = samples.current.at(-1);
  const felt = status?.felt ?? [];
  const target = instruction?.target;
  const running = !simulated || Boolean(cockpit.current?.running);
  const problem = ended ? `Connection ended: ${ended}.` : status?.car.link === "lost" ? `No connection to the car. ${status.car.detail ?? ""}`
    : !connected ? "Waiting for the host to connect the car…" : status?.car.link !== "connected" ? "Connecting to the car…" : "";
  const last = status?.instruction;
  const agentAtWork = Boolean(last || askedAt);
  const lateAnswer = askedAt > 0 && !last && Date.now() - askedAt > PATIENCE_MS;

  function newCar(fault?: SimulatedFault) {
    setNotice("");
    setAskedAt(0);
    send({ type: "car:new", fault });
    travel.current = new Travel();
  }

  async function ask() {
    setNotice("");
    setAskedAt(Date.now());
    try {
      const result = await app?.sendMessage({ role: "user", content: [{ type: "text", text: REQUEST }] });
      if (!app || result?.isError) throw new Error("refused");
    } catch {
      setAskedAt(0);
      setNotice(`This host does not take messages from the car. Type it in the chat: “${REQUEST}”`);
    }
  }

  function card() {
    if (finding) {
      const right = finding.answer === finding.cause;
      return <>
        <small>Diagnosis</small>
        <strong>{causes[finding.cause]}</strong>
        <p>{finding.evidence}</p>
        {finding.answer && <p className={`verdict ${right ? "right" : "wrong"}`}>
          {right ? <CircleCheck size={17} aria-hidden="true" /> : <CircleX size={17} aria-hidden="true" />}
          {right ? "Correct. That is the fault this car has." : `Not correct. It was: ${causes[finding.answer]}.`}
        </p>}
        {simulated && <div className="choices"><button type="button" className="primary" onClick={() => newCar()}><RotateCw size={15} aria-hidden="true" />Drive another car</button></div>}
      </>;
    }
    if (problem) return <strong className="plain">{problem}</strong>;
    if (instruction) {
      return <>
        <small>Agent</small>
        <strong>{instruction.text}</strong>
        {target && <TargetGauge target={target} value={now?.[target.signal]} held={instruction.held} />}
        {simulated && target && <p className="keys">{keysFor(target)}</p>}
      </>;
    }
    if (agentAtWork) {
      return <>
        <small>Agent</small>
        <strong className="plain">{!running ? "Start driving. The agent is watching the engine." : last?.status === "done" ? "Done. Reading the result…" : last?.status === "declined" ? "Skipped. The agent will ask again, or for something else."
          : lateAnswer ? "No instruction yet." : "Watching the engine. Drive normally."}</strong>
        {lateAnswer && <p>Choose a model in the host, and let live changes start its turns.</p>}
      </>;
    }
    return <>
      <small>{simulated ? "Simulated car, read over OBD-II" : "Connected to your car over OBD-II"}</small>
      <strong>{simulated ? "This car has a hidden fault" : "Find out what is wrong"}</strong>
      <p>It shows only while you drive. The agent watches the engine, tells you what to try, and works out the cause.</p>
      <div className="choices">
        <button type="button" className="primary" onClick={() => void ask()}><MessageCircle size={16} aria-hidden="true" />Ask the agent to find it</button>
      </div>
    </>;
  }

  return (
    <main>
      <section className="windscreen" aria-label="The road ahead">
        <canvas ref={canvas} aria-hidden="true" />
        {webgl && <div className="view-switch" role="group" aria-label="Driver view">
          {(["Chase", "Cockpit", "X-ray"] as const).map(name => name === "X-ray" && !answer ? null :
            <button type="button" key={name} aria-pressed={mode === name} onClick={() => setMode(name)}>{name}</button>)}
        </div>}
        {answer && mode === "X-ray" && <div className="part-name">{component[answer]}</div>}
        <div className="overlay">
          <div className={`call ${finding ? "found" : instruction ? "active" : ""}`} aria-live="polite">{card()}</div>
          {notice && <p className="notice" role="status">{notice}<button type="button" aria-label="Dismiss" onClick={() => setNotice("")}>×</button></p>}
          <div className="answers">
            {canDrive && !document.hasFocus() ? <span className="focus-hint"><MousePointerClick size={15} aria-hidden="true" />Click the road to drive with the keyboard</span>
              : canDrive && !running && <span className="focus-hint">Hold <kbd>↑</kbd> to drive off</span>}
            {agentAtWork && running && !finding && <>
                <button type="button" className="felt" disabled={!connected} title="Marks this moment for the agent" onClick={() => send({ type: "car:felt" })}><Hand size={16} aria-hidden="true" />I felt it <kbd>F</kbd></button>
                <button type="button" disabled={!instruction} onClick={() => send({ type: "car:decline" })}><Ban size={15} aria-hidden="true" />Can’t do that now <kbd>X</kbd></button>
              </>}
          </div>
        </div>
      </section>

      <section className="dash" aria-label="Instruments">
        <div className="cluster">
          <Dial signal="speed" value={now?.speed} label="km/h" ticks={[0, 40, 80, 120, 160]} target={target} />
          <Dial signal="rpm" value={now?.rpm} label="rpm" ticks={[0, 1_000, 2_000, 3_000, 4_000, 5_000, 6_000]} red={5_600} target={target} />
          <div className="lamps">
            {simulated && <span title="The agent cannot see the gear, because OBD-II does not report it."><b className="gear">{cockpit.current ? cockpit.current.gear || "N" : "–"}</b>{cockpit.current?.automatic === false ? "Manual" : "Automatic"}</span>}
            <span className={status?.codes.length ? "lit" : ""}><CircleAlert size={16} aria-hidden="true" />{status?.codes.length ? status.codes.map((code) => CODES[code] ? `${code}, ${CODES[code]}` : code).join("; ") : "Engine light off"}</span>
            <span className={(now?.coolant ?? 0) >= 103 ? "lit hot" : ""}><Thermometer size={16} aria-hidden="true" />{number(now?.coolant)} °C</span>
          </div>
          {simulated && <div className="pedals">
            <Pedal name="Brake" depth={cockpit.current?.brake ?? 0} onTouch={(depth) => { feet.current.touch("brake", canDrive ? depth : undefined); }} />
            <Pedal name="Accelerator" depth={cockpit.current?.throttle ?? 0} onTouch={(depth) => { feet.current.touch("throttle", canDrive ? depth : undefined); }} />
          </div>}
          {simulated && <p className="keys"><span><kbd>↑</kbd> <kbd>↓</kbd> pedals</span><span><kbd>Q</kbd> <kbd>E</kbd> gears</span><span><kbd>A</kbd> automatic</span></p>}
        </div>
        <Strips samples={samples.current} instructions={instructions.current} felt={felt} />
      </section>

      <footer>
        {simulated && <>
          <button type="button" onClick={() => newCar()}><RotateCw size={15} aria-hidden="true" />New mystery car</button>
          <select aria-label="Choose the fault yourself" value="" onChange={(event) => {
            newCar(event.target.value as SimulatedFault);
            // The arrow keys drive again, and do not choose another fault.
            event.target.blur();
          }}>
            <option value="" disabled>Choose the fault…</option>
            {simulatedFaults.map((fault) => <option key={fault} value={fault}>{causes[fault]}</option>)}
          </select>
        </>}
        <button type="button" aria-pressed={beeps} title="A tone when you reach, hold, lose and finish what the agent asked for"
          onClick={() => { tones.current.on = !beeps; setBeeps(!beeps); }}>{beeps ? <Bell size={15} aria-hidden="true" /> : <BellOff size={15} aria-hidden="true" />}Tones</button>
        <button type="button" aria-pressed={aloud} title="Leave this off in a voice call, where the agent speaks itself" onClick={() => setAloud(!aloud)}>{aloud ? <Volume2 size={15} aria-hidden="true" /> : <VolumeX size={15} aria-hidden="true" />}Read aloud</button>
        <button type="button" className="csp" title="Tries to open a direct connection from this App. The sandbox must refuse it." onClick={() => void runCspExfilTest()}><ShieldCheck size={15} aria-hidden="true" />Test the sandbox</button>
        <span role="status">{lastCspTest?.detail}</span>
      </footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<CarDiagnosis />);
