/** What a piece of sound is like, in numbers, for models that cannot take audio. It knows nothing about machines. */
export interface SoundPart { atMs: number; levelDb: number; toneHz: number; peakToAverage: number }

export function describeSound(samples: Int16Array, rate: number, windowMs = 250): SoundPart[] {
  const size = Math.floor(rate * windowMs / 1000);
  const parts: SoundPart[] = [];
  if (size < rate / 20) return parts;
  for (let start = 0; start + size <= samples.length; start += size) {
    const part = samples.subarray(start, start + size);
    let energy = 0;
    let peak = 0;
    for (const value of part) { energy += value * value; peak = Math.max(peak, Math.abs(value)); }
    const average = Math.sqrt(energy / size);
    parts.push({
      atMs: Math.round(start / rate * 1000), levelDb: Math.round(20 * Math.log10(Math.max(1, average) / 32768)),
      toneHz: strongestTone(part, rate), peakToAverage: Math.round(peak / Math.max(1, average) * 10) / 10,
    });
  }
  return parts;
}

/** Goertzel over the low tones, which is enough for a hum. */
function strongestTone(part: Int16Array, rate: number): number {
  let best = 0;
  let strongest = 0;
  // Every second or third sample is enough below 400 Hz.
  const step = Math.max(1, Math.floor(rate / 4000));
  for (let hz = 60; hz <= 400; hz += 4) {
    const turn = 2 * Math.cos(2 * Math.PI * hz * step / rate);
    let [a, b] = [0, 0];
    for (let i = 0; i < part.length; i += step) [a, b] = [part[i]! + turn * a - b, a];
    const power = a * a + b * b - turn * a * b;
    if (power > strongest) [best, strongest] = [hz, power];
  }
  return best;
}
