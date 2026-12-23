import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const src = join(import.meta.dirname, "../src");
const read = (path: string) => readFileSync(join(src, path), "utf8");
const imports = (text: string) => [...text.matchAll(/^(import(?: type)?) [^;]*?from "([^"]+)"/gms)].map(([, kind, path]) => ({ type: kind === "import type", path: path! }));

test("the host knows nothing about this machine, its servers or the scenario", () => {
  const files = globSync("host/*.ts", { cwd: src });
  assert.ok(files.length >= 5);
  for (const file of [...files, "timed.ts", "sound.ts"]) {
    const text = read(file);
    assert.doesNotMatch(text, /\b(press|lamp|vibration|vibrat\w+|camera|microphone|bearing|incident|maintenance)\b|press-|camera_|vibration_/i, file);
    for (const { path } of imports(text)) assert.doesNotMatch(path, /servers\/|world|stand-in|question|run\.js|lab/, `${file} imports ${path}`);
  }
});

test("no server imports another one, and they take only types from the scenario", () => {
  for (const name of globSync("*.ts", { cwd: join(src, "servers") }).map((file) => file.slice(0, -3))) {
    for (const { type, path } of imports(read(`servers/${name}.ts`))) {
      assert.doesNotMatch(path, /\/(camera|telemetry|maintenance)\.js|host\/|stand-in|lab\.js/, `${name} imports ${path}`);
      if (path.endsWith("world.js")) assert.ok(type, `${name} imports values from the scenario`);
    }
  }
});

test("the stand-in cannot see the truth", () => {
  for (const { type, path } of imports(read("stand-in.ts"))) if (/world|lab|run|servers/.test(path)) assert.ok(type, `stand-in.ts imports ${path}`);
  assert.doesNotMatch(read("stand-in.ts"), /truth|expected/);
});
