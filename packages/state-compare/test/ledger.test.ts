import assert from "node:assert/strict";
import { test } from "node:test";
import { arrivalDifference, markChanges, StateLedger, summarize } from "../src/ledger";

const state = (text: string) => [{ type: "text" as const, text }];

function setup() {
  let time = 0;
  const ledger = new StateLedger(() => time);
  return { ledger, at: (ms: number) => { time = ms; return ledger; } };
}

test("totals, matching and differences are right for a known sequence", () => {
  const { ledger, at } = setup();
  at(0).update("observations", state("A"));
  at(10).update("resource", state("A"));
  ledger.used();
  at(100).update("observations", state("B"));
  assert.equal(ledger.read().sides.resource.behind, true);
  at(140).update("resource", state("B"));
  assert.equal(ledger.read().sameState, true);
  // Observations see C and D, and the resource only D. B was not used, and neither was C.
  at(200).update("observations", state("C"));
  at(300).update("observations", state("D"));
  at(360).update("resource", state("D"));
  ledger.message("resource", "received", { a: "é" });
  ledger.message("resource", "sent", {});
  ledger.message("observations", "received", { a: "é" });

  const { sides, rows, sameState } = ledger.read();
  assert.equal(sameState, true);
  assert.deepEqual(sides.resource.totals, { updates: 3, requests: 1, bytes: 12, replaced: 1 });
  assert.deepEqual(sides.observations.totals, { updates: 4, requests: 0, bytes: 10, replaced: 2 });
  assert.deepEqual(rows.map((row) => [row.content[0].type === "text" && row.content[0].text, arrivalDifference(row)]),
    [["A", 10], ["B", 40], ["C", undefined], ["D", 60]]);
  assert.deepEqual(sides.resource.previous, state("B"));
});

test("either side can be the one that is behind", () => {
  const { ledger, at } = setup();
  at(0).update("resource", state("A"));
  assert.equal(ledger.read().sides.observations.behind, true);
  at(5).update("observations", state("A"));
  at(10).update("resource", state("B"));
  assert.equal(ledger.read().sides.observations.behind, true);
  at(30).update("observations", state("B"));
  assert.equal(arrivalDifference(ledger.read().rows[1]), -20);
  // Late, but still an older state: the side that arrives last is not always the newer one.
  at(40).update("observations", state("C"));
  at(50).update("observations", state("D"));
  at(60).update("resource", state("C"));
  assert.equal(ledger.read().sides.resource.behind, true);
});

test("a state that comes back is matched forward, and marked when the match is unsure", () => {
  const { ledger, at } = setup();
  at(0).update("observations", state("on"));
  at(1).update("resource", state("on"));
  at(10).update("observations", state("off"));
  at(20).update("observations", state("on"));
  at(30).update("observations", state("off"));
  at(40).update("resource", state("off"));
  const rows = ledger.read().rows;
  assert.deepEqual(rows.map(({ at: { resource } }) => resource), [1, undefined, undefined, 40]);
  assert.equal(rows[3].ambiguous, true);
  assert.equal(arrivalDifference(rows[3]), undefined);
});

test("an unchanged state is not an update, and a reset keeps the state but not the totals", () => {
  const { ledger, at } = setup();
  at(0).update("resource", state("A"));
  at(5).update("resource", state("A"));
  at(6).update("observations", state("A"));
  assert.equal(ledger.read().sides.resource.totals.updates, 1);
  at(100);
  ledger.reset();
  const { sides, rows, sameState } = ledger.read();
  assert.deepEqual(sides.resource.totals, { updates: 0, requests: 0, bytes: 0, replaced: 0 });
  assert.equal(sameState, true);
  assert.equal(rows.length, 1);
});

test("changes are marked without altering the text", () => {
  const before = "Page: Home\nLevel is 33% now.\nEnd";
  const after = "Page: Home\nLevel is 40% now.\nEnd";
  const parts = markChanges(before, after);
  assert.deepEqual(parts, [{ text: "Page: Home\nLevel is ", changed: false }, { text: "40%", changed: true }, { text: " now.\nEnd", changed: false }]);
  const longer = markChanges("a\nb\nc", "a\nx\nb\nc");
  assert.deepEqual(longer.filter(({ changed }) => changed), [{ text: "x\n", changed: true }]);
  for (const [from, to] of [["", "x"], ["a\nb", "b\na"], ["one", ""], ["x", "x y\nz"]]) assert.equal(markChanges(from, to).map(({ text }) => text).join(""), to);
  assert.equal(summarize(state(after), state(before)), "Level is 40%");
  assert.equal(summarize(state(`${"x".repeat(100)} 2`), state(`${"x".repeat(100)} 1`)), `…${"x".repeat(29)} 2`, "A long line does not hide its change.");
  assert.equal(summarize(state(after)), "Page: Home Level is 40% now. End");
  assert.deepEqual(markChanges(undefined, "new"), [{ text: "new", changed: false }]);
});
