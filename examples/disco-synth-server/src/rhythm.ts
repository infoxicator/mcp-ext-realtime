import { noteToMidi, parseChord } from "./music.js";
import type { Arrangement } from "./protocol.js";

export const drumGrooves: Record<Arrangement["stems"]["drums"]["pattern"], {
  kick: number[]; clap: number[]; closed: number[]; open: number[];
}> = {
  disco: { kick: [0, 4, 8, 12], clap: [4, 12], closed: [0, 3, 4, 7, 8, 11, 12, 15], open: [2, 6, 10, 14] },
  house: { kick: [0, 4, 8, 12], clap: [4, 12], closed: [3, 7, 11, 15], open: [2, 6, 10, 14] },
  funk: { kick: [0, 4, 7, 8, 12, 14], clap: [4, 12], closed: [0, 1, 3, 5, 6, 9, 11, 13, 15], open: [2, 10] },
  halftime: { kick: [0, 6, 10, 14], clap: [8], closed: [0, 2, 4, 7, 8, 10, 12, 15], open: [6, 14] },
  minimal: { kick: [0, 8, 12], clap: [12], closed: [4, 10, 15], open: [6] },
};

// Each slot pairs a sixteenth-note step with a tuple of scale offset and gate length.
export const bassGrooves: Record<Arrangement["stems"]["bass"]["pattern"], Array<[number, number, number]>> = {
  "octave-disco": [[0, 0, 1.65], [2, 12, 1.2], [4, 0, 1.5], [6, 12, 1.15], [8, 0, 1.6], [10, 12, 1.2], [12, 0, 1.6], [14, 7, 0.9], [15, 12, 0.8]],
  "funk-syncopated": [[0, 0, 1.6], [3, 12, 0.8], [5, 7, 1.35], [7, 0, 0.85], [8, 12, 1.5], [11, 0, 0.8], [13, 7, 1.4], [15, 12, 0.75]],
  "acid-16th": Array.from({ length: 16 }, (_, step) => [step, [0, 0, 12, 0, 7, 0, 12, 7][step % 8], step % 4 === 3 ? 0.96 : 0.57]),
  walking: [[0, 0, 3.4], [4, 7, 3.2], [8, 12, 3.3], [12, 7, 2.4], [15, 10, 0.75]],
};

export const chordRhythms: Record<Arrangement["stems"]["chords"]["pattern"], { steps: number[]; gate: number }> = {
  stabs: { steps: [0, 3, 6, 8, 11, 14], gate: 1.25 },
  pad: { steps: [0], gate: 15.4 },
  "offbeat-disco": { steps: [2, 6, 10, 14], gate: 1.60 },
  arpeggio: { steps: [0, 2, 4, 6, 8, 10, 12, 14], gate: 1.45 },
};

export function leadNote(arrangement: Arrangement, tick: number, chord: NonNullable<ReturnType<typeof parseChord>>): number | null {
  if (tick % 2 !== 0) return null;
  const { notes } = arrangement.melody;
  if (notes.length) {
    const offset = (arrangement.progressionStartBar - 1) * 16;
    return noteToMidi(notes[Math.floor((tick - offset) / 2) % notes.length]);
  }
  const step = tick % 16;
  if (![0, 4, 6, 10, 14].includes(step)) return null;
  const key = parseChord(arrangement.transport.key) ?? chord;
  const tonic = 60 + key.root;
  const chordTone = 60 + chord.root + chord.intervals[Math.floor(step / 4) % chord.intervals.length];
  return [tonic + 12, chordTone + 12, chordTone + 5, tonic + 7, chordTone + 12][[0, 4, 6, 10, 14].indexOf(step)];
}
