import { useApp } from "@modelcontextprotocol/ext-apps/react";
import {
  parseViewMessage, type ConversationState, type Cut, type Participant,
} from "@mcp-realtime/conversation-profile/view";
import { useRealtimeApp } from "@mcp-realtime/ext-realtime/react";
import { Bot, Hand, Play, Send, ShieldCheck, Square, UserPlus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { DEMO_AGENTS, type Brains, type DemoSetup, type RoomInput, type RoomView, type RunSummary, type Spoken, type Way } from "./room-protocol.js";
import "./styles.css";

/** The scripts answer this. */
const QUESTION = "Checkout is slow. Please find the cause together.";

const WAYS: Record<Way, { label: string; hint: (view: RoomView) => string }> = {
  wake: {
    label: "Events wake an agent",
    hint: (view) => `Each finished message starts an agent again. The start is simulated: ${view.wakeMs / 1000} s. Nobody can be interrupted.`,
  },
  events: { label: "Tools + Events, stays live", hint: () => "Agents stay in the conversation. Words travel by one tool and two Events." },
  realtime: { label: "Realtime", hint: () => "Agents stay in the conversation. Words and sound travel on one realtime connection." },
};
const ANSWERS: Record<Brains, { label: (view?: RoomView) => string; hint: (view: RoomView) => ReactNode }> = {
  scripts: {
    label: () => "Scripts",
    hint: () => <><b>Scripts, not models.</b> Starting asks “{QUESTION}” for you. They react only to a few words in their script, so any other question gets no answer.</>,
  },
  "text-model": {
    label: (view) => view?.brains.textModel ?? "A text model",
    hint: (view) => view.brains.textModel
      ? <><b>One text model, asked separately for each agent.</b> Each agent knows other facts. Ask them anything. While one speaks, the others are asked whether to interrupt.</>
      : <>To use a text model, start the server with <code>TEXT_MODEL_URL</code> and <code>TEXT_MODEL</code>.</>,
  },
  "voice-models": {
    label: () => "GPT, Grok and Muse voice",
    hint: (view) => <>
      <b>New sessions with three public voice APIs.</b> They are not your ChatGPT, Grok or Meta AI assistants, and have none of their memory, tools or chats.{" "}
      {view.brains.voiceModels ? "Each costs money while it is connected." : <>To use them, start the server with <code>OPENAI_API_KEY</code>, <code>XAI_API_KEY</code> and <code>MODEL_API_KEY</code>.</>} Not yet tested with real accounts.
    </>,
  },
};
const REASONS: Record<Cut["reason"], string> = {
  interrupted: "stopped", busy: "too late", paused: "stopped by a person", limit: "stopped at the limit",
  silent: "went silent", left: "left", error: "stopped after an error",
};

interface Turn { key: string; from: number; text: string; cut?: Cut; done: boolean; sound: boolean }
const colour = (id: number) => `c${id % 6}`;
const seconds = (ms?: number) => ms === undefined ? "–" : ms < 1_000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;

function App() {
  useApp({ appInfo: { name: "roundtable", version: "0.1.0" }, capabilities: {} });
  const [state, setState] = useState<ConversationState>();
  const [people, setPeople] = useState<Record<number, Participant>>({});
  const [turns, setTurns] = useState<Turn[]>([]);
  const [view, setView] = useState<RoomView>();
  const [problem, setProblem] = useState("");
  const [chosen, setSetup] = useState<DemoSetup>({ way: "realtime", medium: "text", brains: "scripts" });
  /** An App that opens later shows what runs already. */
  const setup: DemoSetup = view?.running ?? chosen;
  const [draft, setDraft] = useState("");
  const [ask, setAsk] = useState<string>();
  const [unanswered, setUnanswered] = useState(false);
  const [spoken, setSpoken] = useState<Spoken>();
  const seen = useRef(0);
  const lastTurn = useRef(0);

  const { attached, state: connection, sendApp, runCspExfilTest, lastCspTest } = useRealtimeApp({
    onApp(payload) {
      const message = parseViewMessage(payload);
      if (!message) {
        const other = payload as RoomView | Spoken | { type: "roundtable:error"; message: string };
        if (other.type === "roundtable:view") setView(other);
        else if (other.type === "roundtable:spoke") {
          lastTurn.current = Math.max(lastTurn.current, other.turn);
          setSpoken(other);
        }
        else if (other.type === "roundtable:error") setProblem(other.message);
        return;
      }
      if (message.type === "conversation/state") {
        setState(message);
        lastTurn.current = Math.max(lastTurn.current, message.heard.turn);
        setPeople((known) => ({ ...known, ...Object.fromEntries(message.participants.map((participant) => [participant.id, participant])) }));
        return;
      }
      if (message.seq !== undefined) {
        if (message.seq <= seen.current) return;
        seen.current = message.seq;
      }
      const key = `${message.from}/${message.turn}`;
      setTurns((all) => {
        const at = all.findIndex((turn) => turn.key === key);
        const turn = at < 0 ? { key, from: message.from, text: "", done: false, sound: false } : all[at]!;
        const next: Turn = message.type === "conversation/cut"
          ? { ...turn, text: turn.text.slice(0, message.at), cut: message, done: true, sound: turn.sound || message.soundMs > 0 }
          : { ...turn, text: turn.text.slice(0, message.at) + message.delta, done: Boolean(message.done) };
        return at < 0 ? [...all, next].slice(-60) : all.map((other, i) => i === at ? next : other);
      });
    },
  });
  const send = (input: RoomInput) => { setProblem(""); sendApp(input); };

  const joinedAs = attached?.connectionId;
  useEffect(() => {
    if (!joinedAs) return;
    seen.current = 0;
    lastTurn.current = 0;
    setTurns([]);
    sendApp({ type: "conversation/join", since: 0 });
  }, [joinedAs, sendApp]);

  const you = state?.you;
  useEffect(() => {
    if (!spoken || you === undefined) return;
    const next: Turn = { key: `${you}/${spoken.turn}`, from: you, text: spoken.words ?? "", done: spoken.words !== undefined, sound: true };
    setTurns((all) => all.some(({ key }) => key === next.key) ? all.map((turn) => turn.key === next.key ? next : turn) : [...all, next]);
  }, [spoken, you]);

  const say = (text: string) => {
    const turn = ++lastTurn.current;
    sendApp({ type: "conversation/say", turn, at: 0, delta: text, done: true, interrupt: true });
    setTurns((all) => [...all, { key: `${state!.you}/${turn}`, from: state!.you, text, done: true, sound: false }]);
  };
  const agents = state?.participants.filter(({ kind }) => kind === "agent") ?? [];
  useEffect(() => {
    if (!ask || !view?.running || agents.length < DEMO_AGENTS.length) return;
    setAsk(undefined);
    say(ask);
  });
  const scripted = view?.running?.brains === "scripts";
  const last = turns.at(-1);
  const question = scripted && last?.done && last.from === state?.you ? last.key : undefined;
  useEffect(() => {
    setUnanswered(false);
    if (!question) return;
    const timer = setTimeout(() => setUnanswered(true), 4_000 + (view?.running?.way === "wake" ? view.wakeMs : 0));
    return () => clearTimeout(timer);
  }, [question]);

  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.parentElement?.scrollTo({ top: end.current.offsetTop }); }, [turns]);
  const speaking = useMemo(() => new Set(state?.speaking.map(({ from }) => from)), [state]);
  const running = view?.running;
  const live = connection === "open" && state !== undefined;

  const available = setup.brains === "scripts" || (setup.brains === "text-model" ? Boolean(view?.brains.textModel) : view?.brains.voiceModels);
  const joining = Boolean(running) && agents.length < DEMO_AGENTS.length;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (draft.trim()) say(draft.trim());
    setDraft("");
  };

  return (
    <main className="app">
      <header>
        <div>
          <h1>Agent roundtable</h1>
          <p>Agents from different hosts talk to each other live. You can stop them or join in at any time.</p>
        </div>
        <span className={`connection ${live ? "live" : ""}`} role="status"><i />{live ? "Connected" : "Waiting for your host"}</span>
      </header>

      <section className="setup" aria-label="Demo">
        <Choice label="Who answers" value={setup.brains} disabled={Boolean(running)}
          options={(Object.keys(ANSWERS) as Brains[]).map((brains) => [brains, ANSWERS[brains].label(view)])}
          onChange={(brains) => setSetup({ ...setup, brains, ...(brains === "voice-models" && { medium: "sound" as const, way: setup.way === "wake" ? "realtime" as const : setup.way }) })} />
        <Choice label="Agents use" value={setup.medium} disabled={Boolean(running) || setup.way === "wake" || setup.brains === "voice-models"}
          options={[["text", "Text"], ["sound", "Voice"]]} onChange={(medium) => setSetup({ ...setup, medium })} />
        <Choice label="How words travel" value={setup.way} disabled={Boolean(running)}
          options={(["wake", "events", "realtime"] as const).map((way) => [way, WAYS[way].label])}
          onChange={(way) => setSetup({ ...setup, way, ...(way === "wake" && { medium: "text" as const, brains: setup.brains === "voice-models" ? "scripts" as const : setup.brains }) })} />
        {running
          ? <button onClick={() => send({ type: "roundtable:stop" })}><Square size={15} />End the demo</button>
          : <button className="primary" disabled={!live || !available} onClick={() => { setAsk(setup.brains === "scripts" ? QUESTION : undefined); send({ type: "roundtable:start", setup: chosen }); }}>
              <Play size={15} />{setup.brains === "scripts" ? "Start the script" : "Bring in three agents"}
            </button>}
        {view && <p className="hint">{ANSWERS[setup.brains].hint(view)}</p>}
        {view && <p className="hint">{WAYS[setup.way].hint(view)}</p>}
        {(problem || running?.error) && <p className="problem" role="alert">{problem || running?.error}</p>}
      </section>

      <div className="columns">
        <section className="talk" aria-label="Conversation">
          <ul className="people">
            {state?.participants.map((participant) => (
              <li key={participant.id} className={`${colour(participant.id)} ${speaking.has(participant.id) ? "speaking" : ""}`}>
                <span className="face">{participant.kind === "agent" ? <Bot size={20} /> : participant.name.slice(0, 1)}</span>
                <span><b>{participant.name}</b><small>{speaking.has(participant.id) ? "speaking" : participant.kind === "agent" ? "agent" : "person"}</small></span>
                {participant.kind === "agent" && (
                  <button className="quiet" aria-label={`Remove ${participant.name}`} title="Remove" onClick={() => send({ type: "roundtable:remove", id: participant.id })}><X size={14} /></button>
                )}
              </li>
            ))}
          </ul>
          <div className="turns" aria-live="polite">
            {turns.length === 0 && (
              <p className="empty">{joining ? "The agents are joining…" : running && !scripted ? "They are listening. Ask them anything, typed or aloud." : "Nobody has spoken yet."}</p>
            )}
            {turns.map((turn) => (
              <article key={turn.key} className={`${colour(turn.from)} ${turn.done ? "" : "open"} ${turn.from === state?.you ? "mine" : ""}`}>
                <b>{people[turn.from]?.name ?? "Someone"}</b>
                <p>
                  {turn.text || (turn.done && !turn.cut ? "(spoke, not written down)" : "")}
                  {!turn.done && <span className="caret" />}
                  {turn.cut && <em> {REASONS[turn.cut.reason]}{turn.cut.by ? ` by ${people[turn.cut.by]?.name ?? "someone"}` : ""}</em>}
                </p>
              </article>
            ))}
            {unanswered && question && <p className="empty">No answer. The scripts have no line for this. Choose a model under “Who answers” to ask your own questions.</p>}
            <div ref={end} />
          </div>
          {state?.paused && (
            <div className="paused" role="status">
              <span>{state.paused === "limit" ? `The agents took ${state.rules.agentTurns} turns without you, so they stopped.` : "You stopped the agents."}</span>
              <button onClick={() => sendApp({ type: "conversation/pause", paused: false })}>Let them go on</button>
            </div>
          )}
          <form onSubmit={submit}>
            <button type="button" className="stop" disabled={!live || state.paused === "person"} onClick={() => sendApp({ type: "conversation/pause", paused: true })}><Hand size={15} />Stop agents</button>
            <input aria-label="Say something" placeholder="Say something. It interrupts whoever speaks." value={draft} onChange={(event) => setDraft(event.target.value)} />
            <button type="submit" disabled={!live || !draft.trim()}><Send size={15} />Say</button>
          </form>
          {view && (
            <p className="hint">
              <b>To speak,</b> turn on the microphone in your host. {view.hearing.words
                ? "Your words are written down on this computer, so agents that only read can follow."
                : `Your words are not written down here: ${view.hearing.problem} Only voice models can understand you, so type to the others.`}
            </p>
          )}
        </section>

        <aside>
          <section>
            <h2>Rules</h2>
            {state && <>
              <label><input type="checkbox" checked={state.rules.oneAtATime} onChange={({ target }) => send({ type: "roundtable:rules", oneAtATime: target.checked })} />One speaker at a time</label>
              <label><input type="checkbox" checked={state.rules.interruptions === "anyone"} onChange={({ target }) => send({ type: "roundtable:rules", interruptions: target.checked ? "anyone" : "people" })} />Agents may interrupt each other</label>
              <p className="budget"><meter min={0} max={state.rules.agentTurns} value={state.agentTurnsLeft} />{state.agentTurnsLeft} of {state.rules.agentTurns} turns left without you</p>
            </>}
          </section>
          <Invite invitations={view?.invitations ?? []} disabled={!live} onInvite={(name) => send({ type: "roundtable:invite", name })} />
        </aside>
      </div>

      {Boolean(view?.runs.length) && <Runs runs={view!.runs} />}

      <footer>
        <button onClick={() => void runCspExfilTest()}><ShieldCheck size={15} />Test CSP (connect-src 'none')</button>
        {lastCspTest && <span role="status">{lastCspTest.blocked ? "Blocked: this App cannot open connections of its own." : lastCspTest.detail}</span>}
      </footer>
    </main>
  );
}

