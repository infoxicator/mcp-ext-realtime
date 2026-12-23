import type { Basis, Cut, Participant, Said, SoundFrame, TurnEnd } from "@mcp-realtime/conversation-profile";
import type { Brain, Seat } from "./brain.js";

/** Someone else's turn that is not over. */
export interface Turn {
  key: string;
  from: number;
  turn: number;
  who?: Participant;
  text: string;
  sound: boolean;
  /** Something came since the model last thought about it. */
  fresh: boolean;
  lookedAt: number;
  looks: number;
  /** This agent interrupted it, so its end is no news. */
  answered?: boolean;
}

export interface LiveOptions {
  /** While another agent speaks, the model is asked this often whether to interrupt. 0 asks only when a turn ends. */
  lookMs?: number;
  /** How long it lets agents go first that have not had their say. */
  fairMs?: number;
}

const LOOK_MS = 1_500;
/** Each look costs money, and a very long turn does not need more. */
const MAX_LOOKS = 8;
/** An answer that takes longer is about something that the speaker has moved on from. */
const LATE_MS = 5_000;
/** Before an ordinary answer, so that agents rarely start in the same moment. */
const settleMs = () => 50 + Math.random() * 200;
/**
 * Who has already had its say since a person spoke waits this much longer, once, while another agent has not. Otherwise
 * the fastest model always speaks and the slowest never does. After a spoken turn, a real one needed up to 2 s.
 */
const FAIR_MS = 2_000;

/**
 * Decides when a model is asked, and when its answer no longer counts. What to say, and whether to say anything, is
 * up to the model.
 *
 * - While another agent speaks, it is asked about the unfinished turn. It can interrupt or stay silent.
 * - When a turn is over, it is asked for an ordinary answer.
 * - What it has not begun to say is dropped when a person speaks, when the agents are stopped, when someone else was
 *   faster, and when the turn it is about has ended. Then it is asked again, with all that was said.
 */
export abstract class LiveBrain implements Brain {
  abstract readonly label: string;
  protected seat!: Seat;
  private readonly open = new Map<string, Turn>();
  /** Something was said since the last answer. */
  private news = false;
  /** The agents that spoke since a person last did, or let their chance pass. */
  private readonly spoke = new Set<number>();
  private thinking?: { about?: Turn; basis: Basis; spoke: boolean; late?: ReturnType<typeof setTimeout> };
  /** Who stopped this agent may finish. Otherwise two agents could stop each other for ever. */
  private yieldTo?: number;
  private settle?: ReturnType<typeof setTimeout>;
  private readonly lookMs: number;
  private readonly fairMs: number;

  constructor({ lookMs = LOOK_MS, fairMs = FAIR_MS }: LiveOptions = {}) { this.lookMs = lookMs; this.fairMs = fairMs; }

  /**
   * Ask the model. `about` is a turn that goes on. `basis` is what the conversation is at now, for what the model does.
   * Call `begin` with the first of an answer, and `thought` at the end.
   */
  protected abstract think(about: Turn | undefined, basis: Basis): void;
  /** Tell the model what was said. Call `heard` when it knows. */
  protected abstract learn(turn: Turn, end: TurnEnd): void;
  /** Nobody heard anything of the answer. Drop it. */
  protected abstract forget(): void;
  /** Others heard only a part of the answer. Stop, and drop the rest. */
  protected abstract stopped(cut: Cut): void;
  /** The model cannot take the next question yet. */
  protected get busy() { return false; }

  async start(seat: Seat): Promise<void> { this.seat = seat; }
  stop(): void {
    clearTimeout(this.settle);
    clearTimeout(this.thinking?.late);
    this.thinking = undefined;
  }

  // ---- What happens in the conversation -------------------------------------------------------------------------------

  onSound({ from, turn }: SoundFrame): void {
    const open = this.turn(from, turn);
    open.sound = open.fresh = true;
    this.review();
  }
  onSaid({ from, turn, delta, done }: Said, who?: Participant): void {
    const open = this.turn(from, turn, who);
    open.text += delta;
    if (delta) open.fresh = true;
    if (delta) this.counted(from, open.who);
    if (done) this.over(open, "done");
    else this.review();
  }
  onCut({ from, turn, at }: Cut, who?: Participant): void {
    const open = this.turn(from, turn, who);
    open.text = open.text.slice(0, at);
    this.over(open, "stopped");
  }
  onState(): void { this.review(); }
  onStopped(cut: Cut): void {
    if (cut.by !== undefined && this.seat.who(cut.by)?.kind === "agent") this.yieldTo = cut.by;
    // Someone else was faster, or agents may not speak now. The question is still open.
    if (!cut.at && !cut.soundMs) this.news = true;
    clearTimeout(this.thinking?.late);
    this.thinking = undefined;
    this.stopped(cut);
    this.review();
  }

