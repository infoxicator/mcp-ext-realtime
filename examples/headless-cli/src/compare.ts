import { arrivalDifference, BYTES_INCLUDED, summarize, type StateComparison, type TimelineRow } from "@mcp-realtime/state-compare";

const time = (at: number | undefined, missing: string) => (at === undefined ? missing : `${(at / 1000).toFixed(3)} s`).padEnd(14);

function describe(row: TimelineRow, before?: TimelineRow): string {
  const difference = arrivalDifference(row);
  const amount = difference === undefined ? row.ambiguous ? "unsure match" : "—"
    : Math.abs(difference) < 1 ? "less than 1 ms"
      : `${difference > 0 ? "resource" : "observations"} ${Math.round(Math.abs(difference))} ms later`;
  return `${time(row.at.resource, "not received")}${time(row.at.observations, "not received")}${amount.padEnd(28)}${summarize(row.content, before?.content)}`;
}

/** Prints each update when both sides have it, or when a newer one shows that a side skipped it. */
export function watchComparison(comparison: StateComparison, title: string): void {
  console.log(`Comparing two ways to follow "${title}". Updates are matched by content. Times are arrivals here, not since the change on the server.`);
  if (comparison.delay) console.log(`Simulated round trip: ${comparison.delay} ms. Every message on both sides is held back for ${comparison.delay / 2} ms in each direction.`);
  console.log(`${"Resource".padEnd(14)}${"Observations".padEnd(14)}${"Difference".padEnd(28)}What changed`);
  let printed = 1;
  comparison.ledger.onChange(() => {
    const { rows, sameState } = comparison.ledger.read();
    const last = rows.at(-1);
    for (const [index, row] of rows.entries()) {
      const settled = sameState || (row !== last && row.at.resource !== undefined && row.at.observations !== undefined);
      if (row.id <= printed) continue;
      if (!settled) break;
      console.log(describe(row, rows[index - 1]));
      printed = row.id;
    }
  });
}

export function reportComparison(comparison: StateComparison): void {
  const { sides, sameState } = comparison.ledger.read();
  const line = (label: string, pick: (side: typeof sides.resource) => string | number) =>
    console.log(`${label.padEnd(28)}${String(pick(sides.resource)).padEnd(22)}${pick(sides.observations)}`);
  console.log("");
  line("Totals", (side) => side === sides.resource ? "Subscribed resource" : "Observations");
  line("Updates", ({ totals }) => totals.updates);
  line("Requests", ({ totals }) => totals.requests);
  line("Bytes", ({ totals }) => totals.bytes);
  line("At the end", ({ behind }) => sameState ? "same state" : behind ? "behind" : "newer state");
  console.log(`${BYTES_INCLUDED}\nThis client has no model, so it does not count updates that were replaced before a model used them.`);
}
