/** Summaries and tables for the poor-network tests. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { spread } from "../lib/util.js";

type Row = Record<string, any>;
const numbers = (rows: Row[], pick: (row: Row) => unknown) => rows.map(pick).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
const mean = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);

/** One row for each condition and option. Delays from all repeats are pooled; the median of each repeat is kept to show the spread. */
export function summariseNetwork(rows: Row[]): Row[] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) groups.set(`${row.condition}|${row.arm}`, [...(groups.get(`${row.condition}|${row.arm}`) ?? []), row]);
  return [...groups.values()].map((all) => {
    const good = all.filter((row) => !row.error);
    const average = (key: string) => mean(numbers(good, (row) => row[key]));
    const keys = [...new Set(good.flatMap((row) => Object.keys(row)))].filter((key) => good.some((row) => typeof row[key] === "number") && key !== "seed");
    return {
      condition: all[0]!.condition, arm: all[0]!.arm, runs: good.length, failed: all.length - good.length,
      delayMs: spread(good.flatMap((row) => row.delays ?? [])), p50PerRunMs: good.map((row) => spread(row.delays ?? [])?.p50 ?? null),
      ...(good.some((row) => row.stopDelays) && { stopMs: spread(good.flatMap((row) => row.stopDelays)) }),
      ...(good.some((row) => row.behindLiveMs) && {
        behindP50Ms: mean(numbers(good, (row) => row.behindLiveMs?.p50)), behindP95Ms: mean(numbers(good, (row) => row.behindLiveMs?.p95)), behindMaxMs: Math.max(...numbers(good, (row) => row.behindLiveMs?.max)) }),
      ...(good.some((row) => row.recoveredAfterMs !== undefined) && { recoveredAfterPerRunMs: good.map((row) => row.recoveredAfterMs), worstBehindPerRunMs: good.map((row) => row.worstBehindMs) }),
      ...(good.some((row) => row.longestFreezeMs !== undefined) && { longestFreezePerRunMs: good.map((row) => row.longestFreezeMs) }),
      ...(good.some((row) => row.server?.concealed?.concealedMs !== undefined) && { concealedMsPerRun: good.map((row) => row.server.concealed.concealedMs) }),
      ...(good.some((row) => row.replyTook?.length) && { replyTookMs: spread(good.flatMap((row) => row.replyTook)) }),
      ...(good.some((row) => row.udpRttMs) && { udpRttMs: good[0]!.udpRttMs }),
      average: Object.fromEntries(keys.map((key) => [key, average(key)])),
      timerLatenessP99Ms: Math.max(0, ...numbers(good, (row) => Math.max(row.eventLoop?.p99Ms ?? 0, row.server?.eventLoop?.p99Ms ?? 0))),
    };
  });
}

const table = (head: string[], rows: Array<Array<string | number>>) =>
  [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((row) => `| ${row.join(" | ")} |`)].join("\n");
const n = (value: number | null | undefined, digits = 0) => (value === null || value === undefined || !Number.isFinite(value) ? "–" : value.toLocaleString("en-US", { maximumFractionDigits: digits }));
const three = (value: Row | null) => (value ? `${n(value.p50)} / ${n(value.p95)} / ${n(value.max)}` : "nothing arrived");
const list = (values: Array<number | null>) => values.map((value) => (value === null ? "never" : n(value))).join(", ");
const failed = (row: Row) => (row.failed ? ` (${row.failed} failed)` : "");

