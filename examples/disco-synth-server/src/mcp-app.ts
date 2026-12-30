import { App } from "@modelcontextprotocol/ext-apps";
import { RealtimeAppClient } from "@mcp-realtime/ext-realtime/app-bridge";
import { activeChord, defaultArrangement } from "./arrangement.js";
import { DiscoAudio, StudioClock } from "./audio.js";
import { parseChord, position } from "./music.js";
import {
  bassPatterns, SOURCE_ID, chordPatterns, chordTimbres, clientMessage, drumPatterns, grooveStems, leadTimbres,
  presetNames, serverMessage, STUDIO_TITLE, visualThemes,
  type Arrangement, type QueuedChange, type SynthEvent,
} from "./protocol.js";
import { DiscoVisualizer } from "./visualizer.js";
import "./styles.css";

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function title(value: string): string {
  return value.split("-").map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
}

function optionList(select: HTMLSelectElement, values: readonly string[], label?: string): HTMLSelectElement {
  if (label) select.setAttribute("aria-label", label);
  for (const value of values) select.add(new Option(title(value), value));
  return select;
}

const app = new App({ name: STUDIO_TITLE, version: "0.1.0" }, {}, { autoResize: false });
const source = new RealtimeAppClient();
const clock = new StudioClock();
const audio = new DiscoAudio(clock);
const connection = element("connection");
const play = element<HTMLButtonElement>("play");
const volume = element<HTMLInputElement>("volume");
const bpm = element<HTMLInputElement>("bpm");
const theme = optionList(element<HTMLSelectElement>("theme"), visualThemes);
const preset = element<HTMLSelectElement>("preset");
preset.add(new Option("Choose a preset", ""));
optionList(preset, presetNames);
const applyChords = element<HTMLButtonElement>("apply-chords");
const notice = element("notice");
const events = new Map<string, SynthEvent>();
const stepLeds = Array.from({ length: 16 }, () => element("steps").appendChild(document.createElement("i")));
const chordInputs = Array.from({ length: 4 }, (_, index) => {
  const input = document.createElement("input");
  input.setAttribute("aria-label", `Chord for bar ${index + 1}`);
  input.autocomplete = "off";
  input.spellcheck = false;
  input.maxLength = 12;
  input.addEventListener("input", () => { applyChords.hidden = false; });
  return element("chords").appendChild(input);
});

let arrangement = defaultArrangement;
let connectionId: string | undefined;
let connected = false;
let hasSnapshot = false;
let revision = -1;
let lastStep = -1;
let busy = false;
let pending: QueuedChange[] = [];
let voiceAudioAvailable = false;
let stopVoiceCapture: (() => void) | undefined;
const CHATGPT_ORIGIN = "https://chatgpt.com";

function announceVoiceAudio(available: boolean): void {
  if (available === voiceAudioAvailable) return;
  voiceAudioAvailable = available;
  if (!available) stopVoiceCapture?.();
  window.top?.postMessage({
    __mcpRealtime: true, type: "realtime/app-audio-ready", connectionId, available,
  }, CHATGPT_ORIGIN);
}

function onVoiceAudioRequest({ data, source: sender, origin, ports }: MessageEvent): void {
  const [port] = ports;
  if (sender !== window.top || origin !== CHATGPT_ORIGIN || data?.__mcpRealtime !== true
    || data.type !== "realtime/app-audio-start" || data.connectionId !== connectionId || !port) return;
  stopVoiceCapture?.();
  const disconnect = voiceAudioAvailable && audio.capture((samples, sampleRate) => {
    port.postMessage({ samples, sampleRate }, [samples.buffer]);
  });
  if (!disconnect) {
    port.postMessage(null);
    port.close();
    return;
  }
  const stop = () => {
    if (stopVoiceCapture !== stop) return;
    stopVoiceCapture = undefined;
    disconnect();
    port.postMessage(null);
    port.close();
  };
  stopVoiceCapture = stop;
  port.onmessage = stop;
  port.addEventListener("close", stop, { once: true });
}

