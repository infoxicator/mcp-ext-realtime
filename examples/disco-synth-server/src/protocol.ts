import { z } from "zod";
import { CHORD_SYMBOL, KEY_SYMBOL, NOTE_SYMBOL } from "./music.js";

export const CHANNEL_ID = "disco-synth-studio";
export const RESOURCE_URI = "ui://disco-synth/mcp-app.html";
export const STUDIO_TITLE = "Live 3D Disco Synth & Voice Jam Studio";
export const SAMPLE_PROMPT = "Switch to phaser organ, add tambourine, and play D minor 7 for two bars, then F major 7, then G7.";

export const drumPatterns = ["disco", "house", "funk", "halftime", "minimal"] as const;
export const bassPatterns = ["octave-disco", "funk-syncopated", "acid-16th", "walking"] as const;
export const chordPatterns = ["stabs", "pad", "offbeat-disco", "arpeggio"] as const;
export const chordTimbres = ["disco-synth", "phaser-organ", "electric-piano", "string-machine"] as const;
export const leadTimbres = ["brass-synth", "bell-arp", "retro-lead", "vocoder-hook"] as const;
export const visualThemes = ["neon-tunnel", "disco-ball", "starfield-grid", "laser-prism"] as const;
export const presetNames = ["classic-disco", "phaser-funk", "cosmic-italo", "minimal-breakdown"] as const;
export const grooveStems = ["drums", "tambourine", "bass", "chords", "lead"] as const;

const unit = z.number().min(0).max(1);
const quantize = z.enum(["immediate", "next-beat", "next-bar"]);
const actor = z.enum(["human", "agent"]);
const prompt = z.string().trim().min(1).max(500);
const clientTime = z.number().nonnegative();
const transport = z.strictObject({
  playing: z.boolean(), bpm: z.number().min(80).max(160), swing: z.number().min(0).max(0.4),
  key: z.string().regex(KEY_SYMBOL), style: z.enum(drumPatterns),
});
const bars = z.array(z.string().trim().regex(CHORD_SYMBOL)).length(4)
  .describe("One chord symbol per bar, exactly four bars. Example: [\"Dm7\", \"Dm7\", \"Fmaj7\", \"G7\"].");
