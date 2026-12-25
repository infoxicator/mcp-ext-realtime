import { useState, type PointerEvent } from "react";
import type { Sample } from "./protocol.js";

const SECONDS = 30;
const WIDTH = 600;
const HEIGHT = 60;

interface Strip {
  key: "rpm" | "load" | "trim" | "coolant";
  title: string;
  unit: string;
  min: number;
  max: number;
  /** Where a healthy car stays. */
  normal?: [number, number];
}

const strips: Strip[] = [
  { key: "rpm", title: "Engine speed", unit: "rpm", min: 0, max: 6_500 },
  { key: "load", title: "Engine load", unit: "%", min: 0, max: 100 },
  { key: "trim", title: "Fuel trim, short term", unit: "%", min: -15, max: 30, normal: [-10, 10] },
  { key: "coolant", title: "Coolant", unit: "°C", min: 70, max: 125, normal: [80, 105] },
];

/** The last thirty seconds, as four charts with one time axis. These are the readings the agent gets. */
export function Strips({ samples, instructions, felt }: { samples: Sample[]; instructions: number[]; felt: number[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const end = samples.at(-1)?.t ?? 0;
  const shown = samples.filter(({ t }) => t >= end - SECONDS);
  const x = (t: number) => (t - end + SECONDS) / SECONDS * WIDTH;
  const at = hover === null ? undefined : shown.reduce<Sample | undefined>((best, sample) =>
    !best || Math.abs(x(sample.t) - hover) < Math.abs(x(best.t) - hover) ? sample : best, undefined);
  const move = (event: PointerEvent<SVGSVGElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    setHover((event.clientX - left) / width * WIDTH);
  };

  return (
    <div className="strips">
      {strips.map(({ key, title, unit, min, max, normal }) => {
        const y = (value: number) => HEIGHT - 3 - (Math.min(max, Math.max(min, value)) - min) / (max - min) * (HEIGHT - 6);
        const points = shown.flatMap((sample) => sample[key] === null ? [] : [`${x(sample.t).toFixed(1)},${y(sample[key]).toFixed(1)}`]).join(" ");
        const value = (at ?? shown.at(-1))?.[key];
        return (
          <figure key={key}>
            <figcaption>{title}<b>{value == null ? "–" : `${key === "trim" && value > 0 ? "+" : ""}${value.toFixed(0)}`} <small>{unit}</small></b></figcaption>
            <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={`${title}, last ${SECONDS} seconds`}
              onPointerMove={move} onPointerLeave={() => setHover(null)}>
              {normal && <rect className="normal" x="0" width={WIDTH} y={y(normal[1])} height={y(normal[0]) - y(normal[1])} />}
              {instructions.filter((t) => t > end - SECONDS).map((t) => <line key={`i${t}`} className="told" x1={x(t)} x2={x(t)} y1="0" y2={HEIGHT} />)}
              {felt.filter((t) => t > end - SECONDS).map((t) => <line key={`f${t}`} className="felt-mark" x1={x(t)} x2={x(t)} y1="0" y2={HEIGHT} />)}
              <polyline points={points} />
              {at && <line className="cross" x1={x(at.t)} x2={x(at.t)} y1="0" y2={HEIGHT} />}
            </svg>
          </figure>
        );
      })}
      <p className="legend">
        <span>{at ? `${(end - at.t).toFixed(1)} s ago` : `Last ${SECONDS} seconds`}</span>
        <span><i className="told" />Agent spoke</span><span><i className="felt-mark" />You felt it</span><span><i className="normal" />Normal range</span>
      </p>
    </div>
  );
}
