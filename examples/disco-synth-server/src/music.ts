const pitches = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 } as const;
const chordIntervals: Record<string, readonly number[]> = {
  "": [0, 4, 7], maj: [0, 4, 7], m: [0, 3, 7],
  "7": [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10],
  "6": [0, 4, 7, 9], m6: [0, 3, 7, 9], "9": [0, 4, 7, 10, 14],
  maj9: [0, 4, 7, 11, 14], m9: [0, 3, 7, 10, 14],
  dim: [0, 3, 6], dim7: [0, 3, 6, 9], m7b5: [0, 3, 6, 10],
  aug: [0, 4, 8], sus2: [0, 2, 7], sus4: [0, 5, 7],
};

export const CHORD_SYMBOL = /^[A-Ga-g][#b♯♭]?(?:maj9|maj7|maj|m7b5|m9|m7|m6|m|dim7|dim|aug|sus2|sus4|[679]|M[79]|Δ[79])?$/;
export const KEY_SYMBOL = /^[A-Ga-g][#b♯♭]?m?$/;
export const NOTE_SYMBOL = /^(?:[A-Ga-g][#b♯♭]?[0-8]|rest)$/;

function pitchClass(letter: string, accidental: string): number {
  const offset = accidental === "#" || accidental === "♯" ? 1 : accidental === "b" || accidental === "♭" ? -1 : 0;
  return (pitches[letter.toUpperCase() as keyof typeof pitches] + offset + 12) % 12;
}

export function parseChord(symbol: string) {
  const value = symbol.trim();
  if (!CHORD_SYMBOL.test(value)) return null;
  const [, letter, accidental, suffix] = /^([A-Ga-g])([#b♯♭]?)(.*)$/.exec(value)!;
  const quality = suffix.replace(/^[MΔ]/, "maj");
  const rootName = letter.toUpperCase() + accidental.replace("♯", "#").replace("♭", "b");
  return { symbol: rootName + quality, rootName, root: pitchClass(letter, accidental), intervals: chordIntervals[quality] };
}

export function noteToMidi(note: string | number): number | null {
  if (typeof note === "number") return note;
  const match = /^([A-Ga-g])([#b♯♭]?)([0-8])$/.exec(note);
  if (!match) return null;
  const [, letter, accidental, octave] = match;
  const offset = accidental === "#" || accidental === "♯" ? 1 : accidental === "b" || accidental === "♭" ? -1 : 0;
  return (Number(octave) + 1) * 12 + pitches[letter.toUpperCase() as keyof typeof pitches] + offset;
}

export function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

export const STEPS_PER_BAR = 16;
export const STEPS_PER_BEAT = 4;

export function position(tick: number) {
  const step = tick % STEPS_PER_BAR;
  return { bar: Math.floor(tick / STEPS_PER_BAR) + 1, beat: Math.floor(step / STEPS_PER_BEAT) + 1, step };
}

export function stepDurationMs(tick: number, bpm: number, swing: number): number {
  return 15_000 / bpm * (1 + (tick % 2 === 0 ? swing : -swing));
}
