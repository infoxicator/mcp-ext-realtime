import type { ObservationContent, RealtimeSource } from "@mcp-realtime/ext-realtime/protocol";
import {
  arrivalDifference, BYTES_INCLUDED, DELAYS, markChanges, offeredWays, STATE_WAYS, StateComparison, summarize,
  type Comparison, type SideView, type StateWay, type TimelineRow,
} from "@mcp-realtime/state-compare";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { ConnectedServer } from "./mcp-client";
import type { SourceState } from "./sources";

const SIDES: Record<StateWay, { title: string; how: string; advantage: string; cost: string }> = {
  resource: {
    title: "Subscribed resource", how: "The server says that the state changed, and the host reads it.",
    advantage: "Already in MCP.", cost: "One more round trip and one request for each update.",
  },
  observations: {
    title: "Observations", how: "The server sends the state on the live connection.",
    advantage: "No extra request, on the same connection as media and input.", cost: "A new message type for something MCP can already do.",
  },
};

interface CompareProps {
  live: SourceState;
  feeds: Array<{ server: ConnectedServer; source: RealtimeSource }>;
  sharing: boolean;
  modelLabel: string;
  /** Called when a model runs elsewhere in the host while this view is open. */
  stateUsedRef: RefObject<(() => void) | null>;
  onOpen: (server: ConnectedServer, source: RealtimeSource) => void;
  ask: (question: string, state: ObservationContent[], signal: AbortSignal) => Promise<string>;
}

