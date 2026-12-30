import { execFile, spawn } from "node:child_process";
import { mkdir, rename, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import type { Computer } from "./computer.js";

const run = promisify(execFile);
const source = fileURLToPath(new URL("../mac/ears.swift", import.meta.url));
const folder = fileURLToPath(new URL("../mac/.build/", import.meta.url));
const program = `${folder}ears`;

export const EVERYTHING = "Everything";
/** A host in a browser plays what it receives. Hearing that again would make a loop, so "Everything" leaves browsers out. */
const BROWSERS = /^(Google Chrome|Chromium|Safari|Firefox|Microsoft Edge|Arc|Brave Browser|Opera|Vivaldi|Dia|ChatGPT Atlas)( |$)/;

const Processes = z.array(z.object({ app: z.string(), pid: z.number().int(), playing: z.boolean() }));

/** The apps on this Mac. Compiles a small Swift program the first time, which needs Apple's command line tools. */
export class Mac implements Computer {
  private built?: Promise<void>;

  private build() {
    return this.built ??= (async () => {
      const [made, written] = await Promise.all([program, source].map((file) => stat(file).then(({ mtimeMs }) => mtimeMs, () => 0)));
      if (made > written) return;
      await mkdir(folder, { recursive: true });
      const fresh = `${program}.${process.pid}`;
      await run("swiftc", ["-O", source, "-o", fresh], { timeout: 120_000 });
      await rename(fresh, program);
    })().catch((error) => {
      this.built = undefined;
      throw new Error(`Could not build mac/ears.swift. It needs macOS 14.2 and Apple's command line tools (xcode-select --install). ${error.message}`);
    });
  }

  private async processes() {
    await this.build();
    return Processes.parse(JSON.parse((await run(program, ["list"], { timeout: 10_000 })).stdout));
  }

  async apps() {
    const playing = new Map<string, boolean>();
    for (const process of await this.processes()) playing.set(process.app, playing.get(process.app) || process.playing);
    return [
      { name: EVERYTHING, playing: [...playing].some(([name, plays]) => plays && !BROWSERS.test(name)) },
      ...[...playing].map(([name, plays]) => ({ name, playing: plays, browser: BROWSERS.test(name) })).sort((a, b) => Number(b.playing) - Number(a.playing) || a.name.localeCompare(b.name)),
    ];
  }

  async hear(app: string, sound: (samples: Int16Array) => void, ended: (why: string) => void) {
    const everything = app === EVERYTHING;
    const pids = (await this.processes()).filter((one) => everything ? BROWSERS.test(one.app) : one.app === app).map(({ pid }) => String(pid));
    if (!everything && pids.length === 0) throw new Error(`${app} is not running, or has no sound open.`);
    // It stops when its stdin closes, so it cannot outlive this process.
    const child = spawn(program, ["hear", ...everything ? ["--all-but"] : [], ...pids], { stdio: ["pipe", "pipe", "pipe"] });
    let stopped = false, problem = "", rest = Buffer.alloc(0);
    child.stdin.on("error", () => {});
    child.stderr.on("data", (chunk: Buffer) => { problem = `${problem}${chunk}`.slice(-500); });
    child.stdout.on("data", (chunk: Buffer) => {
      if (stopped) return;
      const bytes = Buffer.concat([rest, chunk]);
      const whole = bytes.length - bytes.length % 2;
      rest = bytes.subarray(whole);
      sound(Int16Array.from({ length: whole / 2 }, (_, i) => bytes.readInt16LE(i * 2)));
    });
    child.on("error", (error) => { problem ||= error.message; });
    child.on("close", () => { if (!stopped) ended(problem.trim() || "The sound stopped."); });
    return () => {
      stopped = true;
      child.stdin.end();
    };
  }
}
