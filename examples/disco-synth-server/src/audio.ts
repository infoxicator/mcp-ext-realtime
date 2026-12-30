import { activeChord } from "./arrangement.js";
import { midiToHz, parseChord, position, stepDurationMs } from "./music.js";
import { grooveStems, type Arrangement, type QueuedChange, type SynthClock } from "./protocol.js";
import { bassGrooves, chordRhythms, drumGrooves, leadNote } from "./rhythm.js";

// Keep a small playout buffer so the authoritative bar transition reaches us
// before an audio callback schedules that bar's first notes.
const PLAYOUT_MS = 165;
const LOOKAHEAD_SECONDS = 0.065;
const SILENCE = 0.0001;
type Sources = AudioScheduledSourceNode[];
type ScheduledStep = { tick: number; at: number; sources: Sources };

export class StudioClock {
  private offset = 0;
  private bestRtt = Infinity;
  private lastSync = 0;
  private anchors: SynthClock[] = [];
  clock: SynthClock | null = null;

  update(clock: SynthClock, receivedAt = Date.now()): void {
    if (!this.clock) this.offset = receivedAt - clock.timestamp;
    if (clock.clientTime !== undefined && clock.clientTime <= receivedAt) {
      const rtt = receivedAt - clock.clientTime;
      if (rtt <= this.bestRtt || receivedAt - this.lastSync > 30_000) {
        this.offset = receivedAt - rtt / 2 - clock.timestamp;
        this.bestRtt = rtt;
        this.lastSync = receivedAt;
      }
    }
    if (!this.clock?.playing && clock.playing) this.anchors = [];
    if (clock.playing) {
      this.anchors = [...this.anchors.filter((anchor) => anchor.tick < clock.tick), clock].slice(-8);
    }
    this.clock = clock;
  }

  reset(): void {
    this.clock = null;
    this.bestRtt = Infinity;
    this.anchors = [];
  }

  localTime(serverTime: number): number {
    return serverTime + this.offset + PLAYOUT_MS;
  }

  atTick(tick: number): number {
    const clock = [...this.anchors].reverse().find((anchor) => anchor.tick <= tick) ?? this.anchors[0] ?? this.clock!;
    if (tick === clock.tick || clock.nextStepAt === null) return this.localTime(clock.stepAt);
    if (tick < clock.tick) {
      let at = clock.stepAt;
      for (let cursor = clock.tick - 1; cursor >= tick; cursor--) at -= stepDurationMs(cursor, clock.bpm, clock.swing);
      return this.localTime(at);
    }
    let at = clock.nextStepAt;
    for (let cursor = clock.tick + 1; cursor < tick; cursor++) at += stepDurationMs(cursor, clock.bpm, clock.swing);
    return this.localTime(at);
  }

  visualTick(now = Date.now()): number {
    const clock = this.clock;
    if (!clock?.playing) return clock?.tick ?? 0;
    let tick = Math.max(0, clock.tick - 4);
    for (; tick < clock.tick + 8; tick++) {
      const at = this.atTick(tick);
      const next = this.atTick(tick + 1);
      if (now < next) return tick + Math.max(0, (now - at) / (next - at));
    }
    return tick;
  }
}

export class DiscoAudio {
  private context: AudioContext | null = null;
  private output!: GainNode;
  private speakers!: GainNode;
  private speakerVolume = 1;
  private analyser!: AnalyserNode;
  private spectrum!: Uint8Array<ArrayBuffer>;
  private drums!: GainNode;
  private music!: GainNode;
  private filter!: BiquadFilterNode;
  private phaser!: GainNode;
  private phaserDepth!: GainNode;
  private reverbMix!: GainNode;
  private noise!: AudioBuffer;
  private timer: ReturnType<typeof setInterval> | undefined;
  private arrangement: Arrangement | undefined;
  private arrangements: Array<{ tick: number; arrangement: Arrangement }> = [];
  private pendingTick = Infinity;
  private nextTick = 0;
  private scheduled: ScheduledStep[] = [];
  private playing = false;

  constructor(private readonly clock: StudioClock) {}

  get unlocked(): boolean {
    return this.context?.state === "running";
  }

  setSpeakerVolume(volume: number): void {
    this.speakerVolume = volume;
    if (this.context) this.speakers.gain.setTargetAtTime(volume, this.context.currentTime, 0.015);
  }