function Choice<T extends string>({ label, value, options, disabled, onChange }: {
  label: string; value: T; options: Array<[T, string]>; disabled?: boolean; onChange: (value: T) => void;
}) {
  return (
    <fieldset disabled={disabled}>
      <legend>{label}</legend>
      <div className="choice">{options.map(([option, text]) => (
        <button key={option} type="button" aria-pressed={option === value} onClick={() => onChange(option)}>{text}</button>
      ))}</div>
    </fieldset>
  );
}

function Invite({ invitations, disabled, onInvite }: { invitations: RoomView["invitations"]; disabled: boolean; onInvite: (name: string) => void }) {
  const [name, setName] = useState("");
  return (
    <section>
      <h2>Invite another agent</h2>
      <p>It hears everything said from then on, and acts for whoever runs it.</p>
      <form onSubmit={(event) => { event.preventDefault(); onInvite(name); setName(""); }}>
        <input aria-label="Name of the agent" placeholder="Name" value={name} maxLength={40} onChange={(event) => setName(event.target.value)} />
        <button type="submit" disabled={disabled || !name.trim()}><UserPlus size={15} />Invite</button>
      </form>
      {invitations.map(({ name, code }) => <p key={code} className="code"><b>{name}</b> <code>{code}</code></p>)}
    </section>
  );
}

