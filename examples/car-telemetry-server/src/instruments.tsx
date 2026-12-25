import { signals, type Signal, type Target } from "./protocol.js";

export const number = (value: number | null | undefined, digits = 0) => value == null ? "–" : value.toFixed(digits);

/** The range that a gauge shows. */
const RANGE: Record<Signal, number> = { speed: 160, rpm: 6_500, throttle: 100, load: 100 };
const START = 140;
const SWEEP = 260;
const point = (part: number, radius: number) => {
  const angle = (START + SWEEP * Math.min(1, Math.max(0, part))) * Math.PI / 180;
  return `${(60 + radius * Math.cos(angle)).toFixed(2)} ${(60 + radius * Math.sin(angle)).toFixed(2)}`;
};
const arc = (from: number, to: number, radius: number) => `M ${point(from, radius)} A ${radius} ${radius} 0 ${(to - from) * SWEEP > 180 ? 1 : 0} 1 ${point(to, radius)}`;

/** A round instrument. If the agent asked for a range on it, that range is marked. */
export function Dial({ signal, value, label, ticks, red, target }: {
  signal: "speed" | "rpm"; value: number | null | undefined; label: string; ticks: number[]; red?: number; target?: Target;
}) {
  const max = RANGE[signal];
  const part = Math.min(1, Math.max(0, (value ?? 0) / max));
  return (
    <div className="dial">
      <svg viewBox="0 0 120 104" role="img" aria-label={`${label}: ${number(value)}`}>
        <path className="track" d={arc(0, 1, 50)} />
        {red && <path className="redline" d={arc(red / max, 1, 50)} />}
        {target?.signal === signal && <path className="wanted" d={arc(target.min / max, Math.min(1, target.max / max), 50)} />}
        {part > 0.003 && <path className="shown" d={arc(0, part, 50)} />}
        {ticks.map((tick) => <path key={tick} className="tick" d={`M ${point(tick / max, 43)} L ${point(tick / max, 39)}`} />)}
        <path className="needle" d={`M ${point(part, 53)} L ${point(part, 41)}`} />
        <text x="60" y="64" className="value">{number(value)}</text>
        <text x="60" y="79" className="unit">{label}</text>
      </svg>
    </div>
  );
}

/** Where the car is, where the agent wants it, and for how long it has been there. */
export function TargetGauge({ target, value, held }: { target: Target; value: number | null | undefined; held: number }) {
  const max = Math.max(RANGE[target.signal], target.min);
  const high = Math.min(max, target.max);
  const place = (at: number) => `${Math.min(100, Math.max(0, at / max * 100))}%`;
  const inside = value != null && value >= target.min && value <= target.max;
  const state = value == null ? "" : inside ? "Hold it there" : value < target.min ? "More" : "Less";
  return (
    <div className={`gauge ${inside ? "in" : ""}`}>
      <div className="scale" aria-hidden="true">
        <i className="band" style={{ left: place(target.min), right: `calc(100% - ${place(high)})` }} />
        <i className="needle" style={{ left: place(value ?? 0) }} />
      </div>
      <div className="readout">
        <span><b>{number(value)}</b> {signals[target.signal]}</span>
        <span className="hint">{state}</span>
        <span className="muted">{target.min === 0 && high <= 5 ? "standing still" : `${target.min} to ${high}`}</span>
      </div>
      <div className="hold">
        <progress value={held} max={target.seconds} aria-label="How long you have held it" />
        <span>{Math.min(held, target.seconds).toFixed(1)} / {target.seconds} s</span>
      </div>
    </div>
  );
}
