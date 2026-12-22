import type { RtpPacket } from "werift";
import { downsample, OpusReceiver, RATE } from "./audio.js";
import { SPEECH_RATE, SpeechDetector } from "./speech.js";
import type { Transcribe } from "./transcriber.js";

/** While someone speaks, their state changes at most this often. */
const PROGRESS_SECONDS = 2;
const NO_AUDIO_MS = 2_000;
const MAX_UTTERANCE = 30 * SPEECH_RATE;
const MAX_HEARD = 5;

const LIMITS = "The server detects speech and how loud it is. It does not recognise words.";

/** Follows one user's microphone while it is open. It keeps no sound once the user pauses. */
export class Microphone {
  private readonly opus = new OpusReceiver();
  private readonly speech = new SpeechDetector();
  private readonly stopping = new AbortController();
  private readonly watchdog: ReturnType<typeof setInterval>;
  private lastAudio = 0;
  private hearing = false;
  private count = 0;
  private progress = 0;
  private last?: { seconds: number; loudness: string };
  /** The sound of the current speech, kept only to transcribe it. */
  private sound: Int16Array[] = [];
  private utterance = 0;
  private transcribing = false;
  private heard: Array<{ utterance: number; text: string }> = [];

  constructor(private readonly onChange: () => void, private readonly transcribe?: Transcribe) {
    this.watchdog = setInterval(() => {
      if (!this.hearing || Date.now() - this.lastAudio < NO_AUDIO_MS) return;
      this.hearing = false;
      if (this.speech.speaking) this.finish();
      this.speech.reset();
      this.onChange();
    }, 500);
  }

  receive(packet: RtpPacket) {
    if (this.stopping.signal.aborted) return;
    const samples = this.opus.samples(packet);
    if (!samples) return;
    this.lastAudio = Date.now();
    const arrived = !this.hearing;
    this.hearing = true;
    const pcm = downsample(samples, RATE / SPEECH_RATE);
    // Before the speech is noticed, keep half a second so that its start is not lost.
    if (this.transcribe) {
      this.sound.push(pcm);
      let length = this.sound.reduce((sum, { length }) => sum + length, 0);
      const limit = this.speech.speaking ? MAX_UTTERANCE : SPEECH_RATE / 2;
      while (length > limit) length -= this.sound.shift()!.length;
    }
    const change = this.speech.push(pcm);
    if (change === "started") {
      this.count++;
      this.utterance++;
      this.progress = 0;
    }
    if (change === "stopped") this.finish();
    const progress = this.speech.speaking ? Math.floor(this.speech.seconds / PROGRESS_SECONDS) : 0;
    const longer = progress > this.progress;
    this.progress = progress;
    if (longer) void this.recognise();
    if (arrived || change || longer) this.onChange();
  }

  private finish() {
    this.last = { seconds: Math.max(1, Math.round(this.speech.seconds)), loudness: this.speech.loudness };
    void this.recognise();
    this.sound = [];
  }

  /** Words so far, while the user still speaks. */
  private async recognise() {
    const ended = !this.speech.speaking;
    if (!this.transcribe || this.sound.length === 0 || this.transcribing && !ended) return;
    const utterance = this.utterance;
    const samples = Int16Array.from(this.sound.flatMap((part) => [...part]));
    this.transcribing = true;
    try {
      const text = await this.transcribe(samples, this.stopping.signal);
      if (this.stopping.signal.aborted) return;
      // A final result can overtake an earlier, shorter one.
      if (!ended && this.finals.has(utterance)) return;
      if (ended) this.finals.add(utterance);
      this.heard = [...this.heard.filter((entry) => entry.utterance !== utterance), ...(text ? [{ utterance, text }] : [])]
        .sort((a, b) => a.utterance - b.utterance).slice(-MAX_HEARD);
      this.onChange();
    } catch (error) {
      // The program's output may contain the words, so log only what kind of failure it was.
      if (!this.stopping.signal.aborted) console.error("[live-audio-server] Transcription failed:", (error as NodeJS.ErrnoException).code ?? "unknown");
    } finally {
      this.transcribing = false;
    }
  }
  private readonly finals = new Set<number>();

  /** The state in words. It changes when a model should know, not with every sound. */
  describe(): string {
    if (!this.hearing) return `The microphone is connected, but no audio is arriving. ${this.previous()}`.trim();
    const now = this.speech.speaking
      ? `The user is speaking ${this.progress === 0 ? "now" : `${this.speech.loudness}, for ${this.progress * PROGRESS_SECONDS} seconds so far`}.`
      : `The user is not speaking. ${this.previous()}`.trim();
    const words = this.heard.length > 0 ? `Words heard, which may be wrong:\n${this.heard.map(({ text }) => `- ${text}`).join("\n")}` : "";
    return [now, words || (this.transcribe ? "" : LIMITS)].filter(Boolean).join("\n");
  }

  private previous() {
    if (!this.last) return this.hearing ? "They have not spoken yet." : "";
    return `They have spoken ${this.count === 1 ? "once" : `${this.count} times`}, most recently ${this.last.loudness} for ${this.last.seconds} ${this.last.seconds === 1 ? "second" : "seconds"}.`;
  }

  close() {
    if (this.stopping.signal.aborted) return;
    this.stopping.abort();
    clearInterval(this.watchdog);
    this.sound = [];
    this.opus.close();
  }
}