const stem = z.strictObject({ enabled: z.boolean(), level: unit });
const mixStem = stem.extend({ solo: z.boolean() });
const stems = z.strictObject({
  drums: mixStem.extend({ pattern: z.enum(drumPatterns) }),
  tambourine: mixStem,
  bass: mixStem.extend({ pattern: z.enum(bassPatterns) }),
  chords: mixStem.extend({ pattern: z.enum(chordPatterns), timbre: z.enum(chordTimbres) }),
  lead: mixStem.extend({ timbre: z.enum(leadTimbres) }),
  fx: stem,
});
const stemPatch = z.strictObject({
  drums: stems.shape.drums.partial().optional(),
  tambourine: stems.shape.tambourine.partial().optional(),
  bass: stems.shape.bass.partial().optional(),
  chords: stems.shape.chords.partial().optional(),
  lead: stems.shape.lead.partial().optional(),
  fx: stems.shape.fx.partial().optional(),
});
const melody = z.strictObject({
  notes: z.array(z.union([z.number().int().min(0).max(127), z.string().regex(NOTE_SYMBOL)])).max(64)
    .describe("MIDI notes, note names with octave, or 'rest'. One entry per eighth note. An empty array restores the generative riff."),
  lyrics: z.string().trim().max(200).describe("Optional syllables that shape the vocoder hook's formants."),
});
const fx = z.strictObject({
  filterCutoffHz: z.number().min(80).max(18_000), filterResonance: z.number().min(0).max(18),
  phaserDepth: unit, reverbMix: unit, sidechainPump: unit,
});
const visuals = z.strictObject({
  theme: z.enum(visualThemes), palette: z.array(z.string().regex(/^#[0-9a-f]{6}$/i)).min(2).max(5), intensity: unit,
});

const patch = z.strictObject({
  transport: transport.partial().optional(),
  bars: bars.optional(),
  stems: stemPatch.optional(),
  melody: melody.partial().optional(),
  fx: fx.partial().optional(),
  visuals: visuals.partial().optional(),
  preset: z.enum(presetNames).optional(),
});
const commandOptions = { quantize: quantize.optional(), actor: actor.optional(), prompt: prompt.optional() };
export const applyPatchInput = patch.extend(commandOptions);
const stemOptions = { type: z.literal("synth:set_stem"), ...commandOptions };

export const clientMessage = z.union([
  z.strictObject({ type: z.literal("synth:sync"), clientTime: clientTime.optional() }),
  transport.partial().extend({ type: z.literal("synth:transport"), ...commandOptions }),
  z.strictObject({ type: z.literal("synth:set_chords"), bars, ...commandOptions }),
  stems.shape.drums.partial().extend({ ...stemOptions, stem: z.literal("drums") }),
  stems.shape.tambourine.partial().extend({ ...stemOptions, stem: z.literal("tambourine") }),
  stems.shape.bass.partial().extend({ ...stemOptions, stem: z.literal("bass") }),
  stems.shape.chords.partial().extend({ ...stemOptions, stem: z.literal("chords") }),
  stems.shape.lead.partial().extend({ ...stemOptions, stem: z.literal("lead") }),
  stems.shape.fx.partial().extend({ ...stemOptions, stem: z.literal("fx") }),
  melody.partial().extend({ type: z.literal("synth:set_melody"), ...commandOptions }),
  fx.partial().extend({ type: z.literal("synth:set_fx"), ...commandOptions }),
  visuals.partial().extend({ type: z.literal("synth:set_visuals"), ...commandOptions }),
  z.strictObject({ type: z.literal("synth:apply_preset"), preset: z.enum(presetNames), ...commandOptions }),
  applyPatchInput.extend({ type: z.literal("synth:patch") }),
]);

const arrangement = z.strictObject({ transport, bars, progressionStartBar: z.number().int().positive(), stems, melody, fx, visuals });
const queuedChange = z.strictObject({
  id: z.number().int(), targetTick: z.number().int(), quantize, summary: z.string(), actor,
});
const clock = z.strictObject({
  type: z.literal("synth:clock"),
  timestamp: z.number(), stepAt: z.number(), nextStepAt: z.number().nullable(),
  tick: z.number().int().nonnegative(), bar: z.number().int().positive(), beat: z.number().int().min(1).max(4),
  step: z.number().int().min(0).max(15), chord: z.string(), playing: z.boolean(),
  bpm: transport.shape.bpm, swing: transport.shape.swing, clientTime: clientTime.optional(),
});
const event = z.strictObject({
  type: z.literal("synth:event"), id: z.number().int(), timestamp: z.number(), actor,
  event: z.enum(["voice.prompt", "agent.patch", "human.patch"]), summary: z.string(),
  intent: patch.extend({ prompt: prompt.optional(), quantize, targetTick: z.number().int() }),
});
export const serverMessage = z.discriminatedUnion("type", [
  clock,
  z.strictObject({ type: z.literal("synth:state"), revision: z.number().int(), snapshot: z.boolean(),
    patch: arrangement.partial(), pending: z.array(queuedChange) }),
  event,
  z.strictObject({ type: z.literal("synth:error"), message: z.string() }),
]);

/** Name the bad field, using the union branch that the command was aimed at. */
export function describeInvalidCommand(error: z.ZodError): string {
  const [issue] = error.issues;
  const branches = issue.code === "invalid_union" ? issue.errors : [error.issues];
  const intended = branches.filter((issues) => !issues.some(({ path }) => path[0] === "type" || path[0] === "stem"));
  const issues = intended.sort((a, b) => a.length - b.length)[0];
  if (!issues) return "Unknown command type or stem. Check the advertised message schema.";
  return issues.slice(0, 3).map(({ path, message }) => path.length ? `${path.join(".")}: ${message}` : message).join("; ");
}

export const clientMessageSchema = z.toJSONSchema(clientMessage, { io: "input" }) as Record<string, unknown>;
export const serverMessageSchema = z.toJSONSchema(serverMessage) as Record<string, unknown>;

export type Arrangement = z.infer<typeof arrangement>;
export type SynthPatch = z.infer<typeof patch>;
export type PatchInput = z.infer<typeof applyPatchInput>;
export type SynthCommand = z.infer<typeof clientMessage>;
export type SynthMessage = z.infer<typeof serverMessage>;
export type SynthClock = z.infer<typeof clock>;
export type SynthEvent = z.infer<typeof event>;
export type QueuedChange = z.infer<typeof queuedChange>;

export function commandToPatch(command: Exclude<SynthCommand, { type: "synth:sync" }>): PatchInput {
  const { type, actor, quantize, prompt } = command;
  const options = { actor, quantize, prompt };
  switch (type) {
    case "synth:transport": {
      const { playing, bpm, swing, key, style } = command;
      return { ...options, transport: { playing, bpm, swing, key, style } };
    }
    case "synth:set_chords": return { ...options, bars: command.bars };
    case "synth:set_stem": {
      const { type: _, actor: _actor, quantize: _quantize, prompt: _prompt, stem, ...settings } = command;
      return { ...options, stems: { [stem]: settings } };
    }
    case "synth:set_melody": return { ...options, melody: { notes: command.notes, lyrics: command.lyrics } };
    case "synth:set_fx": {
      const { filterCutoffHz, filterResonance, phaserDepth, reverbMix, sidechainPump } = command;
      return { ...options, fx: { filterCutoffHz, filterResonance, phaserDepth, reverbMix, sidechainPump } };
    }
    case "synth:set_visuals":
      return { ...options, visuals: { theme: command.theme, palette: command.palette, intensity: command.intensity } };
    case "synth:apply_preset": return { ...options, preset: command.preset };
    case "synth:patch": {
      const { type: _, ...input } = command;
      return input;
    }
  }
}
