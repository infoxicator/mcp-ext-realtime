import { random } from "../../../../evidence/src/lib/util.js";
import type { CameraConfig } from "../world.js";

export const RATE = 48_000;

/** The whole recording: a hum with noise that starts to knock, drops in pitch, or stays as it is. */
export function machineSound({ sound, seed, lengthMs, loopMs }: CameraConfig): Int16Array {
  const noise = random(seed + 5);
  const samples = new Int16Array((loopMs ?? lengthMs) / 1000 * RATE);
  let turn = 0;
  let sinceKnock = 1;
  for (let i = 0; i < samples.length; i++) {
    const at = i / RATE * 1000;
    const changed = at >= sound.at && at < (sound.until ?? Infinity);
    turn += (changed && sound.change === "lower tone" ? 84 : 120) / RATE;
    sinceKnock += 1 / RATE;
    if (changed && sound.change === "knocking" && sinceKnock >= 1 / 8) sinceKnock = 0;
    const hum = Math.sin(2 * Math.PI * turn) + 0.4 * Math.sin(4 * Math.PI * turn) + 0.2 * Math.sin(8 * Math.PI * turn);
    const knock = Math.exp(-sinceKnock * 160) * Math.sin(2 * Math.PI * 900 * sinceKnock);
    samples[i] = 32767 * (0.1 * hum + 0.02 * (noise() * 2 - 1) + 0.6 * knock);
  }
  return samples;
}