  capture(onSamples: (samples: Float32Array<ArrayBuffer>, sampleRate: number) => void): (() => void) | undefined {
    const context = this.context;
    if (!context || context.state !== "running") return;
    // The sandbox has connect-src 'none', so use a node that needs no worklet module fetch.
    const tap = context.createScriptProcessor(2048, 1, 1);
    tap.onaudioprocess = ({ inputBuffer }) => onSamples(inputBuffer.getChannelData(0).slice(), inputBuffer.sampleRate);
    this.output.connect(tap).connect(context.destination);
    return () => {
      this.output.disconnect(tap);
      tap.disconnect();
      tap.onaudioprocess = null;
    };
  }

  async unlock(): Promise<void> {
    if (!this.context) this.createGraph(new AudioContext());
    const context = this.context!;
    await context.resume();
    if (this.context !== context) return;
    if (this.arrangement) this.update(this.arrangement, this.clock.clock);
    this.timer ??= setInterval(() => this.schedule(), 20);
    this.schedule();
  }

  setPending(pending: QueuedChange[]): void {
    this.pendingTick = Math.min(Infinity, ...pending.map((change) => change.targetTick));
  }

  update(arrangement: Arrangement, clock: SynthClock | null): void {
    const changed = this.arrangement !== arrangement;
    this.arrangement = arrangement;
    const context = this.context;
    if (!context || !clock) return;
    const wasPlaying = this.playing;
    this.playing = clock.playing;
    const currentTime = context.currentTime;
    if (!this.playing) {
      this.cancelFuture(currentTime);
      this.nextTick = clock.tick;
      this.output.gain.setTargetAtTime(SILENCE, currentTime, 0.014);
      this.music.gain.cancelScheduledValues(currentTime);
      this.music.gain.setTargetAtTime(1, currentTime, 0.012);
      return;
    }
    if (!wasPlaying) {
      this.nextTick = clock.tick;
      this.arrangements = [];
      this.output.gain.setTargetAtTime(0.82, currentTime, 0.018);
    }
    if (changed || !wasPlaying) {
      this.arrangements = [...this.arrangements.filter((entry) => entry.tick < clock.tick), { tick: clock.tick, arrangement }].slice(-8);
      const at = this.toAudioTime(this.clock.localTime(clock.stepAt));
      this.cancelFuture(Math.max(currentTime + 0.008, at - 0.008));
      this.configureFX(Math.max(currentTime, at), arrangement);
    }
    this.schedule();
  }

  disconnect(): void {
    this.playing = false;
    this.arrangement = undefined;
    this.arrangements = [];
    this.nextTick = 0;
    this.pendingTick = Infinity;
    if (!this.context) return;
    this.cancelFuture(this.context.currentTime);
    this.output.gain.setTargetAtTime(SILENCE, this.context.currentTime, 0.014);
    this.music.gain.cancelScheduledValues(this.context.currentTime);
    this.music.gain.setTargetAtTime(1, this.context.currentTime, 0.012);
  }

  close(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    void this.context?.close();
    this.context = null;
  }

  energy(): number {
    if (!this.unlocked) return 0;
    this.analyser.getByteFrequencyData(this.spectrum);
    const limit = Math.max(2, Math.ceil(145 * this.analyser.fftSize / this.context!.sampleRate));
    let sum = 0;
    for (let index = 1; index <= limit; index++) sum += this.spectrum[index];
    return sum / (limit * 255);
  }

