import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";

const examples = join(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(join(examples, path), "utf8");
const files = (patterns: string[]) => patterns.flatMap((pattern) => globSync(pattern, { cwd: examples }));
const matches = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((match) => match[1]);

const clients = files([
  "realtime-host/*.{ts,html,json}", "realtime-host/src/**/*", "headless-cli/*.json", "headless-cli/src/**/*",
  "live-agent/*.json", "live-agent/src/**/*",
]).filter((path) => /\.(ts|tsx|html|css|json)$/.test(path));

test("the hosts name nothing that belongs to an example server", () => {
  const servers = files(["*-server"]);
  assert.ok(servers.length >= 10 && clients.length > 15, "The scan found too few files.");
  const names = new Map<string, string>();
  for (const server of servers) {
    const source = files([`${server}/*.ts`, `${server}/src/**/*.{ts,tsx}`]).map(read).join("\n");
    const constants = new Map([...source.matchAll(/\bconst ([A-Z][A-Z_]*)\s*=\s*"([^"]+)"/g)].map(([, name, value]) => [name, value]));
    const sourceIds = [
      ...matches(source, /\b\w*SOURCE(?:_\w+)?\s*=\s*"([^"]+)"/g),
      ...matches(source, /\bid: ([A-Z][A-Z_]*),/g).flatMap((name) => constants.get(name) ?? []),
      // One source per camera, as in `security-cam-${cameraId}`: look for the part they share.
      ...matches(source, /\bsourceIdOf = [^`]*`([\w-]+-)\$\{/g),
    ];
    const tools = [
      ...matches(source, /register(?:App)?Tool\((?:\w+,\s*)?"([^"]+)"/g),
      // The public video servers pass theirs to a shared package.
      ...matches(source, /\bname: "(\w+)", title:/g),
    ];
    // Fail when a server is written in a way that this scan does not understand.
    assert.ok(sourceIds.length, `No source ID found in ${server}. Update the scan.`);
    assert.ok(tools.length, `No tool found in ${server}. Update the scan.`);
    const payloads = matches(source, /"([a-z]+:[a-z_]+)"/g).filter((name) => !name.startsWith("node:"));
    for (const name of [basename(server), ...sourceIds, ...tools, ...payloads]) names.set(name, server);
  }
  const found = clients.flatMap((path) => {
    const text = read(path);
    return [...names].filter(([name]) => new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${name.endsWith("-") ? "" : "(?![\\w-])"}`).test(text))
      .map(([name, server]) => `${path} names "${name}" of ${server}`);
  });
  assert.deepEqual(found, []);
});

test("the hosts import nothing from an example server", () => {
  for (const path of clients) {
    assert.doesNotMatch(read(path), /(?:from|import)\s*\(?\s*"[^"]*-server(?:\/[^"]*)?"|"@mcp-realtime\/[^"]*-server"/, path);
  }
});