  private turn(from: number, turn: number, who = this.seat.who(from)): Turn {
    const key = `${from}/${turn}`;
    let open = this.open.get(key);
    if (!open) this.open.set(key, open = { key, from, turn, who, text: "", sound: false, fresh: false, lookedAt: performance.now(), looks: 0 });
    return open;
  }
  private over(turn: Turn, end: TurnEnd) {
    this.open.delete(turn.key);
    if (this.yieldTo === turn.from) this.yieldTo = undefined;
    this.learn(turn, end);
    this.review();
  }

  // ---- When to think --------------------------------------------------------------------------------------------------

  /** The model knows all of a finished turn. */
  protected heard(turn: Turn): void { if (!turn.answered) this.news = true; this.review(); }

  /** The model starts to answer. False if that is too late now. Then the answer is dropped. */
  protected begin(text = ""): boolean {
    const { thinking } = this;
    if (!thinking) return false;
    if (thinking.spoke) return true;
    if (!this.counts(thinking.about)) { this.drop(); return false; }
    thinking.spoke = true;
    this.spoke.add(this.seat.state.you);
    clearTimeout(thinking.late);
    const { about } = thinking;
    if (about) about.answered = true;
    // The number from when the model was asked. A person may have stepped in since.
    this.seat.say(text, { control: thinking.basis.control, ...(about && { interrupt: { from: about.from, turn: about.turn } }) });
    return this.thinking === thinking;
  }
  /** The answer is complete, or the model chose to stay silent. `more` when it has something new to think about, such as a result. */
  protected thought(more = false): void {
    if (more) this.news = true;
    clearTimeout(this.thinking?.late);
    this.thinking = undefined;
    this.review();
  }

  private counted(from: number, who?: Participant) {
    if (who?.kind === "person") this.spoke.clear();
    else this.spoke.add(from);
  }
  /** It had its say, and someone else did not. */
  private get letsOthersFirst() {
    const { you, participants } = this.seat.state;
    return this.spoke.has(you) && participants.some(({ id, kind }) => kind === "agent" && !this.spoke.has(id));
  }
  private get floorIsFree() { return this.seat.mayStart && !(this.seat.state.rules.oneAtATime && this.open.size); }
  private get personSpeaks() { return [...this.open.values()].some(({ who }) => who?.kind === "person"); }
  private counts(about?: Turn) {
    if (this.seat.state.paused || this.personSpeaks) return false;
    return about ? this.open.has(about.key) : this.floorIsFree;
  }
  private drop() {
    const { thinking } = this;
    if (!thinking) return;
    clearTimeout(thinking.late);
    this.thinking = undefined;
    if (thinking.about) thinking.about.fresh = true;
    else this.news = true;
    this.forget();
  }

  protected review(): void {
    if (this.thinking && !this.thinking.spoke && !this.counts(this.thinking.about)) this.drop();
    if (this.thinking || this.busy || this.seat.speaking || this.seat.state.paused) return;
    if (this.floorIsFree) {
      if (!this.news) return;
      const waits = this.letsOthersFirst;
      this.settle ??= setTimeout(() => {
        this.settle = undefined;
        if (waits) for (const { id } of this.seat.state.participants) this.spoke.add(id);
        this.answer();
      }, settleMs() + (waits ? this.fairMs : 0));
      return;
    }
    clearTimeout(this.settle);
    this.settle = undefined;
    const turn = this.worthALook();
    if (!turn) return;
    turn.fresh = false;
    turn.lookedAt = performance.now();
    turn.looks += 1;
    this.ask(turn);
  }
  private answer() {
    if (!this.news || this.thinking || this.busy || this.seat.speaking || !this.counts()) return;
    this.news = false;
    this.ask();
  }
  private ask(about?: Turn) {
    const { basis } = this.seat;
    const thinking: LiveBrain["thinking"] = this.thinking = { about, basis, spoke: false };
    if (about) thinking.late = setTimeout(() => { if (this.thinking === thinking) { this.drop(); this.review(); } }, LATE_MS);
    this.think(about, basis);
  }
  private worthALook(): Turn | undefined {
    // Agents may not interrupt a person, so there is nothing to decide while one speaks.
    if (!this.lookMs || this.personSpeaks || this.seat.state.rules.interruptions !== "anyone") return undefined;
    return [...this.open.values()].find(({ from, fresh, lookedAt, looks }) =>
      fresh && from !== this.yieldTo && looks < MAX_LOOKS && performance.now() - lookedAt >= this.lookMs);
  }
}