  private createGraph(context: AudioContext): void {
    this.context = context;
    this.noise = context.createBuffer(1, context.sampleRate, context.sampleRate);
    const noise = this.noise.getChannelData(0);
    for (let i = 0; i < noise.length; i++) noise[i] = Math.random() * 2 - 1;

    this.output = context.createGain();
    this.output.gain.value = SILENCE;
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.smoothingTimeConstant = 0.67;
    this.spectrum = new Uint8Array(this.analyser.frequencyBinCount);
    this.speakers = context.createGain();
    this.speakers.gain.value = this.speakerVolume;
    this.output.connect(this.analyser).connect(this.speakers).connect(context.destination);
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -12;
    limiter.ratio.value = 6;
    limiter.knee.value = 8;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.16;
    limiter.connect(this.output);

    this.drums = context.createGain();
    this.drums.connect(limiter);
    this.music = context.createGain();
    this.filter = context.createBiquadFilter();
    this.filter.type = "lowpass";
    this.music.connect(this.filter).connect(limiter);
    const reverb = context.createConvolver();
    const length = Math.floor(context.sampleRate * 1.5);
    const impulse = context.createBuffer(2, length, context.sampleRate);
    for (let channel = 0; channel < 2; channel++) {
      const samples = impulse.getChannelData(channel);
      for (let i = 0; i < length; i++) samples[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 3.2;
    }
    reverb.buffer = impulse;
    this.reverbMix = context.createGain();
    this.filter.connect(reverb).connect(this.reverbMix).connect(limiter);

    this.phaser = context.createGain();
    this.phaserDepth = context.createGain();
    const lfo = context.createOscillator();
    lfo.frequency.value = 0.32;
    lfo.connect(this.phaserDepth);
    this.phaser.connect(this.music);
    let stage: AudioNode = this.phaser;
    for (const frequency of [320, 540, 870, 1400, 2100, 3000]) {
      const allpass = context.createBiquadFilter();
      allpass.type = "allpass";
      allpass.frequency.value = frequency;
      allpass.Q.value = 0.78;
      this.phaserDepth.connect(allpass.frequency);
      stage.connect(allpass);
      stage = allpass;
    }
    const wet = context.createGain();
    wet.gain.value = 0.81;
    stage.connect(wet).connect(this.music);
    lfo.start();
  }

  private configureFX(at: number, arrangement: Arrangement): void {
    const { fx, stems } = arrangement;
    const depth = stems.fx.enabled ? stems.fx.level : 0;
    this.filter.frequency.setTargetAtTime(18_000 + (fx.filterCutoffHz - 18_000) * depth, at, 0.035);
    this.filter.Q.setTargetAtTime(fx.filterResonance * depth, at, 0.035);
    this.reverbMix.gain.setTargetAtTime(fx.reverbMix * depth, at, 0.045);
    this.phaserDepth.gain.setTargetAtTime(fx.phaserDepth * depth * 300, at, 0.06);
  }

  private cancelFuture(after: number): void {
    this.scheduled = this.scheduled.filter(({ tick, at, sources }) => {
      if (at < after) return true;
      for (const source of sources) source.stop();
      this.nextTick = Math.min(this.nextTick, tick);
      return false;
    });
    this.music.gain.cancelScheduledValues(after);
  }

  private toAudioTime(localTime: number): number {
    return this.context!.currentTime + (localTime - Date.now()) / 1000;
  }

  private schedule(): void {
    const context = this.context;
    const arrangement = this.arrangement;
    const clock = this.clock.clock;
    if (!context || !arrangement || !clock || !this.playing || context.state !== "running") return;
    const now = context.currentTime;
    this.scheduled = this.scheduled.filter(({ at }) => at > now);
    // Never invent a run of notes if the connection stops supplying beat pulses.
    this.nextTick = Math.max(this.nextTick, clock.tick - 8);
    const limit = Math.min(this.pendingTick, clock.tick + 8);
    while (this.nextTick < limit) {
      const tick = this.nextTick;
      const at = this.toAudioTime(this.clock.atTick(tick));
      if (at > now + LOOKAHEAD_SECONDS) break;
      this.nextTick++;
      if (at < now - 0.018) continue;
      const start = Math.max(now + 0.004, at);
      const sources: Sources = [];
      const active = [...this.arrangements].reverse().find((entry) => entry.tick <= tick)?.arrangement ?? arrangement;
      this.playStep(active, tick, start, sources);
      this.scheduled.push({ tick, at: start, sources });
    }
  }

  private playStep(arrangement: Arrangement, tick: number, at: number, sources: Sources): void {
    const { bar, step } = position(tick);
    const chord = parseChord(activeChord(arrangement, bar))!;
    const { stems, fx } = arrangement;
    const stepSeconds = 15 / arrangement.transport.bpm;
    const solo = grooveStems.some((name) => stems[name].solo);
    const level = (name: typeof grooveStems[number]) => {
      const stem = stems[name];
      return stem.enabled && (!solo || stem.solo) ? stem.level : 0;
    };
    const drums = level("drums");
    const groove = drumGrooves[stems.drums.pattern];
    if (drums && groove.kick.includes(step)) {
      this.kick(at, drums, sources);
      const pump = stems.fx.enabled ? fx.sidechainPump * stems.fx.level : 0;
      if (pump) {
        this.music.gain.cancelScheduledValues(at);
        this.music.gain.setValueAtTime(1, at);
        this.music.gain.linearRampToValueAtTime(1 - pump * 0.78, at + 0.008);
        this.music.gain.setTargetAtTime(1, at + 0.018, stepSeconds * 0.7);
      }
    }
    if (drums && groove.clap.includes(step)) this.clap(at, drums, sources);
    if (drums && groove.closed.includes(step)) this.noiseHit(at, 0.045, 0.075 * drums, 8000, "highpass", sources);
    if (drums && groove.open.includes(step)) this.noiseHit(at, 0.18, 0.085 * drums, 7200, "highpass", sources);
    const tam = level("tambourine");
    if (tam) this.tambourine(at, tam * ([2, 6, 10, 14].includes(step) ? 1 : step % 2 ? 0.57 : 0.30), sources);

    const bass = level("bass");
    const bassHit = bassGrooves[stems.bass.pattern].find(([index]) => index === step);
    if (bass && bassHit) {
      const [, offset, gate] = bassHit;
      this.bass(at, midiToHz(36 + chord.root + offset), stepSeconds * gate, bass, stems.bass.pattern === "acid-16th", sources);
    }
    const chords = level("chords");
    const rhythm = chordRhythms[stems.chords.pattern];
    if (chords && rhythm.steps.includes(step)) {
      const tones = stems.chords.pattern === "arpeggio" ? [chord.intervals[(step / 2) % chord.intervals.length]] : chord.intervals;
      for (const interval of tones) {
        this.chord(at, midiToHz(48 + chord.root + interval), stepSeconds * rhythm.gate, chords / Math.sqrt(tones.length), stems.chords.timbre, sources);
      }
    }
    const lead = level("lead");
    const note = lead ? leadNote(arrangement, tick, chord) : null;
    if (note !== null) {
      const syllables = arrangement.melody.lyrics.toLowerCase().match(/[aeiouy]+/g) ?? ["o", "a", "e", "i"];
      const vowel = syllables[Math.floor(tick / 2) % syllables.length][0];
      this.lead(at, midiToHz(note), stepSeconds * 1.65, lead, stems.lead.timbre, vowel, sources);
    }
  }

  private envelope(destination: AudioNode, at: number, gain: number, attack: number, release: number, hold = 0): GainNode {
    const envelope = this.context!.createGain();
    envelope.gain.setValueAtTime(SILENCE, at);
    envelope.gain.exponentialRampToValueAtTime(Math.max(SILENCE, gain), at + attack);
    if (hold) envelope.gain.setValueAtTime(Math.max(SILENCE, gain), at + attack + hold);
    envelope.gain.exponentialRampToValueAtTime(SILENCE, at + attack + hold + release);
    envelope.connect(destination);
    return envelope;
  }

  private osc(type: OscillatorType, frequency: number, at: number, duration: number, destination: AudioNode, sources: Sources, detune = 0): OscillatorNode {
    const osc = this.context!.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, at);
    osc.detune.value = detune;
    osc.connect(destination);
    osc.start(at);
    osc.stop(at + duration);
    sources.push(osc);
    return osc;
  }

