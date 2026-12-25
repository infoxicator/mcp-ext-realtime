import { useApp } from "@modelcontextprotocol/ext-apps/react";
import {
  parseViewMessage, type ConversationState, type Cut, type Participant,
} from "@mcp-realtime/conversation-profile/view";
import { useRealtimeApp } from "@mcp-realtime/ext-realtime/react";
import { Hand, Play, Send, ShieldCheck, Square, UserPlus, Volume2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { DEMO_AGENTS, type Brains, type DemoSetup, type RoomInput, type RoomView, type RunSummary, type ServiceView, type Spoken, type Way } from "./room-protocol.js";
import "./styles.css";

/** The scripts answer this. */
const QUESTION = "Checkout is slow. Please find the cause together.";
/** What each agent alone knows about. They have to talk to put it together. */
const KNOWS: Record<typeof DEMO_AGENTS[number], string> = {
  Logs: "Watches the payment service",
  Deploys: "Knows what was released, and when",
  Support: "Reads what customers report",
};
const EXAMPLES = ["Card payments are failing. How do we fix them fast?", "Can people still pay with gift cards?", "What should we tell customers?"];

const WAYS: Record<Way, { label: string; hint: (view: RoomView) => string }> = {
  wake: {
    label: "Events wake an agent",
    hint: (view) => `Each finished message starts an agent again. The start is simulated: ${view.wakeMs / 1000} s. Nobody can be interrupted.`,
  },
  events: { label: "Tools + Events, stays live", hint: () => "Agents stay in the conversation. Words travel by one tool and two Events." },
  realtime: { label: "Realtime", hint: () => "Agents stay in the conversation. Words and sound travel on one realtime connection." },
};
const ANSWERS: Record<Brains, { label: (view?: RoomView) => string; hint: (view: RoomView) => ReactNode }> = {
  "voice-models": {
    label: () => "GPT, Grok and Muse",
    hint: (view) => view.brains.voiceModels
      ? <>Three voice models, one for each agent. These are new sessions, not your own assistants. They cost money while connected.</>
      : <>Needs three keys when the server starts: <code>OPENAI_API_KEY</code>, <code>XAI_API_KEY</code> and <code>MODEL_API_KEY</code>.</>,
  },
  "text-model": {
    label: (view) => view?.brains.textModel ?? "One text model",
    hint: (view) => view.brains.textModel
      ? <>One model plays all three agents, each with its own facts. Ask it anything.</>
      : <>Needs <code>TEXT_MODEL_URL</code>, <code>TEXT_MODEL</code> and <code>TEXT_MODEL_KEY</code> when the server starts.</>,
  },
  scripts: {
    label: () => "Recorded demo",
    hint: () => <>No AI. It plays a fixed conversation about a slow checkout, and cannot answer other questions.</>,
  },
};
const REASONS: Record<Cut["reason"], string> = {
  interrupted: "stopped", busy: "too late", paused: "stopped by a person", limit: "stopped at the limit",
  silent: "went silent", left: "left", outdated: "too late, you had stepped in", error: "stopped after an error",
};

interface Turn { key: string; from: number; text: string; cut?: Cut; done: boolean; sound: boolean }
/** Why an agent did not get to act. */
const NOT_DONE: Record<string, string> = {
  unheard: "someone spoke first", speaking: "someone was speaking", tried: "someone wanted to speak", outdated: "you spoke first", person: "you have control", paused: "the agents are stopped",
  busy: "another agent was first", replaced: "it chose something else", withdrawn: "it took that back", left: "it lost its connection",
};
const APPROVAL = "Yes, go ahead.";
/** An agent of the demo keeps its colour from the start page. The others share the rest. */
const colour = ({ id, name }: { id: number; name?: string }) => {
  const agent = DEMO_AGENTS.findIndex((demo) => demo === name);
  return `c${agent < 0 ? [0, 1, 5][id % 3] : agent + 2}`;
};
const seconds = (ms?: number) => ms === undefined ? "–" : ms < 1_000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;

function App() {
  useApp({ appInfo: { name: "roundtable", version: "0.1.0" }, capabilities: {} });
  const [state, setState] = useState<ConversationState>();
  const [people, setPeople] = useState<Record<number, Participant>>({});
  const [turns, setTurns] = useState<Turn[]>([]);
  const [view, setView] = useState<RoomView>();
  const [problem, setProblem] = useState("");
  const [picked, setSetup] = useState<Partial<DemoSetup>>({});
  /** The best that this server can offer, unless the person picked something. */
  const best: Brains = view?.brains.voiceModels ? "voice-models" : view?.brains.textModel ? "text-model" : "scripts";
  const chosen: DemoSetup = { way: "realtime", medium: "sound", brains: best, ...picked };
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
  const running = view?.running;
  const scripted = running?.brains === "scripts";
  const last = turns.at(-1);
  const question = running && last?.done && last.from === you ? last.key : undefined;
  useEffect(() => {
    setUnanswered(false);
    if (!question) return;
    const timer = setTimeout(() => setUnanswered(true), (scripted ? 4_000 : 20_000) + (running?.way === "wake" ? view!.wakeMs : 0));
    return () => clearTimeout(timer);
  }, [question]);

  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.parentElement?.scrollTo({ top: end.current.offsetTop }); }, [turns]);
  const speaking = useMemo(() => new Set(state?.speaking.map(({ from }) => from)), [state]);
  const live = connection === "open" && state !== undefined;

  const available = setup.brains === "scripts" || (setup.brains === "text-model" ? Boolean(view?.brains.textModel) : view?.brains.voiceModels);
  const joining = Boolean(running) && agents.length < DEMO_AGENTS.length;
  const speaker = state?.speaking.map(({ from }) => people[from]).find((who) => who?.kind === "agent");
  const waitsForYou = scripted && !state?.speaking.length && last?.done && last.from !== you && /has to approve/.test(last.text);
  const youSpeak = you !== undefined && speaking.has(you);
  const started = Boolean(running) || agents.length > 0 || turns.length > 0;
  const now = joining ? "The agents are joining…"
    : youSpeak ? "Listening to you…"
      : speaker ? `${speaker.name} is speaking. Cut in whenever you like.`
        : view?.service?.actions.at(-1)?.state === "waiting" ? "Object now, if you do not want this."
        : state?.paused ? ""
          : agents.length === 0 ? "The demo is over."
            : turns.length === 0 ? "They are listening. Ask them something."
              : question && !unanswered ? "The agents are thinking…" : "Your turn, if you want it.";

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
          <p>Three agents each know one part of a problem. Ask a question, and they work it out by talking to each other. You can cut in at any time.</p>
        </div>
        <span className={`connection ${live ? "live" : ""}`} role="status"><i />{live ? "Connected" : "Waiting for your host"}</span>
      </header>

      {!running && (
        <section className="start" aria-label="Start">
          <ul className="cast">
            {DEMO_AGENTS.map((name, id) => <li key={name} className={colour({ id, name })}><span className="face">{name.slice(0, 1)}</span><span><b>{name}</b><small>{KNOWS[name]}</small></span></li>)}
          </ul>
          <Choice label="Who plays the agents?" value={setup.brains}
            options={(Object.keys(ANSWERS) as Brains[]).map((brains) => [brains, ANSWERS[brains].label(view)])}
            onChange={(brains) => setSetup({ ...picked, brains, ...(brains === "voice-models" && { medium: "sound" as const, way: setup.way === "wake" ? "realtime" as const : setup.way }) })} />
          {view && <p className="hint">{ANSWERS[setup.brains].hint(view)}</p>}
          <div className="go">
            <button className="primary" disabled={!live || !available} onClick={() => { setTurns([]); setAsk(setup.brains === "scripts" ? QUESTION : undefined); send({ type: "roundtable:start", setup }); }}>
              <Play size={16} />{setup.brains === "scripts" ? "Play the demo" : "Start talking"}
            </button>
            <label><input type="checkbox" checked={setup.medium === "sound"} disabled={setup.way === "wake" || setup.brains === "voice-models"}
              onChange={({ target }) => setSetup({ ...picked, medium: target.checked ? "sound" : "text" })} /><Volume2 size={15} />They speak aloud</label>
          </div>
        </section>
      )}
      {(problem || running?.error) && <p className="problem" role="alert">{problem || running?.error}</p>}

      {started && (
        <section className="talk" aria-label="Conversation">
          <div className="top">
            <ul className="people">
              {state?.participants.map((participant) => (
                <li key={participant.id} className={`${colour(participant)} ${speaking.has(participant.id) ? "speaking" : ""}`}>
                  <span className="face">{participant.name.slice(0, 1)}</span>
                  <b>{participant.name}</b>
                  {participant.kind === "agent" && !running && (
                    <button className="quiet" aria-label={`Remove ${participant.name}`} title="Remove" onClick={() => send({ type: "roundtable:remove", id: participant.id })}><X size={14} /></button>
                  )}
                </li>
              ))}
            </ul>
            {running && <small className="mode">{scripted ? "Recorded lines, no AI" : `Live answers: ${ANSWERS[running.brains].label(view)}`}<br />{WAYS[running.way].label}</small>}
            {running && <button onClick={() => send({ type: "roundtable:stop" })}><Square size={14} />End</button>}
          </div>
          {view?.service && state && (
            <Service service={view.service} yours={state.control.by === "person"} stopped={Boolean(state.paused)} disabled={!live}
              onTake={(by) => sendApp({ type: "conversation/control", by })} onInstall={(version) => send({ type: "roundtable:install", version })} />
          )}
          <p className="now" role="status">{now}</p>
          <div className="turns" aria-live="polite">
            {turns.map((turn) => (
              <article key={turn.key} className={`${colour({ id: turn.from, name: people[turn.from]?.name })} ${turn.done ? "" : "open"} ${turn.from === you ? "mine" : ""}`}>
                <b>{people[turn.from]?.name ?? "Someone"}</b>
                <p>
                  {turn.text || (turn.done && !turn.cut ? "(spoke, not written down)" : "")}
                  {!turn.done && <span className="caret" />}
                  {turn.cut && <em> {REASONS[turn.cut.reason]}{turn.cut.by ? ` by ${people[turn.cut.by]?.name ?? "someone"}` : ""}</em>}
                </p>
              </article>
            ))}
            {unanswered && question && <p className="empty">{scripted ? "The recorded demo has no answer to that. End it and pick a model to ask your own questions." : "Nobody answered. They may have nothing to add, so try another question."}</p>}
            {waitsForYou && <div className="examples"><button onClick={() => say(APPROVAL)}>{APPROVAL}</button></div>}
            {running && !scripted && !joining && turns.length === 0 && (
              <div className="examples">
                {EXAMPLES.map((example) => <button key={example} onClick={() => say(example)}>{example}</button>)}
              </div>
            )}
            <div ref={end} />
          </div>
          {state?.paused && (
            <div className="paused" role="status">
              <span>{state.paused === "limit" ? `The agents took ${state.rules.agentTurns} turns without you, so they stopped.` : "You stopped the agents."}</span>
              <button onClick={() => sendApp({ type: "conversation/pause", paused: false })}>Let them go on</button>
            </div>
          )}
          {agents.length > 0 && <>
            <form onSubmit={submit}>
              <input aria-label="Say something" placeholder="Type here, or just talk" value={draft} onChange={(event) => setDraft(event.target.value)} />
              <button type="submit" className="primary" disabled={!live || !draft.trim()}><Send size={15} />Say</button>
              <button type="button" className="stop" disabled={!live || state.paused === "person"} onClick={() => sendApp({ type: "conversation/pause", paused: true })}><Hand size={15} />Stop agents</button>
            </form>
            {view && <p className="hint">To talk, press “Send microphone” at the top of your host. {!view.hearing.words && `Only voice models will understand you: ${view.hearing.problem}`}</p>}
          </>}
        </section>
      )}

      <details className="advanced">
        <summary>Advanced: compare connections, rules, invite your own agent</summary>
        <div className="columns">
          <section>
            <h2>How the agents are connected</h2>
            <Choice label="Change it before you start" value={setup.way} disabled={Boolean(running)}
              options={(["wake", "events", "realtime"] as const).map((way) => [way, WAYS[way].label])}
              onChange={(way) => setSetup({ ...picked, way, ...(way === "wake" ? { medium: "text" as const, brains: setup.brains === "voice-models" ? "scripts" as const : setup.brains } : { medium: "sound" as const }) })} />
            {view && <p className="hint">{WAYS[setup.way].hint(view)}</p>}
          </section>
          <section>
            <h2>Rules</h2>
            {state && <>
              <label><input type="checkbox" checked={state.rules.oneAtATime} onChange={({ target }) => send({ type: "roundtable:rules", oneAtATime: target.checked })} />One speaker at a time</label>
              <label><input type="checkbox" checked={state.rules.interruptions === "anyone"} onChange={({ target }) => send({ type: "roundtable:rules", interruptions: target.checked ? "anyone" : "people" })} />Agents may interrupt each other</label>
              <p className="hint">They stop after {state.rules.agentTurns} turns without you. {state.agentTurnsLeft} left.</p>
            </>}
          </section>
          <Invite invitations={view?.invitations ?? []} disabled={!live} onInvite={(name) => send({ type: "roundtable:invite", name })} />
        </div>
        {Boolean(view?.runs.length) && <Runs runs={view!.runs} />}
        <footer>
          <button onClick={() => void runCspExfilTest()}><ShieldCheck size={15} />Test the sandbox</button>
          {lastCspTest && <span role="status">{lastCspTest.blocked ? "Blocked: this App cannot open connections of its own." : lastCspTest.detail}</span>}
        </footer>
      </details>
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

