import { parseChord } from "./music.js";
import type { Arrangement, PatchInput, SynthPatch } from "./protocol.js";

export const defaultArrangement: Arrangement = {
  transport: { playing: false, bpm: 120, swing: 0.06, key: "Dm", style: "disco" },
  bars: ["Dm7", "Dm7", "Fmaj7", "G7"],
  progressionStartBar: 1,
  stems: {
    drums: { enabled: true, solo: false, level: 0.85, pattern: "disco" },
    tambourine: { enabled: false, solo: false, level: 0.42 },
    bass: { enabled: true, solo: false, level: 0.72, pattern: "octave-disco" },
    chords: { enabled: true, solo: false, level: 0.64, pattern: "offbeat-disco", timbre: "disco-synth" },
    lead: { enabled: false, solo: false, level: 0.50, timbre: "brass-synth" },
    fx: { enabled: true, level: 0.9 },
  },
  melody: { notes: [], lyrics: "" },
  fx: { filterCutoffHz: 10_000, filterResonance: 0.6, phaserDepth: 0.60, reverbMix: 0.18, sidechainPump: 0.40 },
  visuals: { theme: "neon-tunnel", palette: ["#ad64ff", "#fd438a", "#55edff"], intensity: 0.82 },
};

const presets: Record<NonNullable<SynthPatch["preset"]>, SynthPatch> = {
  "classic-disco": {},
  "phaser-funk": {
    transport: { bpm: 112, swing: 0.21 }, bars: ["Am7", "Dm7", "Fmaj7", "E7"],
    stems: { drums: { pattern: "funk" }, tambourine: { enabled: true }, bass: { pattern: "funk-syncopated" },
      chords: { timbre: "phaser-organ", pattern: "stabs" } },
    fx: { phaserDepth: 0.86, filterCutoffHz: 7500 },
    visuals: { theme: "disco-ball", palette: ["#ffc977", "#ff65b1", "#ad88ff"] },
  },
  "cosmic-italo": {
    transport: { bpm: 132, swing: 0.02 }, bars: ["Cm7", "Abmaj7", "Ebmaj7", "Bb7"],
    stems: { drums: { pattern: "house" }, bass: { pattern: "acid-16th" },
      chords: { timbre: "string-machine", pattern: "pad" }, lead: { enabled: true, timbre: "bell-arp" } },
    fx: { reverbMix: 0.35, sidechainPump: 0.63 },
    visuals: { theme: "starfield-grid", palette: ["#729cff", "#59ffb8", "#fb69df"] },
  },
  "minimal-breakdown": {
    transport: { bpm: 104, swing: 0.12 }, bars: ["Em7", "Em7", "Cmaj7", "Bm7"],
    stems: { drums: { pattern: "minimal" }, bass: { enabled: false },
      chords: { timbre: "electric-piano", pattern: "pad", level: 0.55 } },
    fx: { filterCutoffHz: 3300, reverbMix: 0.3 },
    visuals: { theme: "laser-prism", palette: ["#85fff4", "#6683ff", "#d8ff99"], intensity: 0.55 },
  },
};

function merge<T extends object>(current: T, patch?: Partial<T>): T {
  const entries = Object.entries(patch ?? {}).filter(([, value]) => value !== undefined);
  return entries.length ? { ...current, ...Object.fromEntries(entries) } : current;
}

export function applyArrangement(current: Arrangement, patch: SynthPatch, bar: number): Arrangement {
  const preset = patch.preset && presets[patch.preset];
  if (preset) {
    current = applyArrangement({
      ...defaultArrangement,
      transport: { ...defaultArrangement.transport, playing: current.transport.playing },
    }, { bars: defaultArrangement.bars, ...preset }, bar);
  }
  let transport = merge(current.transport, patch.transport);
  const drumPattern = patch.stems?.drums?.pattern ?? patch.transport?.style;
  if (drumPattern && drumPattern !== transport.style) transport = { ...transport, style: drumPattern };
  const bars = patch.bars?.map((chord) => parseChord(chord)!.symbol) ?? current.bars;
  if (patch.bars && !patch.transport?.key) {
    const chord = parseChord(bars[0])!;
    transport = { ...transport, key: chord.rootName + (chord.intervals[1] === 3 ? "m" : "") };
  }
  const stems = patch.stems || drumPattern ? {
    drums: merge(current.stems.drums, { ...patch.stems?.drums, pattern: drumPattern }),
    tambourine: merge(current.stems.tambourine, patch.stems?.tambourine),
    bass: merge(current.stems.bass, patch.stems?.bass),
    chords: merge(current.stems.chords, patch.stems?.chords),
    lead: merge(current.stems.lead, patch.stems?.lead),
    fx: merge(current.stems.fx, patch.stems?.fx),
  } : current.stems;
  return {
    transport, bars, progressionStartBar: patch.bars ? bar : current.progressionStartBar,
    stems, melody: merge(current.melody, patch.melody), fx: merge(current.fx, patch.fx),
    visuals: merge(current.visuals, patch.visuals),
  };
}

export function activeChord(arrangement: Arrangement, bar: number): string {
  return arrangement.bars[(bar - arrangement.progressionStartBar) % arrangement.bars.length];
}

export function summarizePatch(patch: PatchInput): string {
  const changes = [];
  if (patch.preset) changes.push(`${patch.preset.replaceAll("-", " ")} preset`);
  if (patch.transport?.playing !== undefined) changes.push(patch.transport.playing ? "play" : "pause");
  if (patch.transport?.bpm !== undefined) changes.push(`${patch.transport.bpm} BPM`);
  if (patch.transport?.swing !== undefined) changes.push(`${Math.round(patch.transport.swing * 100)}% swing`);
  if (patch.transport?.key) changes.push(`${patch.transport.key} key`);
  if (patch.transport?.style) changes.push(`${patch.transport.style} groove`);
  if (patch.bars) changes.push(patch.bars.join(" / "));
  for (const [name, settings] of Object.entries(patch.stems ?? {})) {
    if (!settings) continue;
    const parts = [];
    if ("timbre" in settings && settings.timbre) parts.push(settings.timbre);
    if ("pattern" in settings && settings.pattern) parts.push(settings.pattern);
    if (settings.enabled !== undefined) parts.push(settings.enabled ? "on" : "muted");
    if ("solo" in settings && settings.solo !== undefined) parts.push(settings.solo ? "solo" : "unsolo");
    if (settings.level !== undefined) parts.push(`${Math.round(settings.level * 100)}%`);
    if (parts.length) changes.push(`${name} ${parts.join(" ")}`);
  }
  if (patch.melody && Object.values(patch.melody).some((value) => value !== undefined)) changes.push("melody");
  if (patch.fx && Object.values(patch.fx).some((value) => value !== undefined)) changes.push("effects");
  if (patch.visuals && Object.values(patch.visuals).some((value) => value !== undefined)) changes.push(patch.visuals.theme ?? "visuals");
  return changes.join(" · ");
}