function Runs({ runs }: { runs: RunSummary[] }) {
  const cells: Array<[string, (run: RunSummary) => ReactNode]> = [
    ["First reply", (run) => seconds(run.replyMs)],
    ["Last answer over", (run) => seconds(run.tookMs)],
    ["Of that, simulated start", (run) => run.way === "wake" ? seconds(run.simulatedMs) : "none"],
    ["Quiet between agents", (run) => seconds(run.gapMs)],
    ["Turns", (run) => run.turns],
    ["Interruptions", (run) => run.interruptions],
    ["Sent after being stopped", (run) => run.medium === "sound" ? `${run.lateMs} ms of sound` : `${run.lateChars} characters`],
  ];
  return (
    <section className="runs">
      <h2>Your runs</h2>
      <table>
        <thead><tr><th>How words travelled</th>{cells.map(([title]) => <th key={title}>{title}</th>)}</tr></thead>
        <tbody>{runs.map((run) => (
          <tr key={run.id}><th>{WAYS[run.way].label}, {run.medium === "sound" ? "voice" : "text"}{run.brains === "scripts" ? ", scripts" : ", models"}</th>{cells.map(([title, cell]) => <td key={title}>{cell(run)}</td>)}</tr>
        ))}</tbody>
      </table>
      <p>The first two times count from the end of your first question, or of your last sound if you spoke. Everything runs on this computer, so the network adds almost nothing here. The repeatable test with delays is in evidence/.</p>
    </section>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