/** What the agents can act on. The person can take it from them at any moment, and hand it back. */
function Service({ service, yours, stopped, disabled, onTake, onInstall }: {
  service: ServiceView; yours: boolean; stopped: boolean; disabled: boolean; onTake: (by: "person" | "agents") => void; onInstall: (version: string) => void;
}) {
  const last = service.actions.at(-1);
  return (
    <div className={`service ${last?.state === "waiting" ? "waiting" : ""}`}>
      <span><b>Payment service {service.version}</b> <small>simulated</small></span>
      <span className="what" role="status">
        {yours ? "You have control." : !last ? "Agents can change it." : last.state === "waiting"
          ? `${last.by} installs ${last.version} in ${service.waitMs / 1000} s, unless someone speaks…`
          : last.state === "done" ? `${last.by} installed ${last.version}.` : `${last.version} was not installed: ${NOT_DONE[last.reason ?? ""] ?? last.reason}.`}
      </span>
      {yours && !stopped && service.versions.filter((version) => version !== service.version).map((version) => (
        <button key={version} disabled={disabled} onClick={() => onInstall(version)}>Install {version}</button>
      ))}
      {!stopped && <button disabled={disabled} onClick={() => onTake(yours ? "agents" : "person")}>{yours ? "Hand back" : "Take control"}</button>}
    </div>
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