function showNotice(message = ""): void {
  notice.textContent = message;
  notice.hidden = !message;
}

function send(command: unknown): void {
  if (!connected || !hasSnapshot) return;
  const parsed = clientMessage.safeParse(command);
  if (parsed.success) {
    showNotice();
    source.sendApp(parsed.data);
  } else {
    showNotice("Check the control value and try again.");
  }
}

const stemControls = [...grooveStems, "fx" as const].map((name) => {
  const group = document.createElement("div");
  group.className = "stem";
  const buttons = group.appendChild(document.createElement("div"));
  const label = name === "fx" ? "FX" : title(name);
  const mute = buttons.appendChild(document.createElement("button"));
  mute.className = "stem-mute";
  mute.type = "button";
  mute.textContent = label;
  mute.setAttribute("aria-label", `Mute ${label}`);
  mute.addEventListener("click", () => send({ type: "synth:set_stem", stem: name, enabled: !arrangement.stems[name].enabled }));
  const solo = name === "fx" ? undefined : buttons.appendChild(document.createElement("button"));
  if (solo && name !== "fx") {
    solo.className = "stem-solo";
    solo.type = "button";
    solo.textContent = "S";
    solo.setAttribute("aria-label", `Solo ${label}`);
    solo.addEventListener("click", () => send({ type: "synth:set_stem", stem: name, solo: !arrangement.stems[name].solo }));
  }
  const level = group.appendChild(document.createElement("input"));
  level.type = "range";
  level.min = "0";
  level.max = "1";
  level.step = "0.01";
  level.setAttribute("aria-label", `${label} level`);
  level.addEventListener("change", () => send({ type: "synth:set_stem", stem: name, level: Number(level.value) }));
  const options = group.appendChild(document.createElement("section"));
  options.className = "stem-selects";
  function mode(field: "pattern" | "timbre", choices: readonly string[]): HTMLSelectElement {
    const select = optionList(document.createElement("select"), choices, `${label} ${field}`);
    select.addEventListener("change", () => send({ type: "synth:set_stem", stem: name, [field]: select.value }));
    return options.appendChild(select);
  }
  const pattern = name === "drums" ? mode("pattern", drumPatterns)
    : name === "bass" ? mode("pattern", bassPatterns) : name === "chords" ? mode("pattern", chordPatterns) : undefined;
  const timbre = name === "chords" ? mode("timbre", chordTimbres) : name === "lead" ? mode("timbre", leadTimbres) : undefined;
  if (!pattern && !timbre) options.remove();
  element("stems").append(group);
  return { name, mute, solo, level, pattern, timbre };
});

function renderTransport(): void {
  const ready = connected && hasSnapshot;
  connection.textContent = connected ? "Host linked" : connectionId ? "Disconnected" : "Awaiting host";
  connection.dataset.open = String(connected);
  const { playing } = arrangement.transport;
  announceVoiceAudio(ready && audio.unlocked);
  element("play-label").textContent = busy ? "Starting…" : audio.unlocked ? (playing ? "Pause" : "Play Groove") : "Start Audio";
  play.querySelector(".play-icon")!.textContent = playing && audio.unlocked ? "❚❚" : "▶";
  element("stage-status").textContent = ready ? (playing ? (audio.unlocked ? "PLAYING" : "AUDIO LOCKED") : "PAUSED") : "AWAITING TRANSPORT";
  play.disabled = !ready || busy;
  for (const control of [bpm, theme, preset, applyChords, ...chordInputs]) control.disabled = !ready;
  for (const { mute, solo, level, pattern, timbre } of stemControls) {
    for (const control of [mute, solo, level, pattern, timbre]) if (control) control.disabled = !ready;
  }
}

