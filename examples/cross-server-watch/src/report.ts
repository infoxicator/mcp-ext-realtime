import { spread } from "../../../evidence/src/lib/util.js";
import { ARMS, WATCHERS, type AskRow, type RunResult, type WatchRow } from "./run.js";
import { CONDITIONS, type Condition } from "./world.js";

const table = (head: string[], rows: Array<Array<string | number>>) =>
  [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((row) => `| ${row.join(" | ")} |`)].join("\n");
const mean = (values: number[]) => values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : 0;
const range = (values: number[]) => { const all = spread(values); return all ? `${Math.round(all.p50)} / ${Math.round(all.max)}` : "-"; };

/** Anthropic counts about width x height / 750 tokens for an image, and text is about four characters a token. An estimate, not a bill. */
export const TOKENS_PER_IMAGE = Math.round(320 * 180 / 750);
const tokens = ({ textChars, images }: AskRow["cost"]) => Math.round(textChars / 4 + images * TOKENS_PER_IMAGE);

const DESCRIBED: Record<Condition, string> = {
  clean: "Good conditions", "clocks-wrong": "Servers' clocks are 0.3 to 2.5 s off, and say that they do not know", "late-telemetry": "Measurements arrive up to 2.5 s late and out of order",
  "network-lost": "The host has no network for 3 s around the incident", "camera-refused": "The user refuses the camera", "short-server-memory": "Servers keep only 3 s",
};

export function report(results: RunResult[], failed: Array<{ job: string }>, repeated: number): string {
  const asks = (arm: string, condition?: Condition) => results.filter(({ scenario }) => !condition || scenario.condition === condition).flatMap((run) => run.asks.filter((row) => row.arm === arm));
  const answers = (rows: AskRow[], what: "order" | "sound") => {
    const count = (mark: string) => rows.filter(({ marks }) => marks[what] === mark).length;
    const [right, undecided, wrong] = [count("right"), count("undecided"), count("wrong")];
    return `${right}/${rows.length}${undecided ? `, ${undecided} undecided` : ""}${wrong ? `, **${wrong} wrong**` : ""}`;
  };
  const actions = (rows: Array<{ action: string }>) => {
    const count = (...names: string[]) => rows.filter(({ action }) => names.includes(action)).length;
    const parts = [["cautious", "cautious"], ["missed", "**missed**"], ["false alarm", "**false alarm**"], ["wrong kind", "**wrong kind**"]].flatMap(([name, label]) => count(name!) ? [`${count(name!)} ${label}`] : []);
    return [`${count("right", "right, none")}/${rows.length}`, ...parts].join(", ");
  };
  const out: string[] = [`${results.length} incidents${failed.length ? `, and ${failed.length} runs that failed: ${failed.map(({ job }) => job).join(", ")}` : ""}. `
    + `Event loop lateness, 99th percentile: ${range(results.map(({ eventLoopP99Ms }) => eventLoopP99Ms))} ms (median / worst run). `
    + `${repeated} runs were repeated because they failed or the computer was too busy.`];

  for (const condition of CONDITIONS) {
    const some = results.filter(({ scenario }) => scenario.condition === condition);
    if (!some.length) continue;
    out.push(`### ${DESCRIBED[condition]} (${condition}, ${some.length} incidents)`, table(["", "Order", "Sound", "Report"], ARMS.map(({ name }) => {
      const rows = asks(name, condition);
      return [name, answers(rows, "order"), answers(rows, "sound"), actions(rows)];
    })));
  }

  const kinds = [...new Set(results.filter(({ scenario }) => scenario.condition === "clean").map(({ scenario }) => scenario.kind))];
  if (kinds.length > 1) {
    out.push("### Good conditions, by kind of incident: order right", table(["", ...kinds], ARMS.map(({ name }) => [name, ...kinds.map((kind) => {
      const rows = results.filter(({ scenario }) => scenario.condition === "clean" && scenario.kind === kind).flatMap((run) => run.asks.filter((row) => row.arm === name));
      const wrong = rows.filter(({ marks }) => marks.order === "wrong").length;
      return `${rows.filter(({ marks }) => marks.order === "right").length}/${rows.length}${wrong ? `, **${wrong} wrong**` : ""}`;
    })])));
  }

  const clean = results.filter(({ scenario }) => scenario.condition === "clean");
  if (clean.length) {
    out.push("### What one question costs, in good conditions (means)", table(["", "Following, KB", "Asking, KB", "HTTP requests", "Model turns", "Images", "Text, characters", "Tokens, estimate"], ARMS.filter(({ group }) => group === "delivery").map(({ name, feed }) => {
      const rows = asks(name, "clean");
      const feeds = clean.flatMap((run) => run.feeds.filter((row) => row.feed === feed));
      return [name, mean(feeds.map(({ followKB }) => followKB)), mean(rows.map(({ askKB }) => askKB)), mean(feeds.map(({ requests }) => requests)),
        mean(rows.map(({ cost }) => cost.turns)), mean(rows.map(({ cost }) => cost.images)), mean(rows.map(({ cost }) => cost.textChars)), mean(rows.map(({ cost }) => tokens(cost)))];
    })));
  }

  out.push("### Keeping watch: when the model starts", table(["", "Report", "Report, good conditions", "Woken after the first sign, ms (median / worst)", "Reported after the last sign, ms (median / worst)", "Wakes", "Turns", "Tokens, estimate", "Stale actions refused"], WATCHERS.map(({ name }) => {
    const rows = results.flatMap((run) => run.watches.filter((row) => row.arm === name).map((row): WatchRow & { condition: Condition } => ({ ...row, condition: run.scenario.condition })));
    const good = rows.filter(({ condition }) => condition === "clean");
    return [name, actions(rows), actions(good), range(good.flatMap(({ wokeMs }) => wokeMs ?? [])), range(good.flatMap(({ delayMs }) => delayMs ?? [])),
      (rows.reduce((sum, { wakes }) => sum + wakes, 0) / rows.length).toFixed(1), mean(rows.map(({ cost }) => cost.turns)), mean(rows.map(({ cost }) => tokens(cost))), rows.reduce((sum, row) => sum + row.refusedStale, 0)];
  })));
  return out.join("\n\n");
}