  private kick(at: number, level: number, sources: Sources): void {
    const envelope = this.envelope(this.drums, at, level * 0.83, 0.004, 0.29);
    const osc = this.osc("sine", 154, at, 0.3, envelope, sources);
    osc.frequency.exponentialRampToValueAtTime(48, at + 0.057);
    osc.frequency.exponentialRampToValueAtTime(43, at + 0.25);
    this.noiseHit(at, 0.017, level * 0.10, 1600, "bandpass", sources);
  }

  private noiseHit(at: number, duration: number, level: number, frequency: number, type: BiquadFilterType, sources: Sources): void {
    const context = this.context!;
    const source = context.createBufferSource();
    const filter = context.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;
    filter.Q.value = 0.7;
    source.buffer = this.noise;
    const envelope = this.envelope(this.drums, at, level, 0.002, duration - 0.002);
    source.connect(filter).connect(envelope);
    source.start(at, Math.random() * 0.55, duration);
    source.stop(at + duration);
    sources.push(source);
  }

  private clap(at: number, level: number, sources: Sources): void {
    for (const offset of [0, 0.012, 0.025]) this.noiseHit(at + offset, 0.031, level * 0.18, 1550, "bandpass", sources);
    this.noiseHit(at + 0.029, 0.18, level * 0.20, 1850, "bandpass", sources);
    this.osc("triangle", 172, at, 0.08, this.envelope(this.drums, at, level * 0.11, 0.003, 0.073), sources);
  }

