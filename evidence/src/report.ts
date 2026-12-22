/** Turns the saved JSON into results/tables.md. `pnpm report` redoes it without running any test. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

type Row = Record<string, any>;
const table = (head: string[], rows: Array<Array<string | number>>) =>
  [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((row) => `| ${row.join(" | ")} |`)].join("\n");
const seconds = (ms: number | null) => (ms === null ? "" : ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`);
const delay = (spread: Row | null) => (spread ? `${Math.round(spread.p50)} / ${Math.round(spread.p95)} / ${Math.round(spread.max)}` : "none arrived");
const kb = (value: number) => Math.round(value).toLocaleString("en-US");
const named = (row: Row) => `${row.arm}${row.intervalMs ? `, every ${seconds(row.intervalMs)}` : ""}${row.chunkMs ? `, ${seconds(row.chunkMs)} parts` : ""}`;

const sections: Record<string, (summary: any) => string> = {
  watching: (rows: Row[]) => [
    "## 1. Watching", "", "Missed appearances, as a percentage, by how long the truck was visible.", "",
    table(["Arm", ...Object.keys(rows[0]!.byDuration).sort((a, b) => Number(a) - Number(b)).map((d) => `${d} s`), "Requests/min", "Wire KB/min", "Images to model/min"],
      rows.map((row) => [named(row),
        ...Object.entries<Row>(row.byDuration).sort((a, b) => Number(a[0]) - Number(b[0])).map(([, cell]) => `${cell.missedPercent}%`),
        row.requestsPerMinute, kb(row.wireKBPerMinute), row.imagesToModelPerMinute])),
    "", "Delay from the truck appearing to its image arriving, for appearances that were seen: median / 95th / worst, in ms.", "",
    table(["Arm", ...Object.keys(rows[0]!.byDuration).sort((a, b) => Number(a) - Number(b)).map((d) => `${d} s`)],
      rows.map((row) => [named(row), ...Object.entries<Row>(row.byDuration).sort((a, b) => Number(a[0]) - Number(b[0])).map(([, cell]) => delay(cell.delayMs))])),
  ].join("\n"),
  "shared-control": ({ arms, input }: { arms: Row[]; input: Row[] }) => [
    "## 2. Shared control", "", "Delay is from the person's change to the host holding a state at least that new: median / 95th / worst, in ms.", "",
    table(["Round trip", "Arm", "Needs an App", "Delay", "Individual states never seen", "View out of date", "Requests/min", "Wire KB/min", "Characters received"],
      arms.map((row) => [`${row.rttMs} ms`, named(row), row.needsApp ? "yes" : "no", delay(row.host.delayMs), `${row.host.statesNeverSeenPercent}%`,
        `${row.host.stalePercent}%`, row.requestsPerMinute, kb(row.wireKBPerMinute), row.host.charsPerRun])),
    "", "The same pushed updates, as seen by a model that can only take in new content at the start of a turn.", "",
    table(["Round trip", "Arm", "Turn length", "Delay to the model", "View out of date", "Characters to the model"],
      arms.flatMap((row) => row.modelAtTurns.map((turn: Row) => [`${row.rttMs} ms`, row.arm, seconds(turn.turnMs), delay(turn.delayMs), `${turn.stalePercent}%`, turn.charsPerRun]))),
    "", "The person's key presses, 50 a second, to the server. One number for each run.", "",
    table(["Round trip", "Path", "Median ms", "95th ms", "Bytes per key", "Lost", "Out of order"],
      input.map((row) => [`${row.rttMs} ms`, row.via, row.p50MsPerRun.join(", "), row.p95MsPerRun.join(", "), row.bytesPerKey, row.lost, row.outOfOrder])),
  ].join("\n"),
  "live-state": (rows: Row[]) => [
    "## 2b. Live state with no App, no media and no input from a person", "",
    "Delay is from the change to the host holding a state at least that new: median / 95th / worst, in ms.",
    "The model columns are the median delay and the share of time its view is out of date, when it takes in new content every 2 s.", "",
    ...[...new Set(rows.map((row) => row.windowMs))].flatMap((windowMs) => [
      windowMs ? `Server sends at most one update every ${seconds(windowMs)}:` : "No limit on the server, so every change is sent:", "",
      table(["Round trip", "Changes/s", "Arm", "Delay to host", "Host out of date", "Changes not reached", "Delay to model", "Model out of date", "Requests/min", "Wire bytes/update", "Wire KB/min", "Reads dropped"],
        rows.filter((row) => row.windowMs === windowMs).sort((a, b) => a.rttMs - b.rttMs || a.changesPerSecond - b.changesPerSecond).map((row) => [
          `${row.rttMs} ms`, row.changesPerSecond, row.arm, delay(row.host.delayMs), `${row.host.stalePercent}%`, `${row.host.changesNotReachedPercent}%`,
          `${Math.round(row.modelAtTurns[0].delayMs?.p50 ?? NaN)}`, `${row.modelAtTurns[0].stalePercent}%`, row.requestsPerMinute,
          row.wireBytesPerUpdate, kb(row.wireKBPerMinute), row.droppedReads])), "",
    ]),
  ].join("\n"),
  listening: (rows: Row[]) => [
    "## 3. Listening", "", "Delay is from the end of a spoken word to the host holding its text: median / 95th / worst, in ms. The recogniser itself needs 40 ms of silence.", "",
    table(["Round trip", "Arm", "Delay", "Words back before the user stopped", "Requests/min", "Wire KB/min", "Result characters", "All words correct"],
      rows.map((row) => [`${row.rttMs} ms`, named(row), delay(row.delayMs), `${row.beforeEndPercent}%`, row.requestsPerMinute, kb(row.wireKBPerMinute),
        row.resultCharsPerRun, row.allCorrect ? "yes" : "no"])),
  ].join("\n"),
  alert: (rows: Row[]) => [
    "## 4. Threshold alert", "", "Delay is from the threshold being crossed to the host knowing: median / 95th / worst, in ms.", "",
    table(["Arm", "Missed while connected", "Got the alert raised during an outage", "Delay before the outage", "Delay after the outage", "Requests/min", "Wire KB/min", "Messages/min", "Characters/min"],
      rows.map((row) => [named(row), row.missedWhileConnected, row.recoveredFromOutage, delay(row.delayMs), delay(row.delayAfterOutageMs),
        row.requestsPerMinute, row.wireKBPerMinute, row.messagesPerMinute, row.charsPerMinute])),
  ].join("\n"),
};

export function writeReport(results: string): void {
  const parts = Object.entries(sections).flatMap(([name, section]) => {
    const path = `${results}${name}.json`;
    if (!existsSync(path)) return [];
    const report = JSON.parse(readFileSync(path, "utf8"));
    const lag = report.conditions.map((run: Row) => (run.eventLoop.p99Ms ?? Math.max(run.eventLoop.live.p99Ms, run.eventLoop.polling.p99Ms)));
    return [`${section(report.summary)}\n\n${report.conditions.length} run${report.conditions.length === 1 ? "" : "s"} on ${report.date} (UTC), commit ${report.commit}${report.sourceChanged ? " with uncommitted changes" : ""}. ` +
      `Realtime API: ${report.realtimeApi}. Timer lateness, 99th percentile in each run: ${lag.join(", ")} ms. ` +
      `${report.conditions[0].load ? `CPU busy in each run, whole machine: ${report.conditions.map((run: Row) => `${run.load.cpuBusyPercent}%`).join(", ")}` : "CPU load was not recorded in these runs"}.\n`];
  });
  writeFileSync(`${results}tables.md`, `# Results\n\nGenerated by \`src/report.ts\` from the JSON files in this folder. Do not edit.\n\n${parts.join("\n")}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeReport(fileURLToPath(new URL("../results/", import.meta.url)));
