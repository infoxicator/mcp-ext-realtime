import { useApp } from "@modelcontextprotocol/ext-apps/react";
import { useRealtimeApp } from "@mcp-realtime/ext-realtime/react";
import { Ban, Bell, BellOff, CircleAlert, Hand, MessageCircle, RotateCw, ShieldCheck, TriangleAlert, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  causes, signals, simulatedFaults,
  type CarMessage, type Cockpit, type DriverCommand, type Sample, type SimulatedFault,
} from "./protocol.js";
import { Cues, Tones } from "./cues.js";
import { drawRoad, Travel } from "./road.js";
import { Strips } from "./strips.js";
import "./styles.css";

type Status = Extract<CarMessage, { type: "car:status" }>;

const KEPT = 700;
const SEND_MS = 100;
const REQUEST = "Something is wrong with my car. Find out what, while I drive it. Tell me what to do, one short step at a time.";

const number = (value: number | null | undefined, digits = 0) => value == null ? "–" : value.toFixed(digits);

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
      <span>{name}</span>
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
  const [aloud, setAloud] = useState(false);
  const [beeps, setBeeps] = useState(true);
  const [notice, setNotice] = useState("");
  const [asked, setAsked] = useState(false);
  const [driving, setDriving] = useState(false);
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
          }
          samples.current.push(message.sample);
          if (samples.current.length > KEPT) samples.current.shift();
          cues.current.tick(message.sample);
          cockpit.current = message.cockpit;
          travel.current.update(message.sample.speed, message.cockpit);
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
        if (down) setDriving(true);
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
    let quiet = 10;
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
      const context = target?.getContext("2d");
      if (target && context) {
        const scale = Math.min(2, window.devicePixelRatio || 1);
        const [width, height] = [target.clientWidth, target.clientHeight];
        if (target.width !== Math.round(width * scale) || target.height !== Math.round(height * scale)) {
          target.width = Math.round(width * scale);
          target.height = Math.round(height * scale);
        }
        context.setTransform(scale, 0, 0, scale, 0, 0);
        drawRoad(context, width, height, travel.current.advance(connected ? seconds : 0));
      }
      if (now - drawnAt > 100) {
        drawnAt = now;
        redraw((count) => count + 1);
      }
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [connected, simulated, send]);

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
  const value = target && now?.[target.signal];
  const inBand = target && value != null && value >= target.min && value <= target.max;
  const problem = ended ? `Connection ended: ${ended}.` : status?.car.link === "lost" ? `No connection to the car. ${status.car.detail ?? ""}`
    : !connected ? "Waiting for the host to connect the car…" : status?.car.link !== "connected" ? "Connecting to the car…" : "";
  const waiting = connected && !problem && !instruction && !finding;

  function newCar(fault?: SimulatedFault) {
    setNotice("");
    setAsked(false);
    send({ type: "car:new", fault });
    travel.current = new Travel();
  }

  async function ask() {
    setAsked(true);
    try {
      const result = await app?.sendMessage({ role: "user", content: [{ type: "text", text: REQUEST }] });
      if (!app || result?.isError) throw new Error("refused");
    } catch {
      setAsked(false);
      setNotice(`This host does not take messages from the car. Type it in the chat: “${REQUEST}”`);
    }
  }

  return (
    <main>
      <section className="windscreen" aria-label="The road ahead">
        <canvas ref={canvas} aria-hidden="true" />
        <div className="overlay">
          <div className={`call ${finding ? "found" : instruction ? "active" : ""}`} aria-live="assertive">
            {finding ? <>
              <small>Diagnosis</small>
              <strong>{causes[finding.cause]}</strong>
              <p>{finding.evidence}</p>
              {finding.answer && <p className={finding.answer === finding.cause ? "right" : "wrong"}>
                {finding.answer === finding.cause ? "Right. That is the fault this car has." : `Wrong. It was: ${causes[finding.answer]}.`}
              </p>}
              {simulated && <button type="button" onClick={() => newCar()}><RotateCw size={15} aria-hidden="true" />Drive another car</button>}
            </> : instruction ? <>
              <small>Agent</small>
              <strong>{instruction.text}</strong>
              {target && <div className="target">
                <span className={inBand ? "in" : ""}>{number(value)} {signals[target.signal]}</span>
                <progress value={instruction.held} max={target.seconds} aria-label="How long you have held it" />
                <span>{target.min} to {target.max}, hold {target.seconds} s</span>
              </div>}
            </> : problem ? <strong>{problem}</strong> : <>
              <small>{simulated ? "This car has a fault, and nobody was told which" : "Connected to your car"}</small>
              <strong>{asked ? "The agent is getting ready. Start driving." : driving || !simulated ? "Ask the agent what is wrong" : "Hold ↑ to drive"}</strong>
              {!asked && <button type="button" onClick={() => void ask()}><MessageCircle size={15} aria-hidden="true" />Ask the agent to find it</button>}
            </>}
          </div>
          {notice && <p className="notice" role="status">{notice}</p>}
          <div className="answers">
            <button type="button" className="felt" disabled={!connected || waiting && !driving} onClick={() => send({ type: "car:felt" })}><Hand size={17} aria-hidden="true" />I felt it <kbd>F</kbd></button>
            <button type="button" disabled={!instruction} onClick={() => send({ type: "car:decline" })}><Ban size={16} aria-hidden="true" />Can’t do that now <kbd>X</kbd></button>
          </div>
        </div>
      </section>

      <section className="dash" aria-label="Instruments">
        <div className="cluster">
          <div className="dial speed"><strong>{number(now?.speed)}</strong><span>km/h</span></div>
          <div className="dial"><strong>{number(now?.rpm)}</strong><span>rpm</span>
            <div className="rev" aria-hidden="true">{Array.from({ length: 24 }, (_, index) => <i key={index} className={(now?.rpm ?? 0) > index * 270 ? index > 20 ? "red" : "on" : ""} />)}</div>
          </div>
          <div className="lamps">
            {simulated && <span title="The agent cannot see the gear. OBD-II does not report it.">Gear <b>{cockpit.current?.gear || "N"}</b>{cockpit.current?.automatic ? " auto" : ""}</span>}
            <span className={status?.codes.length ? "lit" : ""}><CircleAlert size={15} aria-hidden="true" />{status?.codes.length ? status.codes.join(", ") : "No codes"}</span>
            <span className={(now?.coolant ?? 0) >= 110 ? "lit hot" : ""}><TriangleAlert size={15} aria-hidden="true" />{number(now?.coolant)} °C</span>
          </div>
          {simulated && <div className="pedals">
            <Pedal name="Brake" depth={cockpit.current?.brake ?? 0} onTouch={(depth) => { feet.current.touch("brake", canDrive ? depth : undefined); setDriving(true); }} />
            <Pedal name="Go" depth={cockpit.current?.throttle ?? 0} onTouch={(depth) => { feet.current.touch("throttle", canDrive ? depth : undefined); setDriving(true); }} />
          </div>}
          {simulated && <p className="keys"><kbd>↑</kbd> go <kbd>↓</kbd> brake <kbd>1</kbd>–<kbd>9</kbd> hold <kbd>Q</kbd><kbd>E</kbd> gears <kbd>A</kbd> auto</p>}
        </div>
        <Strips samples={samples.current} instructions={instructions.current} felt={felt} />
      </section>

      <footer>
        {simulated && <>
          <button type="button" onClick={() => newCar()}><RotateCw size={15} aria-hidden="true" />New mystery car</button>
          <select aria-label="Choose the fault yourself" value="" onChange={(event) => newCar(event.target.value as SimulatedFault)}>
            <option value="" disabled>Choose the fault yourself…</option>
            {simulatedFaults.map((fault) => <option key={fault} value={fault}>{causes[fault]}</option>)}
          </select>
        </>}
        <button type="button" aria-pressed={beeps} title="A tone when you reach, hold, lose and finish what the agent asked for"
          onClick={() => { tones.current.on = !beeps; setBeeps(!beeps); }}>{beeps ? <Bell size={15} aria-hidden="true" /> : <BellOff size={15} aria-hidden="true" />}Tones</button>
        <button type="button" aria-pressed={aloud} title="Leave this off in a voice call, where the agent speaks itself" onClick={() => setAloud(!aloud)}>{aloud ? <Volume2 size={15} aria-hidden="true" /> : <VolumeX size={15} aria-hidden="true" />}Read aloud</button>
        <button type="button" className="csp" onClick={() => void runCspExfilTest()}><ShieldCheck size={15} aria-hidden="true" />Test CSP (<code>connect-src 'none'</code>)</button>
        <span role="status">{lastCspTest?.detail}</span>
      </footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<CarDiagnosis />);