function renderArrangement(): void {
  const { transport, stems, visuals } = arrangement;
  if (document.activeElement !== bpm) bpm.value = String(transport.bpm);
  theme.value = visuals.theme;
  element("theme-label").textContent = title(visuals.theme);
  element("palette").replaceChildren(...visuals.palette.map((color) => {
    const swatch = document.createElement("span");
    swatch.style.setProperty("--swatch", color);
    return swatch;
  }));
  element("key").textContent = transport.key.endsWith("m") ? `${transport.key.slice(0, -1)} minor` : `${transport.key} major`;
  if (applyChords.hidden) chordInputs.forEach((input, index) => { input.value = arrangement.bars[index]; });
  for (const { name, mute, solo, level, pattern, timbre } of stemControls) {
    const stem = stems[name];
    mute.setAttribute("aria-pressed", String(!stem.enabled));
    if (solo && "solo" in stem) solo.setAttribute("aria-pressed", String(stem.solo));
    if (document.activeElement !== level) level.value = String(stem.level);
    if (pattern && "pattern" in stem) pattern.value = stem.pattern;
    if (timbre && "timbre" in stem) timbre.value = stem.timbre;
  }
  const next = [...pending].sort((a, b) => a.targetTick - b.targetTick)[0];
  const queue = element("queue");
  if (next) {
    const { bar, beat } = position(next.targetTick);
    queue.textContent = `${pending.length} queued · bar ${bar} / beat ${beat}`;
    queue.title = next.summary;
  } else {
    queue.textContent = "No queued changes";
    queue.removeAttribute("title");
  }
  renderTransport();
}

function syncDeck(tick: number): void {
  const step = Math.floor(tick);
  if (lastStep === step) return;
  lastStep = step;
  const musical = position(step);
  element("position").textContent = `BAR ${String(musical.bar).padStart(2, "0")} · BEAT ${musical.beat}`;
  for (const [index, led] of stepLeds.entries()) led.classList.toggle("active", index === musical.step);
  const active = (musical.bar - arrangement.progressionStartBar) % 4;
  chordInputs.forEach((input, index) => input.classList.toggle("active", index === active));
  element("current-chord").textContent = active >= 0 ? activeChord(arrangement, musical.bar) : clock.clock?.chord ?? arrangement.bars[0];
}

function renderEvent(event: SynthEvent): void {
  const key = `${event.id}:${event.event}`;
  if (events.has(key)) return;
  events.set(key, event);
  const log = element("events");
  const entry = document.createElement("pre");
  entry.textContent = JSON.stringify({ event: event.event, timestamp: new Date(event.timestamp).toISOString(),
    actor: event.actor, summary: event.summary, intent: event.intent }, null, 2);
  log.prepend(entry);
  if (events.size > 24) {
    events.delete(events.keys().next().value!);
    log.lastElementChild?.remove();
  }
  log.scrollTop = 0;
  element("event-empty").hidden = true;
}

const visualizer = new DiscoVisualizer(element<HTMLCanvasElement>("visualizer"), () => ({
  tick: clock.visualTick(), playing: Boolean(clock.clock?.playing), energy: audio.energy(), arrangement,
}), syncDeck);

function sync(): void {
  if (connected) source.sendApp({ type: "synth:sync", clientTime: Date.now() });
}

source.onAttach((info) => {
  if (info.sourceId !== SOURCE_ID || connectionId === info.connectionId) return;
  announceVoiceAudio(false);
  connectionId = info.connectionId;
  connected = false;
  hasSnapshot = false;
  revision = -1;
  events.clear();
  element("events").replaceChildren();
  element("event-empty").hidden = false;
  clock.reset();
  audio.disconnect();
  renderTransport();
});

source.onStateChange((state, ended) => {
  const wasConnected = connected;
  connected = state === "open" && Boolean(connectionId);
  if (connected && !wasConnected) sync();
  if (!connected && wasConnected) {
    hasSnapshot = false;
    revision = -1;
    clock.reset();
    audio.disconnect();
  }
  if (ended) showNotice(`Connection ended: ${ended}.`);
  renderTransport();
});