/** Follows one source both ways at once, so that people can judge the difference themselves. */
export function Compare(props: CompareProps) {
  const { live, feeds, onOpen } = props;
  const offered = live.status === "open" ? offeredWays(live.source) : [];
  return (
    <section id="compare-view" className="compare" aria-label="Compare">
      <header>
        <h2>Two ways to give a model live state</h2>
        <p className="muted">
          Both sides follow the same source at the same time. The working group has not chosen between them:{" "}
          <a href="/discussion.md" target="_blank" rel="noreferrer">question 1 in discussion.md</a>.
        </p>
      </header>
      {live.status === "open" && offered.length === 2 && live.connection
        ? <Running key={live.connection.connectionId} {...props} live={{ ...live, connection: live.connection }} />
        : live.status === "open" ? (
          <p className="compare-note" role="status">
            {offered.length === 0 ? `${live.source.title} has no live state for a model, so there is nothing to compare.`
              : offered.length === 1 ? `${live.source.title} offers only ${offered[0] === "resource" ? "a subscribed resource" : "observations"}, so there is nothing to compare.`
                : "Observations need the live connection. Choose Connect above to compare."}
          </p>
        ) : <p className="compare-note" role="status">{live.status === "connecting" ? "Connecting…" : "Open a source to compare."}</p>}
      {(live.status !== "open" || offered.length < 2) && (
        <ul className="compare-sources" aria-label="Sources">
          {feeds.map(({ server, source }) => {
            const ways = offeredWays(source);
            return (
              <li key={`${server.url}:${source.id}`}>
                <span><strong>{source.title}</strong> <small className="muted">{server.name}</small></span>
                {ways.length === 2
                  ? <button type="button" className="button secondary" disabled={live.status === "connecting"} onClick={() => onOpen(server, source)}>Compare</button>
                  : <small className="muted">{ways.length === 0 ? "No live state" : ways[0] === "resource" ? "Only a subscribed resource" : "Only observations"}</small>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

type OpenLive = Extract<SourceState, { status: "open" }> & { connection: NonNullable<Extract<SourceState, { status: "open" }>["connection"]> };

function Running({ live, sharing, modelLabel, stateUsedRef, ask }: CompareProps & { live: OpenLive }) {
  const { connection, server, source } = live;
  const [comparison, setComparison] = useState<StateComparison | null>(null);
  const [data, setData] = useState<Comparison | null>(null);
  const [error, setError] = useState("");
  const [delay, setDelay] = useState<number>(0);
  const delayRef = useRef(delay);

  useEffect(() => {
    const abort = new AbortController();
    let started: StateComparison | undefined;
    let frame = 0;
    setError("");
    StateComparison.start({ url: server.url, source, connection, delay: delayRef.current }, abort.signal).then((next) => {
      if (abort.signal.aborted) return void next.close();
      started = next;
      // At most once a frame, so that drawing does not add to the times.
      const show = () => { frame ||= requestAnimationFrame(() => { frame = 0; setData(next.ledger.read()); }); };
      next.ledger.onChange(show);
      show();
      stateUsedRef.current = () => next.ledger.used();
      setComparison(next);
    }, (reason: unknown) => {
      if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => {
      abort.abort();
      cancelAnimationFrame(frame);
      stateUsedRef.current = null;
      setComparison(null);
      setData(null);
      void started?.close();
    };
    // The source object is new after each change to the live state, but one connection has one source.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection, server.url]);

  const changeDelay = (value: number) => {
    delayRef.current = value;
    setDelay(value);
    if (!comparison) return;
    comparison.delay = value;
    // Times and totals from another delay would mislead.
    comparison.ledger.reset();
  };

  if (error) return <p className="compare-note" role="alert">Could not compare: {error}</p>;
  if (!comparison || !data) return <p className="compare-note" role="status">Starting both sides…</p>;
  return (
    <>
      <div className="compare-controls">
        <fieldset>
          <legend>Simulated network delay, both sides</legend>
          {DELAYS.map((value) => (
            <button key={value} type="button" className="button secondary" aria-pressed={delay === value} onClick={() => changeDelay(value)}>
              {value === 0 ? "None" : `${value} ms`}
            </button>
          ))}
        </fieldset>
        <button type="button" className="button quiet" onClick={() => comparison.ledger.reset()}>Start totals again</button>
      </div>
      {delay > 0 && (
        <p className="compare-simulated">
          Simulated: a round trip of {delay} ms. Every message on both sides is held back for {delay / 2} ms in each direction. The App and the video are not delayed.
        </p>
      )}
      {comparison.stopped && <p className="compare-note" role="alert">The subscription stopped: {comparison.stopped}</p>}
      <div className="compare-sides">
        {STATE_WAYS.map((way) => <Side key={way} way={way} sharing={sharing} side={data.sides[way]} same={data.sameState} />)}
      </div>
      <Timeline rows={data.rows} />
      <p className="compare-small muted">{BYTES_INCLUDED}</p>
      <Ask data={data} sharing={sharing} modelLabel={modelLabel} ask={ask} onUsed={() => comparison.ledger.used()} />
    </>
  );
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(3)} s`;
const number = new Intl.NumberFormat("en");

function Side({ way, side, same, sharing }: { way: StateWay; side: SideView; same: boolean; sharing: boolean }) {
  const { title, how, advantage, cost } = SIDES[way];
  const { updates, requests, bytes, replaced } = side.totals;
  return (
    <article className="compare-side" data-way={way} aria-label={title}>
      <header>
        <h3>{title}</h3>
        <span className="compare-status">{same ? "Same state on both sides" : side.behind ? "Behind the other side" : "Has the newer state"}</span>
      </header>
      <p className="muted compare-small">{how}</p>
      <h4>{sharing ? "What the model would receive now" : "Paused for the model. It would receive this after you resume"}</h4>
      <div className="compare-state">
        {side.content?.map((block, index) => {
          if (block.type === "image") return <img key={index} src={`data:${block.mimeType};base64,${block.data}`} alt="State from the server" />;
          const old = side.previous?.[index];
          return (
            <pre key={index}>
              {markChanges(old?.type === "text" ? old.text : undefined, block.text)
                .map((part, at) => part.changed ? <mark key={at}>{part.text}</mark> : part.text)}
            </pre>
          );
        })}
      </div>
      <p className="muted compare-small">Changes since the last update are marked. The host puts the same untrusted-content label around both.</p>
      <dl className="compare-totals">
        <div><dt>Updates</dt><dd>{number.format(updates)}</dd></div>
        <div><dt>Requests</dt><dd>{number.format(requests)}</dd></div>
        <div><dt>Bytes</dt><dd>{number.format(bytes)}</dd></div>
        <div><dt>Replaced before the model used them</dt><dd>{number.format(replaced)}</dd></div>
      </dl>
      <p className="compare-tradeoff"><strong>Main advantage:</strong> {advantage} <strong>Main cost:</strong> {cost}</p>
    </article>
  );
}

const SCALE_MS = 500;

function Timeline({ rows }: { rows: TimelineRow[] }) {
  return (
    <section className="compare-timeline" aria-label="Timeline">
      <h3>When each update arrived</h3>
      <p className="muted compare-small">
        Updates are matched by their content. The difference is between the two arrivals. The host does not know when the state changed on the server.
      </p>
      <table>
        <thead><tr><th>What changed</th><th>Subscribed resource</th><th>Observations</th><th>Difference</th></tr></thead>
        <tbody>
          {[...rows].reverse().slice(0, 40).map((row, index, all) => {
            const newest = index === 0;
            const cell = (way: StateWay) => row.at[way] !== undefined ? seconds(row.at[way]) : newest ? "Not yet" : "Not received";
            return (
              <tr key={row.id}>
                <td className="compare-snippet">{summarize(row.content, all[index + 1]?.content)}</td>
                <td>{row.id === 1 ? "Start" : cell("resource")}</td>
                <td>{row.id === 1 ? "Start" : cell("observations")}</td>
                <td>{row.id === 1 ? "" : <Difference row={row} />}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function Difference({ row }: { row: TimelineRow }) {
  if (row.ambiguous) return <span title="This state arrived more than once, so the two times may belong to different changes.">Unsure match</span>;
  const difference = arrivalDifference(row);
  if (difference === undefined) return <>—</>;
  const later: StateWay = difference >= 0 ? "resource" : "observations";
  const amount = Math.abs(difference);
  return (
    <span className="compare-difference">
      <span className="compare-track" aria-hidden="true">
        <i data-way={later === "resource" ? "observations" : "resource"} style={{ left: 0 }} />
        <i data-way={later} style={{ left: `${Math.min(amount / SCALE_MS, 1) * 100}%` }} />
      </span>
      {amount < 1 ? "Less than 1 ms" : `${SIDES[later].title} ${Math.round(amount)} ms later`}
    </span>
  );
}

type Answer = { text?: string; error?: string };

function Ask({ data, sharing, modelLabel, ask, onUsed }: {
  data: Comparison; sharing: boolean; modelLabel: string; ask: CompareProps["ask"]; onUsed: () => void;
}) {
  const [question, setQuestion] = useState("What is happening right now?");
  const [asked, setAsked] = useState<{ same: boolean; answers: Partial<Record<StateWay, Answer>> } | null>(null);
  const running = Boolean(asked) && Object.keys(asked!.answers).length < 2;
  const abortRef = useRef<AbortController>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const text = question.trim();
    if (!text || running) return;
    const abort = abortRef.current = new AbortController();
    setAsked({ same: data.sameState, answers: {} });
    onUsed();
    for (const way of STATE_WAYS) {
      const done = (answer: Answer) => {
        if (!abort.signal.aborted) setAsked((current) => current && { ...current, answers: { ...current.answers, [way]: answer } });
      };
      ask(text, data.sides[way].content ?? [], abort.signal)
        .then((answer) => done({ text: answer }), (error: unknown) => done({ error: error instanceof Error ? error.message : String(error) }));
    }
  };

  return (
    <form className="compare-ask" aria-label="Ask with both states" onSubmit={submit}>
      <div className="compare-ask-row">
        <input value={question} aria-label="Question" onChange={(event) => setQuestion(event.target.value)} />
        <button type="submit" className="button secondary" disabled={running || !sharing || !question.trim()}>
          {running ? "Asking…" : `Ask ${modelLabel} with each state`}
        </button>
      </div>
      <p className="muted compare-small">
        {sharing ? "Sends two requests with the selected model and your API key: the same question, each with one side’s state. No tools, video or earlier messages."
          : "The model is paused. Choose Resume above to ask."}
      </p>
      {asked && (
        <>
          <div className="compare-sides" aria-live="polite">
            {STATE_WAYS.map((way) => {
              const answer = asked.answers[way];
              return (
                <div key={way} className="compare-answer" data-way={way}>
                  <h4>Answer with {way === "resource" ? "the subscribed resource" : "observations"}</h4>
                  <p>{answer?.text ?? (answer?.error ? `Failed: ${answer.error}` : "Waiting…")}</p>
                </div>
              );
            })}
          </div>
          <p className="muted compare-small">
            {asked.same ? "Both sides had the same state, so any difference between the answers is chance." : "The sides had different states when you asked."}
          </p>
        </>
      )}
    </form>
  );
}
