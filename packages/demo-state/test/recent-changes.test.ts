import assert from "node:assert/strict";
import { test } from "node:test";
import { RecentChanges, type Actor } from "../src/index.js";

const ben: Actor = { caller: "ben", via: "live view" };

test("keeps who did what, joins the steps of one gesture, and reads the same at any time", () => {
  const changes = new RecentChanges(() => {});
  changes.add({ caller: "ada", via: "tool" }, `added "Cache"`);
  for (const x of [1, 2, 3]) changes.add(ben, `moved "Cache" to ${x}`, "move:cache");
  const text = changes.describe();
  assert.match(text, /^Recent changes, newest first:\n- #4 at \d\d:\d\d:\d\d UTC: ben moved "Cache" to 3 \(live view\)\n- #1 .*ada added "Cache" \(tool\)$/);
  assert.equal(changes.describe(), text);
  changes.close();
});

test("expires old changes and says so, and drops the oldest when there are many", async () => {
  await new Promise<void>((resolve) => {
    const changes = new RecentChanges(() => {
      assert.equal(changes.describe(), "Recent changes: none.");
      resolve();
    }, { keepMs: 30, max: 2 });
    const alive = setTimeout(() => {}, 1_000);
    for (const label of ["one", "two", "three"]) changes.add(ben, `added ${label}`);
    assert.doesNotMatch(changes.describe(), /one/);
    assert.match(changes.describe(), /Not listed: 1 earlier/);
    setTimeout(() => clearTimeout(alive), 100);
  });
});
