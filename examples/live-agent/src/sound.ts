import { SOUND_FRAME_MS, SOUND_RATE } from "@mcp-realtime/conversation-profile";

const FRAME = SOUND_RATE * SOUND_FRAME_MS / 1000;
/** How far ahead of its playing time sound is sent. Enough for an uneven timer, short enough to stop in time. */
const LEAD_MS = 60;
/** About how fast people speak, to send words near the sound they belong to. */
const CHARS_PER_MS = 16 / 1000;

/** Sends sound at the speed it plays, with its words, and can stop at once. Models make both much faster. */
export class Player {
  private queue = new Int16Array(0);
  private words = "";
  private closed = false;
  private started = 0;
  private sent = 0;
  private owed = 0;
  private timer?: ReturnType<typeof setInterval>;

  constructor(private readonly out: { words: (text: string) => void; sound: (frame: Int16Array) => void; end: () => void }) {}

  get active() { return this.timer !== undefined; }

  add(pcm: Int16Array): void {
    const queue = new Int16Array(this.queue.length + pcm.length);
    queue.set(this.queue);
    queue.set(pcm, this.queue.length);
    this.queue = queue;
    if (this.timer) return;
    this.started = performance.now();
    this.sent = 0;
    this.timer = setInterval(() => this.tick(), SOUND_FRAME_MS / 2);
    this.tick();
  }
  addWords(text: string): void { this.words += text; }
  /** No more follows. */
  close(): void { this.closed = true; if (!this.timer) this.finish(); }
  /** Forget everything that was not sent. */
  clear(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.queue = new Int16Array(0);
    this.words = "";
    this.closed = false;
    this.owed = 0;
  }

  private tick() {
    const due = performance.now() - this.started + LEAD_MS;
    // The queue ran dry and filled again. Continue from now, not in a burst.
    if (due - this.sent > 500) this.started += due - this.sent - LEAD_MS;
    while (this.sent < due && (this.queue.length >= FRAME || (this.closed && this.queue.length))) {
      // While more can follow, guess from the speed of speech. After that, spread the words over the sound that is left.
      this.release(this.closed ? this.words.length * FRAME / this.queue.length : SOUND_FRAME_MS * CHARS_PER_MS);
      const frame = new Int16Array(FRAME);
      frame.set(this.queue.subarray(0, FRAME));
      this.queue = this.queue.slice(FRAME);
      this.sent += SOUND_FRAME_MS;
      this.out.sound(frame);
    }
    if (this.closed && !this.queue.length && performance.now() - this.started >= this.sent) this.finish();
  }
  /** Whole words only. */
  private release(chars: number) {
    this.owed = Math.min(this.owed + chars, 40);
    const end = this.words.slice(0, Math.floor(this.owed)).lastIndexOf(" ") + 1;
    if (!end) return;
    this.out.words(this.words.slice(0, end));
    this.words = this.words.slice(end);
    this.owed -= end;
  }
  private finish() {
    const rest = this.words;
    this.clear();
    if (rest) this.out.words(rest);
    this.out.end();
  }
}

/** Puts what several speakers say into one stream of frames, at the speed it plays. */
export class Ear {
  private readonly queues = new Map<string, Int16Array[]>();
  private timer?: ReturnType<typeof setInterval>;
  private next = performance.now();
  private waiting: Array<{ key: string; done: () => void }> = [];
  private pause?: { done: () => void; before: number };

  /** With `silence`, a frame comes also when nobody speaks. Some models need that. */
  constructor(private readonly out: (frame: Int16Array) => void, private readonly silence: boolean) {}

  start(): void {
    this.next = performance.now();
    this.timer ??= setInterval(() => this.tick(), SOUND_FRAME_MS / 2);
  }
  stop(): void { clearInterval(this.timer); this.timer = undefined; }
  hear(key: string, pcm: Int16Array): void {
    const queue = this.queues.get(key);
    if (queue) queue.push(pcm);
    else this.queues.set(key, [pcm]);
  }
  forget(key: string): void { this.queues.delete(key); }
  /** Runs `done` when all sound of this speaker was passed on, and before that of the next one. */
  whenPassed(key: string, done: () => void): void { this.waiting.push({ key, done }); }

  /** Runs `done` at the next short pause between words, or after `ms` without one. */
  atPause(done: () => void, ms: number): void { this.pause = { done, before: performance.now() + ms }; }

  private tick() {
    const now = performance.now();
    if (now - this.next > 500) this.next = now;
    for (; this.next <= now; this.next += SOUND_FRAME_MS) {
      const passed = this.waiting.filter(({ key }) => !this.queues.has(key));
      this.waiting = this.waiting.filter((one) => !passed.includes(one));
      for (const { done } of passed) done();
      const frames = [...this.queues.values()].flatMap((queue) => queue.shift() ?? []);
      for (const [key, queue] of this.queues) if (!queue.length) this.queues.delete(key);
      if (frames.length === 1) this.out(frames[0]!);
      else if (frames.length) this.out(mix(frames));
      else if (this.silence) this.out(new Int16Array(FRAME));
      const { pause } = this;
      if (pause && (now >= pause.before || frames.every(isQuiet))) { this.pause = undefined; pause.done(); }
    }
  }
}

const isQuiet = (frame: Int16Array) => frame.every((sample) => Math.abs(sample) < 400);

export function mix(frames: Int16Array[]): Int16Array {
  return Int16Array.from({ length: Math.max(...frames.map(({ length }) => length)) }, (_, i) =>
    Math.max(-32768, Math.min(32767, frames.reduce((sum, frame) => sum + (frame[i] ?? 0), 0))));
}
