import { activeChord } from "./arrangement.js";
import { parseChord, position } from "./music.js";
import { grooveStems, type Arrangement } from "./protocol.js";
import { bassGrooves, chordRhythms, drumGrooves, leadNote } from "./rhythm.js";

export type Performance = { tick: number; playing: boolean; energy: number; arrangement: Arrangement };

// Derive every cue from the audio playhead, including after a dropped frame or a tab suspension.
export function cues({ tick, playing, arrangement, energy }: Performance, still: boolean) {
  const { stems } = arrangement;
  const solo = grooveStems.some(name => stems[name].solo);
  function level(name: typeof grooveStems[number]) {
    const stem = stems[name];
    return playing && !still && stem.enabled && (!solo || stem.solo) ? stem.level : 0;
  }
  const chord = parseChord(activeChord(arrangement, position(tick).bar) ?? arrangement.bars[0])!;
  const drums = drumGrooves[stems.drums.pattern];
  const chords = chordRhythms[stems.chords.pattern];
  function pulse(steps: number[], decay = 1.5) {
    const age = Math.min(...steps.map(step => (tick % 16 + 16 - step) % 16));
    return Math.exp(-age / decay);
  }
  const eighth = Math.floor(tick / 2) * 2;
  const note = leadNote(arrangement, eighth, chord);
  return {
    beat: still ? 0 : tick / 4,
    root: still ? 0 : chord.root,
    kick: level("drums") * pulse(drums.kick),
    clap: level("drums") * pulse(drums.clap),
    bass: level("bass") * pulse(bassGrooves[stems.bass.pattern].map(hit => hit[0]), 1.1),
    wash: level("chords") * pulse(chords.steps, chords.gate),
    sparkle: level("tambourine") * pulse([2,6,10,14]),
    lead: note == null ? 0 : level("lead") * Math.exp(eighth - tick),
    haze: stems.fx.enabled ? stems.fx.level * arrangement.fx.reverbMix : 0,
    energy: still || !playing ? 0 : energy,
  };
}