source.onApp((payload) => {
  if (!connected) return;
  const result = serverMessage.safeParse(payload);
  if (!result.success) return;
  const event = result.data;
  if (event.type === "synth:state") {
    if (event.revision < revision || (!hasSnapshot && !event.snapshot)) return;
    hasSnapshot = true;
    if (event.revision !== revision) {
      revision = event.revision;
      if (Object.keys(event.patch).length) {
        arrangement = { ...arrangement, ...event.patch };
        lastStep = -1;
      }
      pending = event.pending;
      audio.setPending(pending);
      renderArrangement();
    }
  } else if (event.type === "synth:clock") {
    clock.update(event);
    if (hasSnapshot) audio.update(arrangement, event);
  } else if (event.type === "synth:event") {
    renderEvent(event);
  } else if (event.type === "synth:error") {
    showNotice(event.message);
  }
});

const syncTimer = setInterval(sync, 12_000);
window.addEventListener("message", onVoiceAudioRequest);
const updateVolume = () => {
  audio.setSpeakerVolume(volume.valueAsNumber / 100);
  element("volume-value").textContent = `${volume.value}%`;
};
volume.addEventListener("input", updateVolume);
updateVolume();
play.addEventListener("click", async () => {
  if (busy) return;
  const wasUnlocked = audio.unlocked;
  busy = true;
  renderTransport();
  try {
    await audio.unlock();
    if (!arrangement.transport.playing || wasUnlocked) {
      send({ type: "synth:transport", playing: !arrangement.transport.playing, quantize: "immediate" });
    }
  } catch (error) {
    showNotice(error instanceof Error ? error.message : "Unable to start browser audio.");
  } finally {
    busy = false;
    renderTransport();
  }
});

bpm.addEventListener("change", () => {
  if (!bpm.checkValidity() || !bpm.value) {
    bpm.value = String(arrangement.transport.bpm);
    showNotice("Enter a tempo from 80 to 160 BPM.");
    return;
  }
  send({ type: "synth:transport", bpm: Number(bpm.value) });
});
theme.addEventListener("change", () => send({ type: "synth:set_visuals", theme: theme.value }));
preset.addEventListener("change", () => {
  if (preset.value) send({ type: "synth:apply_preset", preset: preset.value });
  preset.value = "";
});
element<HTMLFormElement>("chord-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const parsed = chordInputs.map((input) => parseChord(input.value));
  if (parsed.some((chord) => !chord)) {
    showNotice("Enter four chord symbols, such as Dm7, Fmaj7 or G7.");
    return;
  }
  send({ type: "synth:set_chords", bars: parsed.map((chord) => chord!.symbol) });
  applyChords.hidden = true;
});
element<HTMLButtonElement>("toggle-events").addEventListener("click", (event) => {
  const button = event.currentTarget as HTMLButtonElement;
  const overlay = element("event-overlay");
  overlay.hidden = !overlay.hidden;
  button.setAttribute("aria-pressed", String(!overlay.hidden));
});

element<HTMLButtonElement>("test-csp").addEventListener("click", async (event) => {
  const button = event.currentTarget as HTMLButtonElement;
  const result = element("csp-result");
  button.disabled = true;
  delete result.dataset.blocked;
  result.textContent = "Testing direct access…";
  // Aim at this studio's own server, which is known to be up while the source is live.
  const { blocked, detail } = await source.runCspExfilTest("http://localhost:3109/health", "ws://localhost:3109/realtime/ws");
  result.dataset.blocked = String(blocked);
  result.textContent = blocked ? "Direct fetch and WebSocket blocked" : detail;
  result.title = detail;
  button.disabled = false;
});

function cleanup(): void {
  clearInterval(syncTimer);
  announceVoiceAudio(false);
  window.removeEventListener("message", onVoiceAudioRequest);
  source.dispose();
  visualizer.close();
  audio.close();
}
window.addEventListener("pagehide", cleanup, { once: true });
app.onteardown = async () => { cleanup(); return {}; };
renderArrangement();
void app.connect().catch((error: unknown) => showNotice(error instanceof Error ? error.message : String(error)));
