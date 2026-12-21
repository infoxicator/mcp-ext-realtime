import { parseChord } from "@mcp-realtime/disco-synth-server/music";
import {
  applyPatchInput, bassPatterns, chordPatterns, chordTimbres, drumPatterns, leadTimbres,
  presetNames, visualThemes, type PatchInput,
} from "@mcp-realtime/disco-synth-server/protocol";

const spokenQualities: Record<string, string> = {
  "major 7": "maj7", "major seven": "maj7", "minor 7": "m7", "minor seven": "m7",
  "dominant 7": "7", "dominant seven": "7", major: "", minor: "m", seven: "7", "7": "7",
};
const counts: Record<string, number> = { one: 1, two: 2, three: 3, four: 4 };
const chordPhrase = /\b([A-G])(?:\s*(sharp|flat)|([#b♯♭]))?(?:\s+(major\s+(?:7|seven)|minor\s+(?:7|seven)|dominant\s+(?:7|seven)|major|minor|seven|7(?!\s*(?:bars?|times|bpm)\b))|(maj[79]|m7b5|m[679]?|dim7?|sus[24]|aug|[679]))?(?![\w♯♭#])(?:\s+for\s+(one|two|three|four|[1-4])\s+bars?)?/gi;

function progression(prompt: string): string[] | undefined {
  const keyless = prompt.replace(/\b(?:in|key of)\s+[A-G](?:[#b♯♭])?\s+(?:major|minor)\b/gi, "");
  const bars: string[] = [];
  for (const match of keyless.matchAll(chordPhrase)) {
    const [phrase, letter, spokenAccidental, accidental, spokenQuality, symbolQuality, duration] = match;
    const rootOnly = !spokenAccidental && !accidental && !spokenQuality && !symbolQuality && !duration;
    if (rootOnly && letter === "a") continue;
    if (rootOnly && letter === letter.toLowerCase() && !/\b(?:to|then|chords?|progression)\s*$/i.test(keyless.slice(0, match.index))) continue;
    // Avoid treating the B in "B flat" or the word "a" in "a minor adjustment" as independent notes.
    if (!duration && /^a\s+(?:minor|major)$/i.test(phrase) && !/\b(?:to|then|chords?|progression|play)\s*$/i.test(keyless.slice(0, match.index))) continue;
    const alt = accidental ?? (spokenAccidental?.toLowerCase() === "flat" ? "b" : spokenAccidental ? "#" : "");
    const quality = spokenQuality ? spokenQualities[spokenQuality.toLowerCase().replace(/\s+/g, " ")] : symbolQuality?.toLowerCase() ?? "";
    const chord = parseChord(letter + alt + quality);
    if (!chord) continue;
    const repeats = duration ? counts[duration.toLowerCase()] ?? Number(duration) : 1;
    for (let i = 0; i < repeats; i += 1) bars.push(chord.symbol);
  }
  if (!bars.length) return undefined;
  return Array.from({ length: 4 }, (_, index) => bars[index % bars.length]);
}

function choice<T extends string>(prompt: string, values: readonly T[]): T | undefined {
  return values.find((value) => prompt.includes(value.replaceAll("-", " ")));
}

function stemToggle(prompt: string, name: string): boolean | undefined {
  const action = prompt.match(new RegExp(`\\b(turn off|turn on|mute|unmute|remove|drop|add|layer|enable)\\s+(?:the\\s+|a\\s+)?(?:[\\w-]+\\s+){0,3}?(?:${name})\\b`));
  if (!action) return undefined;
  return !["turn off", "mute", "remove", "drop"].includes(action[1]);
}

export function discoPromptToPatch(prompt: string): PatchInput | undefined {
  const lower = prompt.toLowerCase().replace(/[-–—]/g, " ");
  const tempo = lower.match(/\b(\d{2,3}(?:\.\d+)?)\s*bpm\b|\b(?:tempo|bpm)\s+(?:to\s+)?(\d{2,3}(?:\.\d+)?)\b/);
  const swing = lower.match(/\b(\d{1,2})\s*%\s*swing\b|\bswing\s+(?:to\s+)?(\d{1,2})\s*%/);
  const key = prompt.match(/\b(?:in|key of)\s+([A-G][#b♯♭]?)\s+(major|minor)\b/i);
  const bpm = tempo ? Math.max(80, Math.min(160, Number(tempo[1] ?? tempo[2]))) : undefined;
  const playing = /^(?:please\s+)?(?:pause|stop)(?:\s+(?:the\s+)?(?:groove|music|track|transport|playback))?[.!]?$/i.test(prompt.trim()) ? false
    : /^(?:please\s+)?(?:play|start|resume)(?:\s+(?:(?:the|a|some)\s+)?(?:\w+\s+)?(?:groove|music|track|transport|playback|beat))?(?:\s+at\s+\d{2,3}(?:\.\d+)?\s*bpm)?[.!]?$/i.test(prompt.trim()) ? true : undefined;
  const style = drumPatterns.find((pattern) => new RegExp(`\\b${pattern}\\s+(?:feel|groove|drums|beat|rhythm)\\b`).test(lower));
  const preset = choice(lower, presetNames);
  const theme = choice(lower, visualThemes);
  const bars = progression(prompt);
  const chordTimbre = choice(lower, chordTimbres) ?? (/\brhodes\b/.test(lower) ? "electric-piano" : undefined);
  const chordPattern = choice(lower, chordPatterns);
  const bassPattern = choice(lower, bassPatterns) ?? (/\b(?:octave|slap)\s+bass/.test(lower) ? "octave-disco"
    : /\bfunky?\s+bass/.test(lower) ? "funk-syncopated" : /\bacid\s+bass/.test(lower) ? "acid-16th" : undefined);
  const lyric = prompt.match(/\b(?:sing|lyrics?)\s+["“]([^"”]+)["”]/i)?.[1];
  const leadTimbre = choice(lower, leadTimbres) ?? (/\b(?:vocal hook|vocal stab|vocoder)\b/.test(lower) || lyric ? "vocoder-hook" : undefined);

  const transport: NonNullable<PatchInput["transport"]> = {};
  const stems: NonNullable<PatchInput["stems"]> = {};
  if (bpm !== undefined) transport.bpm = bpm;
  if (swing) transport.swing = Math.min(0.4, Number(swing[1] ?? swing[2]) / 100);
  if (playing !== undefined) transport.playing = playing;
  if (style) transport.style = style;
  if (key) transport.key = key[1][0].toUpperCase() + key[1].slice(1) + (key[2].toLowerCase() === "minor" ? "m" : "");

  const drums = stemToggle(lower, "drums|kick");
  const tambourine = stemToggle(lower, "tambourine");
  const bass = stemToggle(lower, "bass(?:line)?");
  const chords = stemToggle(lower, "chords|organ|piano|synth(?!\\s+(?:lead|hook|bass))|strings");
  const lead = stemToggle(lower, "lead|hook|vocals?");
  if (drums !== undefined) stems.drums = { enabled: drums };
  if (tambourine !== undefined || /\band\s+tambourine\b/.test(lower)) stems.tambourine = { enabled: tambourine ?? true };
  if (bassPattern || bass !== undefined) stems.bass = { enabled: bass ?? true, ...(bassPattern && { pattern: bassPattern }) };
  if (chordTimbre || chordPattern || chords !== undefined) stems.chords = {
    enabled: chords ?? true, ...(chordTimbre && { timbre: chordTimbre }), ...(chordPattern && { pattern: chordPattern }),
  };
  if (leadTimbre || lead !== undefined) stems.lead = { enabled: lead ?? true, ...(leadTimbre && { timbre: leadTimbre }) };

  const patch: PatchInput = {
    ...(Object.keys(transport).length && { transport }), ...(Object.keys(stems).length && { stems }),
    ...(preset && { preset }), ...(theme && { visuals: { theme } }), ...(bars && { bars }),
    ...(lyric && { melody: { lyrics: lyric.slice(0, 200) } }),
  };
  if (!Object.keys(patch).length) return undefined;
  const quantize = /\b(?:immediately|right now)\b/.test(lower) ? "immediate"
    : /\bnext bar\b|^drop\b/.test(lower) || bars || preset ? "next-bar"
    : /\bnext beat\b/.test(lower) ? "next-beat" : undefined;
  return applyPatchInput.parse({ ...patch, quantize, prompt: prompt.trim().slice(0, 500), actor: "agent" });
}