const sections: Record<string, { title: string; note: string; table: (rows: Row[]) => string }> = {
  probe: {
    title: "Check of the network conditions", note: "Measured between the containers before the tests: 1,500 UDP packets, then one TCP download for 5 seconds, both through the same rules. Loss is for a round trip, so about twice the loss in one direction.",
    table: (rows) => table(["Condition", "UDP round trip, median / 95th / worst ms", "UDP lost", "Out of order", "TCP kbit/s"],
      rows.map((row) => [row.condition, three(row.udpRttMs), `${n(row.average.udpLostPercent, 1)}%`, n(row.average.udpOutOfOrder), n(row.average.tcpKbit)])),
  },
  watching: {
    title: "5. Watching on a poor network", note: "Delay is from capture to a frame the host can use. Behind live is the age of the newest picture, sampled all the time. Median / 95th / worst, in ms. Quality is against the original picture; above about 35 dB is good.",
    table: (rows) => table(["Condition", "Option", "Frame delay", "Frames never seen", "Behind live, median / 95th / worst", "Longest freeze per run", "Fresh again after, per run", "Quality dB", "Server sent kbit/s", "Connect ms"],
      rows.map((row) => [row.condition, row.arm + failed(row), three(row.delayMs), `${n(row.average.framesLostPercent, 1)}%`, `${n(row.behindP50Ms)} / ${n(row.behindP95Ms)} / ${n(row.behindMaxMs)}`,
        list(row.longestFreezePerRunMs ?? []), row.recoveredAfterPerRunMs ? list(row.recoveredAfterPerRunMs) : "", n(row.average.qualityDb, 1), n(row.average.downKbit), n(row.average.connectMs)])),
  },
  listening: {
    title: "6. Listening on a poor network", note: "Delay is from the end of a spoken word to the host holding it: median / 95th / worst, in ms. Concealed sound was lost or late, so the receiver made something up.",
    table: (rows) => table(["Condition", "Option", "Delay", "Of which the reply on its way back", "Median per run", "Words lost", "Wrong words per run", "Concealed ms per run", "Host sent kbit/s", "Connect ms"],
      rows.map((row) => [row.condition, row.arm + failed(row), three(row.delayMs), row.replyTookMs ? three(row.replyTookMs) : "", list(row.p50PerRunMs), `${n(row.average.wordsLostPercent, 1)}%`, n(row.average.wrongWords, 1), row.concealedMsPerRun ? list(row.concealedMsPerRun) : "0", n(row.average.upKbit), n(row.average.connectMs)])),
  },
  conversation: {
    title: "7. Spoken conversation", note: "First sound is from the end of the user's sentence, and includes the 300 ms of quiet that ends a turn. Stop is from the start of an interruption to the last sound of the old reply, and includes the 60 ms of speech that counts as one. Median / 95th / worst, in ms.",
    table: (rows) => table(["Condition", "Option", "First sound of the reply", "Reply stops", "Silent gaps per reply, ms", "Longest gap, ms", "No answer", "Turns per run", "Connect ms"],
      rows.map((row) => [row.condition, row.arm + failed(row), three(row.delayMs), three(row.stopMs), n(row.average.gapMsPerReply), n(row.average.longestGapMs), n(row.average.unanswered, 1), n(row.average.turns, 1), n(row.average.connectMs)])),
  },
  control: {
    title: "8. A person controls remote video", note: "Delay is from each move or key press to the first picture that shows it: median / 95th / worst, in ms. The page redraws every 33 ms.",
    table: (rows) => table(["Condition", "Option", "Input to visible change", "Median per run", "Changed pictures/s", "Never seen, per run", "Host sent kbit/s", "Server sent kbit/s", "Connect ms"],
      rows.map((row) => [row.condition, row.arm + failed(row), three(row.delayMs), list(row.p50PerRunMs), n(row.average.viewsPerSecond, 1), n(row.average.notSeen, 1), n(row.average.upKbit), n(row.average.downKbit), n(row.average.connectMs)])),
  },
};

export function writeNetworkReport(results: string): void {
  const parts = Object.entries(sections).flatMap(([name, section]) => {
    const path = `${results}network-${name}.json`;
    if (!existsSync(path)) return [];
    const report = JSON.parse(readFileSync(path, "utf8"));
    const lateness = Math.max(...report.summary.map((row: Row) => row.timerLatenessP99Ms));
    return [`## ${section.title}\n\n${section.note}\n\n${section.table(report.summary)}\n\n${report.runs} runs of each on ${report.date} (UTC), commit ${report.commit}${report.sourceChanged ? " with uncommitted changes" : ""}, ` +
      `${report.pairs} pairs of containers at a time. CPU busy, whole machine: ${n(report.load.macCpuBusyPercent)}% of ${report.machine.cores} cores; load average before each repeat: ${report.load.loadAverageBeforeEachRepeat.map((value: number) => n(value, 1)).join(", ")}. Worst timer lateness, 99th percentile: ${n(lateness, 1)} ms.\n`];
  });
  if (parts.length) writeFileSync(`${results}network-tables.md`, `# Results on poor networks\n\nGenerated by \`src/netlab/report.ts\` from the JSON files in this folder. Do not edit.\n\n${parts.join("\n")}`);
}