  private tambourine(at: number, level: number, sources: Sources): void {
    this.noiseHit(at, 0.095, 0.115 * level, 9650, "highpass", sources);
    const shimmer = this.envelope(this.drums, at + 0.008, 0.014 * level, 0.003, 0.083);
    for (const hz of [3763, 5237, 6629]) this.osc("sine", hz, at + 0.008, 0.089, shimmer, sources);
  }

  private bass(at: number, hz: number, gate: number, level: number, acid: boolean, sources: Sources): void {
    const filter = this.context!.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.value = acid ? 8 : 1.2;
    filter.frequency.setValueAtTime(acid ? 2400 : 1400, at);
    filter.frequency.exponentialRampToValueAtTime(acid ? 210 : 340, at + gate * 0.84);
    const envelope = this.envelope(this.music, at, level * (acid ? 0.175 : 0.25), 0.006, 0.07, gate * 0.75);
    filter.connect(envelope);
    this.osc(acid ? "sawtooth" : "triangle", hz, at, gate + 0.085, filter, sources);
    if (!acid) this.osc("sine", hz, at, gate + 0.085, envelope, sources);
  }

  private chord(at: number, hz: number, gate: number, level: number, timbre: Arrangement["stems"]["chords"]["timbre"], sources: Sources): void {
    if (timbre === "phaser-organ") {
      const envelope = this.envelope(this.phaser, at, 0.072 * level, 0.012, 0.11, gate);
      this.osc("sine", hz, at, gate + 0.13, envelope, sources);
      this.osc("triangle", hz * 2, at, gate + 0.13, envelope, sources, 3);
      this.osc("sine", hz * 3, at, gate + 0.13, envelope, sources);
    } else if (timbre === "electric-piano") {
      this.osc("sine", hz, at, gate + 0.58, this.envelope(this.music, at, 0.23 * level, 0.005, gate + 0.55), sources);
      this.osc("triangle", hz * 2.01, at, 0.22, this.envelope(this.music, at, 0.064 * level, 0.003, 0.20), sources);
      this.osc("sine", hz * 7.03, at, 0.085, this.envelope(this.music, at, 0.043 * level, 0.003, 0.08), sources);
    } else {
      const strings = timbre === "string-machine";
      const filter = this.context!.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = strings ? 3200 : 1550;
      const attack = strings ? 0.15 : 0.018;
      const release = strings ? 0.31 : 0.13;
      const envelope = this.envelope(this.music, at, (strings ? 0.076 : 0.112) * level, attack, release, gate);
      filter.connect(envelope);
      for (const detune of [-9, 8]) this.osc("sawtooth", hz, at, gate + attack + release + 0.01, filter, sources, detune);
      this.osc("triangle", hz * 2, at, gate + attack + release + 0.01, envelope, sources, 3);
    }
  }

  private lead(at: number, hz: number, gate: number, level: number, timbre: Arrangement["stems"]["lead"]["timbre"], vowel: string, sources: Sources): void {
    if (timbre === "bell-arp") {
      for (const [ratio, gain, release] of [[1, 0.24, 0.39], [2.78, 0.08, 0.14], [4.1, 0.045, 0.09]]) {
        this.osc("sine", hz * ratio, at, release + 0.01, this.envelope(this.music, at, gain * level, 0.005, release), sources);
      }
      return;
    }
    if (timbre === "vocoder-hook") {
      const formants: Record<string, number[]> = { a: [750, 1380, 2700], e: [480, 2000, 2620], i: [320, 2250, 3000], o: [470, 890, 2510], u: [325, 720, 2450] };
      const voice = this.context!.createGain();
      this.osc("sawtooth", hz, at, gate + 0.18, voice, sources);
      const envelope = this.envelope(this.music, at, 0.27 * level, 0.035, 0.13, gate);
      for (const frequency of formants[vowel] ?? formants.o) {
        const filter = this.context!.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.value = frequency;
        filter.Q.value = 5;
        voice.connect(filter).connect(envelope);
      }
      return;
    }
    const brass = timbre === "brass-synth";
    const attack = brass ? 0.035 : 0.009;
    const filter = this.context!.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(brass ? 1250 : 3100, at);
    filter.frequency.exponentialRampToValueAtTime(brass ? 3400 : 1450, at + gate);
    filter.connect(this.envelope(this.music, at, 0.18 * level, attack, 0.14, gate));
    this.osc(brass ? "sawtooth" : "square", hz, at, gate + 0.18, filter, sources);
    this.osc("triangle", hz, at, gate + 0.18, filter, sources, 11);
  }
}
